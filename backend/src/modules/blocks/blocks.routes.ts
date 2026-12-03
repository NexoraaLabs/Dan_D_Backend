import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireAuth } from "../../middleware/auth";
import { prisma } from "../../config/prisma";
import { badRequest, forbidden, notFound } from "../../utils/httpError";

export const blocksRouter = Router();

const blockedUserSelect = { id: true, username: true, fullName: true, avatarUrl: true };

// Screen: Settings -> Blocked Users
blocksRouter.get(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await prisma.userBlock.findMany({
      where: { blockerId: req.userId! },
      include: { blocked: { select: blockedUserSelect } },
      orderBy: { createdAt: "desc" },
    });
    res.json(rows.map((r) => ({ user: r.blocked, blockedAt: r.createdAt })));
  })
);

// "Block user" on a profile, chat or listing. Safe to call twice.
blocksRouter.post(
  "/:userId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const blockerId = req.userId!;
    const blockedId = Number(req.params.userId);
    if (!Number.isInteger(blockedId)) throw badRequest("Invalid user id");
    if (blockedId === blockerId) throw badRequest("You can't block yourself");
    const target = await prisma.user.findUnique({ where: { id: blockedId }, select: { id: true, isAdmin: true } });
    if (!target) throw notFound("User not found");
    // Moderators have to be able to reach everyone.
    if (target.isAdmin) throw forbidden("This account can't be blocked");

    const now = new Date();
    await prisma.$transaction([
      prisma.userBlock.upsert({
        where: { blockerId_blockedId: { blockerId, blockedId } },
        create: { blockerId, blockedId },
        update: {},
      }),
      // Anything still waiting between the two can no longer go ahead.
      prisma.tradeRequest.updateMany({
        where: {
          status: "PENDING",
          OR: [
            { initiatorId: blockerId, recipientId: blockedId },
            { initiatorId: blockedId, recipientId: blockerId },
          ],
        },
        data: { status: "CANCELLED", respondedAt: now },
      }),
      prisma.orderRequest.updateMany({
        where: {
          status: "PENDING",
          OR: [
            { buyerId: blockerId, sellerId: blockedId },
            { buyerId: blockedId, sellerId: blockerId },
          ],
        },
        data: { status: "REJECTED", respondedAt: now },
      }),
    ]);
    res.status(201).json({ blocked: true, userId: blockedId });
  })
);

blocksRouter.delete(
  "/:userId",
  requireAuth,
  asyncHandler(async (req, res) => {
    await prisma.userBlock.deleteMany({ where: { blockerId: req.userId!, blockedId: Number(req.params.userId) } });
    res.status(204).send();
  })
);
