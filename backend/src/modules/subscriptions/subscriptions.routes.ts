import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireAuth } from "../../middleware/auth";
import { prisma } from "../../config/prisma";
import { badRequest, HttpError, notFound } from "../../utils/httpError";
import { createNotification } from "../notifications/notifications.service";
import { countTrades } from "../plans/plan-limit";

export const subscriptionsRouter = Router();

/** Apple and Google own renewal for store purchases: users change them in their phone's settings. */
function assertNotStore(subscription: { store: string | null }) {
  if (!subscription.store) return;
  const where = subscription.store === "apple" ? "Settings → Apple ID → Subscriptions" : "Google Play → Payments & subscriptions";
  throw new HttpError(409, `This subscription was bought in the app. Change or cancel it in ${where}.`, { code: "STORE_MANAGED" });
}

function periodEnd(start: Date, billingPeriod: string): Date {
  const end = new Date(start);
  if (billingPeriod === "month") end.setMonth(end.getMonth() + 1);
  else end.setFullYear(end.getFullYear() + 1);
  return end;
}

// Screens: My Profile -> Subscription Plan, Choose Your Plan ("Current" badge).
subscriptionsRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const [user, subscription, tradeCount] = await Promise.all([
      prisma.user.findUniqueOrThrow({
        where: { id: req.userId! },
        select: { plan: true, trialEndsAt: true, planExpiresAt: true, _count: { select: { items: true, bids: true } } },
      }),
      prisma.subscription.findFirst({
        where: { userId: req.userId!, status: "ACTIVE" },
        include: { plan: true },
        orderBy: { createdAt: "desc" },
      }),
      countTrades(req.userId!),
    ]);
    res.json({
      plan: user.plan,
      trialEndsAt: user.trialEndsAt,
      planExpiresAt: user.planExpiresAt,
      itemCount: user._count.items,
      bidCount: user._count.bids,
      tradeCount,
      subscription,
    });
  })
);

// Plans are paid for in the stores (POST /api/subscriptions/iap/verify) and, later, with
// Stripe on the web. This route used to grant any plan without a charge, so it now only
// tells old app and web builds where to buy. Admins give plans with
// POST /api/admin/users/:id/grant-plan.
subscriptionsRouter.post(
  "/",
  requireAuth,
  asyncHandler(async () => {
    throw new HttpError(403, "Plans are bought in the DAN D app on iPhone or Android.", { code: "BUY_IN_STORE" });
  })
);

/**
 * Starts a plan the user didn't pay for in a store: an admin grant. Ends any other active
 * subscription, sets the user's plan and notifies them. No payment row is written, so
 * revenue figures only count real charges.
 */
export async function grantPlan(input: { userId: number; planId: number; months?: number }) {
  const plan = await prisma.plan.findUnique({ where: { id: input.planId } });
  if (!plan || !plan.active || plan.archivedAt) throw notFound("Plan not available");
  if (plan.billingPeriod === "trial_15d") throw badRequest("The free trial starts automatically when you sign up");

  const current = await prisma.subscription.findFirst({ where: { userId: input.userId, status: "ACTIVE" } });
  if (current?.store) {
    throw badRequest("This user pays for a plan in the App Store or Google Play. It has to end there first.");
  }

  const now = new Date();
  const expiresAt = input.months ? new Date(now) : periodEnd(now, plan.billingPeriod);
  if (input.months) expiresAt.setMonth(expiresAt.getMonth() + input.months);

  return prisma.$transaction(async (tx) => {
    await tx.subscription.updateMany({
      where: { userId: input.userId, status: "ACTIVE" },
      data: { status: "CANCELLED", autoRenew: false },
    });
    const created = await tx.subscription.create({
      data: {
        userId: input.userId,
        planId: plan.id,
        amountCents: 0,
        billingPeriod: plan.billingPeriod,
        autoRenew: false,
        startedAt: now,
        renewsAt: null,
        expiresAt,
      },
      include: { plan: true },
    });
    await tx.user.update({ where: { id: input.userId }, data: { planId: plan.id, planExpiresAt: expiresAt } });
    await createNotification(tx, {
      userId: input.userId,
      type: "subscription_started",
      title: `You're on the ${plan.name}`,
      data: { subscriptionId: created.id },
    });
    return created;
  });
}

// Screen: Subscription Plan -> auto-renew toggle.
subscriptionsRouter.patch(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { autoRenew } = z.object({ autoRenew: z.boolean() }).parse(req.body);
    const current = await prisma.subscription.findFirst({ where: { userId: req.userId!, status: "ACTIVE" } });
    if (!current) throw notFound("No active subscription");
    assertNotStore(current);
    const updated = await prisma.subscription.update({
      where: { id: current.id },
      data: { autoRenew, renewsAt: autoRenew ? current.expiresAt : null },
      include: { plan: true },
    });
    res.json(updated);
  })
);

// Cancelling stops renewal; the plan stays usable until expiresAt, when the scheduler ends it.
subscriptionsRouter.post(
  "/me/cancel",
  requireAuth,
  asyncHandler(async (req, res) => {
    const current = await prisma.subscription.findFirst({ where: { userId: req.userId!, status: "ACTIVE" } });
    if (!current) throw notFound("No active subscription");
    assertNotStore(current);
    const updated = await prisma.subscription.update({
      where: { id: current.id },
      data: { autoRenew: false, renewsAt: null },
      include: { plan: true },
    });
    res.json(updated);
  })
);
