import { Prisma } from "@prisma/client";
import crypto from "crypto";
import { prisma } from "../../config/prisma";

/** How long a requested deletion waits; signing in before then keeps the account (see dandcollection.com/delete-account). */
export const DELETION_GRACE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

export const deletionDueAt = (requestedAt: Date) => new Date(requestedAt.getTime() + DELETION_GRACE_DAYS * DAY);
export const deletionIsDue = (requestedAt: Date, now = new Date()) => deletionDueAt(requestedAt) <= now;

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Starts the 14-day countdown and signs the user out everywhere. Used by Settings -> Delete Account
 * and by admins acting on an emailed request.
 */
export async function requestAccountDeletion(userId: number, db: Db = prisma) {
  const now = new Date();
  await db.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
  await db.deviceToken.deleteMany({ where: { userId } });
  await db.user.update({ where: { id: userId }, data: { deletionRequestedAt: now } });
  return { deletionRequestedAt: now, deleteAfter: deletionDueAt(now) };
}

/**
 * Permanently removes an account: its personal data, chips, collections, listings, wishlist, messages
 * and settings. Records other people rely on (orders, completed trades, payments, reports, moderation
 * history) stay, attached to an anonymous "Deleted user" row so they still add up.
 */
export async function purgeAccount(userId: number) {
  await prisma.$transaction(
    async (tx) => {
      const now = new Date();

      // Chips: ones in someone else's order or trade lose their content; the rest are deleted with their
      // photos, listings, auctions and offers.
      const items = await tx.item.findMany({
        where: { ownerId: userId },
        select: {
          id: true,
          _count: { select: { orderItems: true, tradeOfferItems: true } },
          listing: { select: { _count: { select: { orders: true } } } },
        },
      });
      const kept = items.filter((i) => i._count.orderItems > 0 || i._count.tradeOfferItems > 0 || (i.listing?._count.orders ?? 0) > 0);
      const keptIds = kept.map((i) => i.id);
      const removeIds = items.filter((i) => !keptIds.includes(i.id)).map((i) => i.id);
      if (removeIds.length) await tx.item.deleteMany({ where: { id: { in: removeIds } } });
      if (keptIds.length) {
        await tx.itemImage.deleteMany({ where: { itemId: { in: keptIds } } });
        await tx.item.updateMany({ where: { id: { in: keptIds } }, data: { title: "Deleted item", description: null, collectionId: null } });
      }
      await tx.marketplaceListing.updateMany({ where: { sellerId: userId, status: "ACTIVE" }, data: { status: "CANCELLED" } });

      await tx.collection.updateMany({ where: { ownerId: userId }, data: { parentId: null } });
      await tx.collection.deleteMany({ where: { ownerId: userId } });
      await tx.wishlist.deleteMany({ where: { userId } });
      await tx.userInterest.deleteMany({ where: { userId } });

      // Messages they sent, and their place in conversations.
      await tx.message.deleteMany({ where: { senderId: userId } });
      await tx.conversationParticipant.deleteMany({ where: { userId } });

      // Anything still waiting on them can't go ahead.
      await tx.tradeRequest.updateMany({
        where: { status: "PENDING", OR: [{ initiatorId: userId }, { recipientId: userId }] },
        data: { status: "CANCELLED", respondedAt: now },
      });
      await tx.orderRequest.updateMany({
        where: { status: "PENDING", OR: [{ buyerId: userId }, { sellerId: userId }] },
        data: { status: "REJECTED", respondedAt: now },
      });
      await tx.promotion.updateMany({ where: { userId, status: { in: ["ACTIVE", "PAUSED"] } }, data: { status: "CANCELLED" } });
      // Store subscriptions keep billing through Apple/Google until the user cancels there; the app warns them.
      await tx.subscription.updateMany({ where: { userId, status: "ACTIVE" }, data: { status: "CANCELLED", autoRenew: false, renewsAt: null } });

      await tx.userBlock.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.feedback.deleteMany({ where: { userId } });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.verificationCode.deleteMany({ where: { userId } });
      await tx.shippingAddress.deleteMany({ where: { userId } });
      await tx.paymentMethod.deleteMany({ where: { userId } });

      // The row stays (orders, trades and payments point at it) but says nothing about the person.
      // The email is freed, so they can sign up again later.
      await tx.user.update({
        where: { id: userId },
        data: {
          email: `deleted-${userId}@deleted.invalid`,
          username: `deleted_${userId}`,
          fullName: null,
          avatarUrl: null,
          bio: null,
          phone: null,
          lat: null,
          lng: null,
          address: null,
          preferences: Prisma.DbNull,
          passwordHash: `!deleted:${crypto.randomBytes(16).toString("hex")}`,
          planId: null,
          trialEndsAt: null,
          planExpiresAt: null,
          isAdmin: false,
          deletedAt: now,
        },
      });
    },
    { timeout: 60_000 }
  );
}

/** Scheduler: removes accounts whose 14 days are up. A few per tick so one slow purge can't stall the rest. */
export async function purgeDueAccounts(now = new Date()) {
  const due = await prisma.user.findMany({
    where: { deletedAt: null, deletionRequestedAt: { lte: new Date(now.getTime() - DELETION_GRACE_DAYS * DAY) } },
    select: { id: true },
    take: 10,
  });
  for (const { id } of due) {
    try {
      await purgeAccount(id);
    } catch (err) {
      console.error(`[scheduler] failed to delete account ${id}`, err);
    }
  }
}
