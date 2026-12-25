import { Router } from "express";
import { defaultCollectionId } from "../collections/default-collections";
import { z } from "zod";
import { ItemStatus, Prisma, Rarity } from "@prisma/client";
import { asyncHandler } from "../../utils/asyncHandler";
import { optionalUserId, requireAuth } from "../../middleware/auth";
import { blockStatus, hiddenUserIds } from "../blocks/blocks";
import { prisma } from "../../config/prisma";
import { HttpError, badRequest, conflict, forbidden, notFound } from "../../utils/httpError";
import { assertCanAddItem } from "../plans/plan-limit";
import { scanChip } from "./chip-scan";

export const itemsRouter = Router();

// Each scan is a paid Claude call; an in-memory window is enough for one instance.
const SCANS_PER_HOUR = 20;
const recentScans = new Map<number, number[]>();

function takeScanSlot(userId: number) {
  const cutoff = Date.now() - 60 * 60 * 1000;
  const times = (recentScans.get(userId) ?? []).filter((t) => t > cutoff);
  if (times.length >= SCANS_PER_HOUR) {
    throw new HttpError(429, `You can scan ${SCANS_PER_HOUR} chips an hour. Try again later or enter the details by hand.`);
  }
  times.push(Date.now());
  recentScans.set(userId, times);
}

const DEALER_FIELDS = { id: true, name: true, address: true, closedAt: true } as const;

/** The dealership's name, which is also the chip's title (client, Dec 2026). */
async function dealerName(dealerId: number | null | undefined) {
  if (dealerId == null) return undefined;
  const dealer = await prisma.dealer.findUnique({ where: { id: dealerId }, select: { name: true } });
  if (!dealer) throw badRequest("That dealership doesn't exist");
  return dealer.name;
}

const scanSchema = z.object({ imageUrl: z.string().url() });

// Screens: Add Item - Camera Scan -> Item Details Form. Returns suggested
// details only; nothing is saved until the user confirms via POST /api/items.
itemsRouter.post(
  "/scan",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { imageUrl } = scanSchema.parse(req.body);
    // No point paying for a scan the user can't save.
    await assertCanAddItem(req.userId!);
    takeScanSlot(req.userId!);
    const suggestion = await scanChip(imageUrl);
    res.json({ imageUrl, suggestion });
  })
);

const listQuerySchema = z.object({
  ownerId: z.coerce.number().int().optional(),
  status: z.nativeEnum(ItemStatus).optional(),
  rarity: z.nativeEnum(Rarity).optional(),
  categoryId: z.coerce.number().int().optional(),
  dealerId: z.coerce.number().int().optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// Screens: Home / My Profile - Listings / My Profile - Wishlist (status=WANT)
itemsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const viewer = optionalUserId(req);
    const hidden = await hiddenUserIds(viewer);
    if (q.ownerId !== undefined && hidden.includes(q.ownerId)) {
      res.json({ items: [], total: 0, page: q.page, pageSize: q.pageSize });
      return;
    }
    const where: Prisma.ItemWhereInput = {
      owner: { deletedAt: null },
      ...(hidden.length && q.ownerId === undefined ? { NOT: { ownerId: { in: hidden } } } : {}),
      // Chips in someone else's private collection are left out.
      ...(q.ownerId !== undefined && q.ownerId === viewer ? {} : { OR: [{ collectionId: null }, { collection: { isPrivate: false } }] }),
      ownerId: q.ownerId,
      status: q.status,
      categoryId: q.categoryId,
      dealerId: q.dealerId,
      rarity: q.rarity,
      title: q.search ? { contains: q.search } : undefined,
    };
    const [items, total] = await Promise.all([
      prisma.item.findMany({
        where,
        include: { images: { orderBy: { position: "asc" as const } }, category: true, dealer: { select: DEALER_FIELDS } },
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.item.count({ where }),
    ]);
    res.json({ items, total, page: q.page, pageSize: q.pageSize });
  })
);

// Screens: Item Detail - *
itemsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const item = await prisma.item.findUnique({
      where: { id: Number(req.params.id) },
      include: {
        images: { orderBy: { position: "asc" as const } },
        category: true,
        dealer: { select: DEALER_FIELDS },
        owner: { select: { id: true, username: true, avatarUrl: true } },
        listing: true,
      },
    });
    if (!item) throw notFound("Item not found");
    if ((await blockStatus(optionalUserId(req), item.ownerId)).blockedMe) throw notFound("Item not found");
    res.json(item);
  })
);

