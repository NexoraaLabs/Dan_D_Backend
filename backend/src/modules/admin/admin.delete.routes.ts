import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { prisma } from "../../config/prisma";
import { conflict, notFound } from "../../utils/httpError";
import { adminUserSelect, pageArgs, pageQuerySchema, recordAudit } from "./admin.shared";
import {
  collectionTree,
  deleteItems,
  deleteListings,
  deleteOrders,
  ordersTouching,
  refundHeldOrders,
  requireRefundConfirm,
} from "./admin.cleanup";

// Admin delete buttons for Collections (and the chips in them), Official Chips, Payouts and
// Marketplace listings. `?confirm=true` is needed when the delete would refund a buyer.

export const adminItemsRouter = Router();
export const adminListingsRouter = Router();
export const adminDeleteCollectionRouter = Router();
export const adminDeleteChipRouter = Router();
export const adminDeletePayoutRouter = Router();

const flags = z.object({
  confirm: z.enum(["true", "false"]).default("false"),
  skipRefund: z.enum(["true", "false"]).default("false"),
});
const confirmed = (q: unknown) => flags.parse(q).confirm === "true";
/** Only after Stripe refused the refund: remove the record and leave the money as it is. */
const skipRefund = (q: unknown) => flags.parse(q).skipRefund === "true";
const idParam = (v: unknown) => {
  const id = Number(v);
  if (!Number.isInteger(id) || id < 1) throw notFound();
  return id;
};

// One chip (any user's), from a collection page.
adminItemsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const item = await prisma.item.findUnique({ where: { id }, select: { id: true, title: true, ownerId: true } });
    if (!item) throw notFound("Chip not found");
    const orders = await ordersTouching({ itemIds: [id] });
    requireRefundConfirm(orders, confirmed(req.query));
    await refundHeldOrders(orders, skipRefund(req.query));
    await prisma.$transaction((tx) => deleteItems(tx, [id], orders.map((o) => o.id)));
    await recordAudit(prisma, { actorId: req.userId!, action: "item.delete", targetType: "item", targetId: id, data: { title: item.title, ownerId: item.ownerId } });
    res.status(204).send();
  })
);

// A collection with everything in it. A default folder (Dealer Chips, Dip Dots, ...) is
// emptied but kept, because every user has one; a folder the user made is removed.
adminDeleteCollectionRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const collection = await prisma.collection.findUnique({ where: { id }, select: { id: true, name: true, kind: true, ownerId: true } });
    if (!collection) throw notFound("Collection not found");
    const tree = await collectionTree(id);
    const items = await prisma.item.findMany({ where: { collectionId: { in: tree } }, select: { id: true } });
    const itemIds = items.map((i) => i.id);
    const orders = await ordersTouching({ itemIds });
    requireRefundConfirm(orders, confirmed(req.query));
    await refundHeldOrders(orders, skipRefund(req.query));
    await prisma.$transaction(async (tx) => {
      await deleteItems(tx, itemIds, orders.map((o) => o.id));
      // Default folders stay (emptied); folders the user made go, children first.
      const removable = await tx.collection.findMany({ where: { id: { in: tree }, kind: null }, select: { id: true } });
      const removeIds = new Set(removable.map((c) => c.id));
      for (const cid of [...tree].reverse()) {
        if (removeIds.has(cid)) await tx.collection.delete({ where: { id: cid } });
      }
    });
    await recordAudit(prisma, {
      actorId: req.userId!,
      action: collection.kind ? "collection.empty" : "collection.delete",
      targetType: "collection",
      targetId: id,
      data: { name: collection.name, ownerId: collection.ownerId, items: itemIds.length },
    });
    res.json({ deletedItems: itemIds.length, folderKept: Boolean(collection.kind) });
  })
);

// Official chip. If people bought it, `confirm=true` also removes the purchase records;
// their copies stay in their collections and the points stay spent.
adminDeleteChipRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const chip = await prisma.officialChip.findUnique({ where: { id }, include: { _count: { select: { purchases: true } } } });
    if (!chip) throw notFound("Chip not found");
    const sold = chip._count.purchases;
    if (sold && !confirmed(req.query)) {
      throw conflict(`${sold} ${sold === 1 ? "person has" : "people have"} bought this chip. Their copies stay in their collections. Confirm to delete.`);
    }
    await prisma.$transaction([
      prisma.officialChipPurchase.deleteMany({ where: { chipId: id } }),
      prisma.officialChip.delete({ where: { id } }),
    ]);
    await recordAudit(prisma, { actorId: req.userId!, action: "official_chip.delete", targetType: "official_chip", targetId: id, data: { title: chip.title, sold } });
    res.status(204).send();
  })
);

// Payouts row = an order. Held money is refunded to the buyer first (after confirm);
// a released payout only loses our record (the seller keeps the transfer).
adminDeletePayoutRouter.delete(
  "/:orderId",
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.orderId);
    const order = await prisma.order.findUnique({
      where: { id },
      select: { id: true, status: true, payoutStatus: true, paymentIntentId: true, totalCents: true },
    });
    if (!order) throw notFound("Order not found");
    requireRefundConfirm([order], confirmed(req.query));
    await refundHeldOrders([order], skipRefund(req.query));
    await prisma.$transaction((tx) => deleteOrders(tx, [id]));
    await recordAudit(prisma, { actorId: req.userId!, action: "order.delete", targetType: "order", targetId: id, data: { payoutStatus: order.payoutStatus } });
    res.status(204).send();
  })
);

// Admin screen: Marketplace. Every listing, newest first.
adminListingsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const q = pageQuerySchema
      .extend({
        search: z.string().trim().optional(),
        status: z.enum(["ACTIVE", "SOLD", "CANCELLED", "EXPIRED"]).optional(),
        type: z.enum(["SALE", "TRADE", "AUCTION"]).optional(),
      })
      .parse(req.query);
    const where: Prisma.MarketplaceListingWhereInput = {
      status: q.status as Prisma.MarketplaceListingWhereInput["status"],
      listingType: q.type,
      ...(q.search
        ? {
            OR: [
              { item: { title: { contains: q.search } } },
              { seller: { username: { contains: q.search } } },
              { seller: { email: { contains: q.search } } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.marketplaceListing.findMany({
        where,
        include: {
          seller: { select: adminUserSelect },
          item: { select: { id: true, title: true, images: { orderBy: { position: "asc" }, take: 1 } } },
          _count: { select: { orders: true } },
        },
        orderBy: { createdAt: "desc" },
        ...pageArgs(q),
      }),
      prisma.marketplaceListing.count({ where }),
    ]);
    res.json({ items, total, page: q.page, pageSize: q.pageSize });
  })
);

// Takes a listing off the marketplace. The chip stays in the seller's collection.
adminListingsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const listing = await prisma.marketplaceListing.findUnique({ where: { id }, select: { id: true, itemId: true, sellerId: true } });
    if (!listing) throw notFound("Listing not found");
    const orders = await ordersTouching({ listingIds: [id] });
    requireRefundConfirm(orders, confirmed(req.query));
    await refundHeldOrders(orders, skipRefund(req.query));
    await prisma.$transaction(async (tx) => {
      await deleteOrders(tx, orders.map((o) => o.id));
      await deleteListings(tx, [id]);
    });
    await recordAudit(prisma, { actorId: req.userId!, action: "listing.delete", targetType: "listing", targetId: id, data: { itemId: listing.itemId, sellerId: listing.sellerId } });
    res.status(204).send();
  })
);
