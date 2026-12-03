import { prisma } from "../../config/prisma";
import { hiddenUserIds } from "../blocks/blocks";
import { createNotification } from "../notifications/notifications.service";

// Statuses (and marketplace listings) that put a chip in front of other collectors.
const PUBLIC_STATUSES = new Set(["FOR_TRADE", "SHOWCASE"]);

export const isPublicStatus = (status: string | null | undefined) => !!status && PUBLIC_STATUSES.has(status);

/**
 * Tells collectors whose wishlist matches a chip that just became available (listed on the
 * marketplace, or set to For Trade / Showcase). Same naive rule as GET /api/wishlist/:id/matches:
 * the chip's title contains the wishlist text, and the category matches when the entry has one.
 *
 * One notification per collector per chip: the matching entries remember the chip
 * (matchedItemId), so relisting the same chip doesn't notify again. Never throws: a failure here
 * must not fail the listing.
 */
export async function notifyWishlistMatches(itemId: number) {
  try {
    const item = await prisma.item.findUnique({
      where: { id: itemId },
      select: { id: true, title: true, ownerId: true, categoryId: true },
    });
    if (!item) return;
    const title = item.title.toLowerCase();

    const hidden = await hiddenUserIds(item.ownerId);
    const candidates = await prisma.wishlist.findMany({
      where: {
        userId: { notIn: [item.ownerId, ...hidden] },
        OR: [{ categoryId: null }, ...(item.categoryId ? [{ categoryId: item.categoryId }] : [])],
        NOT: { matchedItemId: item.id },
        user: { deletedAt: null, deletionRequestedAt: null },
      },
      select: { id: true, userId: true, query: true },
      take: 5000,
    });
    const matched = candidates.filter((entry) => {
      const query = entry.query.trim().toLowerCase();
      return query.length > 0 && title.includes(query);
    });
    if (matched.length === 0) return;

    await prisma.wishlist.updateMany({ where: { id: { in: matched.map((e) => e.id) } }, data: { matchedItemId: item.id } });

    const byUser = new Map<number, number>();
    for (const entry of matched) if (!byUser.has(entry.userId)) byUser.set(entry.userId, entry.id);
    await Promise.all(
      [...byUser].map(([userId, wishlistId]) =>
        createNotification(prisma, {
          userId,
          type: "wishlist_match",
          title: "A chip on your wishlist is available",
          body: item.title,
          data: { itemId: item.id, wishlistId },
        })
      )
    );
  } catch (err) {
    console.error(`[wishlist] match notifications failed for item ${itemId}`, err);
  }
}
