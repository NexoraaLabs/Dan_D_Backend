import { Router } from "express";
import { Prisma, ReportStatus, ReportTargetType } from "@prisma/client";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { prisma } from "../../config/prisma";
import { badRequest, notFound } from "../../utils/httpError";
import { pageArgs, pageQuerySchema, recordAudit } from "./admin.shared";

export const adminReportsRouter = Router();

const userSummary = { select: { id: true, username: true, fullName: true, avatarUrl: true, status: true } };

const listQuerySchema = pageQuerySchema.extend({
  status: z.nativeEnum(ReportStatus).optional(),
  targetType: z.nativeEnum(ReportTargetType).optional(),
  reportedUserId: z.coerce.number().int().optional(),
});

// Admin screen: Reports queue. Open reports, oldest first, so nothing waits past 24 hours.
adminReportsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const where: Prisma.ReportWhereInput = { status: q.status, targetType: q.targetType, reportedUserId: q.reportedUserId };
    const [items, total, open] = await Promise.all([
      prisma.report.findMany({
        where,
        include: { reporter: userSummary, reportedUser: userSummary, handledBy: userSummary },
        orderBy: q.status === "OPEN" ? { createdAt: "asc" } : { createdAt: "desc" },
        ...pageArgs(q),
      }),
      prisma.report.count({ where }),
      prisma.report.count({ where: { status: "OPEN" } }),
    ]);
    res.json({ items, total, open, page: q.page, pageSize: q.pageSize });
  })
);

/** The reported thing itself, so the admin can judge it without leaving the queue. */
async function loadTarget(targetType: ReportTargetType, targetId: number) {
  switch (targetType) {
    case "USER":
      return prisma.user.findUnique({
        where: { id: targetId },
        select: { id: true, username: true, fullName: true, avatarUrl: true, bio: true, status: true, createdAt: true },
      });
    case "ITEM":
      return prisma.item.findUnique({ where: { id: targetId }, include: { images: { orderBy: { position: "asc" as const } }, listing: true } });
    case "LISTING":
      return prisma.marketplaceListing.findUnique({ where: { id: targetId }, include: { item: { include: { images: { orderBy: { position: "asc" as const } } } }, auction: true } });
    case "MESSAGE":
      return prisma.message.findUnique({ where: { id: targetId } });
  }
}

adminReportsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const report = await prisma.report.findUnique({
      where: { id: Number(req.params.id) },
      include: { reporter: userSummary, reportedUser: userSummary, handledBy: userSummary },
    });
    if (!report) throw notFound("Report not found");
    const [target, otherReports, priorActions] = await Promise.all([
      loadTarget(report.targetType, report.targetId),
      // How often this user has been reported, to spot repeat offenders.
      prisma.report.count({ where: { reportedUserId: report.reportedUserId, id: { not: report.id } } }),
      prisma.moderationRecord.findMany({ where: { userId: report.reportedUserId }, orderBy: { createdAt: "desc" }, take: 10 }),
    ]);
    res.json({ ...report, target, otherReportsAgainstUser: otherReports, moderationHistory: priorActions });
  })
);

const REMOVED_MESSAGE = "[This message was removed by a moderator]";

/** Takes the reported content down. Users themselves are handled with the warn/suspend/ban actions. */
async function removeContent(tx: Prisma.TransactionClient, targetType: ReportTargetType, targetId: number) {
  switch (targetType) {
    case "USER":
      throw badRequest("To act on a user, use warn, suspend or ban in User Management");
    case "MESSAGE":
      await tx.message.update({ where: { id: targetId }, data: { body: REMOVED_MESSAGE, attachmentUrl: null } });
      return;
    case "LISTING":
      await tx.marketplaceListing.update({ where: { id: targetId }, data: { status: "CANCELLED" } });
      return;
    case "ITEM": {
      // Items can sit in orders and past trades, so they're taken off the market and stripped of
      // their pictures and text rather than deleted.
      await tx.marketplaceListing.updateMany({ where: { itemId: targetId, status: "ACTIVE" }, data: { status: "CANCELLED" } });
      await tx.itemImage.deleteMany({ where: { itemId: targetId } });
      await tx.item.update({
        where: { id: targetId },
        data: { title: "Removed item", description: null, status: "HAVE" },
      });
      return;
    }
  }
}

const resolveSchema = z.object({
  status: z.enum(["ACTIONED", "DISMISSED"]),
  // Take the reported item, listing or message down. Not for USER reports.
  removeContent: z.boolean().default(false),
  note: z.string().trim().max(2000).optional(),
});

// Admin: close a report. Closing it also closes every other open report on the same thing.
adminReportsRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const input = resolveSchema.parse(req.body ?? {});
    const report = await prisma.report.findUnique({ where: { id: Number(req.params.id) } });
    if (!report) throw notFound("Report not found");
    if (input.removeContent && input.status !== "ACTIONED") throw badRequest("Removing content means the report is ACTIONED");

    const updated = await prisma.$transaction(async (tx) => {
      if (input.removeContent) await removeContent(tx, report.targetType, report.targetId);
      const data = {
        status: input.status,
        handledById: req.userId!,
        handledAt: new Date(),
        adminNote: input.note,
        ...(input.removeContent ? { contentRemoved: true } : {}),
      };
      await tx.report.updateMany({
        where: { targetType: report.targetType, targetId: report.targetId, status: "OPEN", id: { not: report.id } },
        data,
      });
      await recordAudit(tx, {
        actorId: req.userId!,
        action: input.removeContent ? "report.remove_content" : `report.${input.status.toLowerCase()}`,
        targetType: "report",
        targetId: report.id,
        reason: input.note,
        data: { targetType: report.targetType, targetId: report.targetId },
      });
      return tx.report.update({ where: { id: report.id }, data });
    });
    res.json(updated);
  })
);