const ITEM_TYPES = ["chip", "dip-dot", "plate", "plate-frame", "key-ring", "other"] as const;
const FOLDER_FOR_TYPE: Record<(typeof ITEM_TYPES)[number], string> = {
  chip: "dealer-chips",
  "dip-dot": "dip-dots",
  plate: "dealer-plates",
  "plate-frame": "dealer-plate-frames",
  "key-ring": "dealer-key-rings",
  other: "dealer-chips",
};

const createSchema = z.object({
  // Optional: a chip with a dealer is titled with the dealer's name.
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  status: z.nativeEnum(ItemStatus).default("HAVE"),
  rarity: z.nativeEnum(Rarity).optional(),
  categoryId: z.number().int().optional(),
  collectionId: z.number().int().optional(),
  // The dealership the chip comes from; null clears it on PATCH.
  dealerId: z.number().int().nullable().optional(),
  condition: z.string().optional(),
  brand: z.string().optional(),
  year: z.number().int().optional(),
  estimatedValueCents: z.number().int().optional(),
  // Photo 1 is the front, photo 2 the back of the chip (client, Dec 2026: "store both sides").
  imageUrls: z.array(z.string().url()).max(6).default([]),
  // What was photographed; picks the default folder when no collectionId is given
  // (a plate goes to Dealer Plates, a key ring to Dealer Key Rings, ...).
  itemType: z.enum(ITEM_TYPES).optional(),
});

// Screens: Add Item - Camera Scan -> Item Details Form - Trade/Sale/Auction -> Add to Collection
itemsRouter.post(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { itemType, ...input } = createSchema.parse(req.body);
    await assertCanAddItem(req.userId!);
    const dealer = await dealerName(input.dealerId);

    const item = await prisma.item.create({
      data: {
        ownerId: req.userId!,
        title: dealer ?? input.title ?? input.brand ?? "Chip",
        description: input.description,
        status: input.status,
        rarity: input.rarity,
        categoryId: input.categoryId,
        collectionId: input.collectionId ?? (await defaultCollectionId(req.userId!, FOLDER_FOR_TYPE[itemType ?? "chip"])),
        dealerId: input.dealerId ?? undefined,
        condition: input.condition,
        brand: input.brand,
        year: input.year,
        estimatedValueCents: input.estimatedValueCents,
        images: { create: input.imageUrls.map((url, position) => ({ url, position })) },
      },
      include: { images: { orderBy: { position: "asc" as const } }, dealer: { select: DEALER_FIELDS } },
    });
    res.status(201).json(item);
  })
);

// imageUrls on PATCH replaces the photos (e.g. adding the back of the chip later).
const updateSchema = createSchema.partial().omit({ itemType: true }).extend({ imageUrls: z.array(z.string().url()).min(1).max(6).optional() });

itemsRouter.patch(
  "/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = updateSchema.parse(req.body);
    const existing = await prisma.item.findUnique({ where: { id: Number(req.params.id) } });
    if (!existing) throw notFound("Item not found");
    if (existing.ownerId !== req.userId) throw forbidden();
    const dealer = await dealerName(input.dealerId);
    const { imageUrls, ...fields } = input;
    const item = await prisma.item.update({
      where: { id: existing.id },
      data: {
        ...fields,
        ...(dealer ? { title: dealer } : {}),
        ...(imageUrls ? { images: { deleteMany: {}, create: imageUrls.map((url, position) => ({ url, position })) } } : {}),
      },
      include: { images: { orderBy: { position: "asc" as const } }, dealer: { select: DEALER_FIELDS } },
    });
    res.json(item);
  })
);

itemsRouter.delete(
  "/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const existing = await prisma.item.findUnique({
      where: { id: Number(req.params.id) },
      include: { listing: { select: { status: true } }, _count: { select: { tradeOfferItems: true, orderItems: true } } },
    });
    if (!existing) throw notFound("Item not found");
    if (existing.ownerId !== req.userId) throw forbidden();
    // Trades and orders keep pointing at the chip, and a live listing would vanish
    // under buyers; say why instead of failing on the foreign key.
    if (existing.listing?.status === "ACTIVE") throw conflict("This chip is listed on the marketplace. End the listing before deleting it.");
    if (existing._count.tradeOfferItems || existing._count.orderItems) {
      throw conflict("This chip is part of a trade or an order, so it can't be deleted.");
    }
    await prisma.item.delete({ where: { id: existing.id } });
    res.status(204).send();
  })
);
