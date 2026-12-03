import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { HttpError } from "../../utils/httpError";

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Everyone this user has blocked plus everyone who has blocked them. A block works in both
 * directions: neither side sees the other's profile, items or listings, and they can't message,
 * trade, make offers or bid on each other.
 */
export async function hiddenUserIds(userId: number | undefined, db: Db = prisma): Promise<number[]> {
  if (!userId) return [];
  const rows = await db.userBlock.findMany({
    where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
    select: { blockerId: true, blockedId: true },
  });
  return [...new Set(rows.map((r) => (r.blockerId === userId ? r.blockedId : r.blockerId)))];
}

/** Block state between the viewer and another user, for profile screens. */
export async function blockStatus(viewerId: number | undefined, otherId: number, db: Db = prisma) {
  if (!viewerId || viewerId === otherId) return { blockedByMe: false, blockedMe: false };
  const rows = await db.userBlock.findMany({
    where: {
      OR: [
        { blockerId: viewerId, blockedId: otherId },
        { blockerId: otherId, blockedId: viewerId },
      ],
    },
    select: { blockerId: true },
  });
  return {
    blockedByMe: rows.some((r) => r.blockerId === viewerId),
    blockedMe: rows.some((r) => r.blockerId === otherId),
  };
}

/** Refuses an interaction between two users when either has blocked the other. */
export async function assertNotBlocked(userId: number, otherId: number, db: Db = prisma) {
  const { blockedByMe, blockedMe } = await blockStatus(userId, otherId, db);
  if (blockedByMe) throw new HttpError(403, "You've blocked this user. Unblock them to continue.", { code: "USER_BLOCKED", blockedByMe: true });
  // Deliberately vague: the blocked person isn't told they were blocked.
  if (blockedMe) throw new HttpError(403, "You can't interact with this user.", { code: "USER_UNAVAILABLE" });
}
