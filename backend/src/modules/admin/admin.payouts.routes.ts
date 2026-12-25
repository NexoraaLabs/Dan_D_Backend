import { Router } from "express";
import { PayoutStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { prisma } from "../../config/prisma";
import { markPayoutReleased, releasePayout } from "../orders/orders.service";
import { adminUserSelect, pageArgs, pageQuerySchema } from "./admin.shared";

export const adminPayoutsRouter = Router();

const listQuerySchema = pageQuerySchema.extend({
  status: z.nativeEnum(PayoutStatus).optional(),
});

const sellerSelect = { ...adminUserSelect, stripeAccountId: true, stripePayoutsEnabled: true } satisfies Prisma.UserSelect;

// Admin screen: Payouts. Default view is what's waiting: READY first, then HELD.
adminPayoutsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const q = listQuerySchema.parse(req.query);
    const where: Prisma.OrderWhereInput = q.status
      ? { payoutStatus: q.status }
      : { payoutStatus: { in: ["READY", "HELD"] } };
    const [items, total, totals] = await Promise.all([
      prisma.order.findMany({
        where,
        include: {
          seller: { select: sellerSelect },
          buyer: { select: adminUserSelect },
          items: { include: { item: { select: { id: true, title: true, images: { orderBy: { position: "asc" as const }, take: 1 } } } } },
        },
        orderBy: [{ payoutStatus: "desc" }, { deliveredAt: "asc" }, { createdAt: "asc" }],
        ...pageArgs(q),
      }),
      prisma.order.count({ where }),
      prisma.order.groupBy({ by: ["payoutStatus"], _sum: { totalCents: true }, _count: true }),
    ]);
    res.json({
      items,
      total,
      page: q.page,
      pageSize: q.pageSize,
      summary: Object.fromEntries(totals.map((t) => [t.payoutStatus, { count: t._count, cents: t._sum.totalCents ?? 0 }])),
    });
  })
);

// Release button: Stripe transfer to the seller's connected account.
adminPayoutsRouter.post(
  "/:orderId/release",
  asyncHandler(async (req, res) => {
    res.json(await releasePayout(Number(req.params.orderId), req.userId!));
  })
);

const markSchema = z.object({ transferId: z.string().trim().min(3).max(100) });

// For a transfer the admin made by hand in the Stripe dashboard (Connect -> account -> Send funds).
adminPayoutsRouter.post(
  "/:orderId/mark-released",
  asyncHandler(async (req, res) => {
    const { transferId } = markSchema.parse(req.body);
    res.json(await markPayoutReleased(Number(req.params.orderId), req.userId!, transferId));
  })
);
