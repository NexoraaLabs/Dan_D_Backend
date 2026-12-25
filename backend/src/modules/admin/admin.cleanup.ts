import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { HttpError, conflict } from "../../utils/httpError";
import { refundPayment } from "../../utils/stripe";

// Admin delete buttons (client, 25 Dec: "need to be able to delete items in Official Chips,
// Dealer Chips, Collections, Ads Promotion, Payouts, Marketplace"). Items, listings and
// orders point at each other without cascades, so removing one means clearing what hangs
// off it first, in one transaction.

type Tx = Prisma.TransactionClient;

/** Money the platform still holds for the seller: deleting the order would strand it. */
const HELD = ["HELD", "READY"] as const;

type OrderRow = { id: number; status: string; payoutStatus: string; paymentIntentId: string | null; totalCents: number };

/**
 * Refunds the buyer for orders whose money is still held, so removing them can't strand a
 * payment. Runs before the transaction (Stripe calls can't be rolled back). Released
 * payouts are not reversed: the seller has the money, only our record goes.
 */
export async function refundHeldOrders(orders: OrderRow[], skipRefund = false) {
  for (const o of orders) {
    if (!HELD.includes(o.payoutStatus as (typeof HELD)[number])) continue;
    if (o.paymentIntentId && !skipRefund) {
      try {
        await refundPayment({ paymentIntentId: o.paymentIntentId, orderId: o.id });
      } catch {
        // e.g. a test payment made with the old Stripe account, which this account can't see.
        throw new HttpError(
          502,
          `Stripe couldn't refund order #${o.id} (it may have been paid through an old Stripe account). ` +
            "Refund it in the Stripe dashboard if it was real, then choose Delete without refund."
        );
      }
    }
    await prisma.order.update({ where: { id: o.id }, data: { status: "CANCELLED", payoutStatus: "REFUNDED" } });
  }
}

/** Orders that would block deleting these items or listings. */
export function ordersTouching(where: { itemIds?: number[]; listingIds?: number[] }) {
  const or: Prisma.OrderWhereInput[] = [];
  if (where.itemIds?.length) {
    or.push({ items: { some: { itemId: { in: where.itemIds } } } }, { listing: { itemId: { in: where.itemIds } } });
  }
  if (where.listingIds?.length) or.push({ listingId: { in: where.listingIds } });
  if (!or.length) return Promise.resolve([] as OrderRow[]);
  return prisma.order.findMany({
    where: { OR: or },
    select: { id: true, status: true, payoutStatus: true, paymentIntentId: true, totalCents: true },
  });
}

/** Says what removing these orders would do to real money, for the confirm step. */
export function heldSummary(orders: OrderRow[]) {
  const held = orders.filter((o) => HELD.includes(o.payoutStatus as (typeof HELD)[number]));
  return { orders: orders.length, heldOrders: held.length, heldCents: held.reduce((sum, o) => sum + o.totalCents, 0) };
}

/** Refuses (409) when money is held and the admin hasn't confirmed the refund. */
export function requireRefundConfirm(orders: OrderRow[], confirmed: boolean) {
  const s = heldSummary(orders);
  if (s.heldOrders && !confirmed) {
    throw conflict(
      `${s.heldOrders} paid order${s.heldOrders === 1 ? "" : "s"} ($${(s.heldCents / 100).toFixed(2)}) not yet paid out to the seller. ` +
        "Deleting refunds the buyer. Confirm to go ahead."
    );
  }
}

export async function deleteOrders(tx: Tx, orderIds: number[]) {
  if (orderIds.length) await tx.order.deleteMany({ where: { id: { in: orderIds } } });
}

/** Deletes listings (auction, bids and order requests cascade). Their orders must be gone. */
export async function deleteListings(tx: Tx, listingIds: number[]) {
  if (listingIds.length) await tx.marketplaceListing.deleteMany({ where: { id: { in: listingIds } } });
}

/** Deletes items with their photos, listings, trade lines and orders. */
export async function deleteItems(tx: Tx, itemIds: number[], orderIds: number[]) {
  if (!itemIds.length) return;
  await deleteOrders(tx, orderIds);
  await tx.tradeOfferItem.deleteMany({ where: { itemId: { in: itemIds } } });
  await tx.wishlist.updateMany({ where: { matchedItemId: { in: itemIds } }, data: { matchedItemId: null } });
  await tx.marketplaceListing.deleteMany({ where: { itemId: { in: itemIds } } });
  await tx.item.deleteMany({ where: { id: { in: itemIds } } });
}

/** A collection and every folder inside it, deepest last. */
export async function collectionTree(rootId: number) {
  const ids = [rootId];
  for (let i = 0; i < ids.length; i++) {
    const kids = await prisma.collection.findMany({ where: { parentId: ids[i] }, select: { id: true } });
    ids.push(...kids.map((k) => k.id));
  }
  return ids;
}
