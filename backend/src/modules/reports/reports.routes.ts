import { Router } from "express";
import { ReportReason, ReportTargetType } from "@prisma/client";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireAuth } from "../../middleware/auth";
import { prisma } from "../../config/prisma";
import { badRequest, forbidden, notFound } from "../../utils/httpError";
import { createNotification } from "../notifications/notifications.service";

export const reportsRouter = Router();

/** Finds who is responsible for the reported thing, and checks the reporter is allowed to see it. */
async function resolveReportedUser(reporterId: number, targetType: ReportTargetType, targetId: number): Promise<number> {
  switch (targetType) {
    case "USER": {
      const user = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
      if (!user) throw notFound("User not found");
      return user.id;
    }
    case "ITEM": {
      const item = await prisma.item.findUnique({ where: { id: targetId }, select: { ownerId: true } });
      if (!item) throw notFound("Item not found");
      return item.ownerId;
    }
    case "LISTING": {
      const listing = await prisma.marketplaceListing.findUnique({ where: { id: targetId }, select: { sellerId: true } });
      if (!listing) throw notFound("Listing not found");
      return listing.sellerId;
    }
    case "MESSAGE": {
      const message = await prisma.message.findUnique({
        where: { id: targetId },
        select: { senderId: true, conversation: { select: { participants: { select: { userId: true } } } } },
      });
      if (!message) throw notFound("Message not found");
      // Only someone in the conversation can report a message from it.
      if (!message.conversation.participants.some((p) => p.userId === reporterId)) throw forbidden();
      return message.senderId;
    }
  }
}

const reportSchema = z.object({
  targetType: z.nativeEnum(ReportTargetType),
  targetId: z.number().int(),
  reason: z.nativeEnum(ReportReason),
  details: z.string().trim().max(2000).optional(),
});

// "Report" on a profile, item, listing or chat message.
reportsRouter.post(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = reportSchema.parse(req.body);
    const reporterId = req.userId!;
    const reportedUserId = await resolveReportedUser(reporterId, input.targetType, input.targetId);
    if (reportedUserId === reporterId) throw badRequest("You can't report your own content");

    // Reporting the same thing again while it's still open just returns the existing report.
    const existing = await prisma.report.findFirst({
      where: { reporterId, targetType: input.targetType, targetId: input.targetId, status: "OPEN" },
    });
    if (existing) {
      res.status(200).json(existing);
      return;
    }

    const report = await prisma.report.create({ data: { ...input, reporterId, reportedUserId } });

    // Let the moderators know straight away; Apple expects reports to be handled within 24 hours.
    const admins = await prisma.user.findMany({ where: { isAdmin: true, status: "ACTIVE" }, select: { id: true } });
    await Promise.all(
      admins.map((a) =>
        createNotification(prisma, {
          userId: a.id,
          type: "report_new",
          title: "New report to review",
          body: `${input.targetType.toLowerCase()} reported for ${input.reason.toLowerCase()}`,
          data: { reportId: report.id },
        })
      )
    );

    res.status(201).json(report);
  })
);
