import { prisma } from "../config/prisma";
import { closeAuction } from "../modules/auctions/auctions.service";
import { refreshStoreSubscription } from "../modules/subscriptions/iap/iap.service";
import { purgeDueAccounts } from "../modules/users/account-deletion";
import { autoConfirmShippedOrders, expireUnpaidOrders } from "../modules/orders/orders.service";

const TICK_MS = 60 * 1000;

// Time-driven state changes nothing else triggers: auctions go live at startsAt
// and settle at endsAt; promotions expire at endsAt. Runs in-process, which is
// fine for a single server instance; move to a queue if the API is scaled out.
export async function runScheduledJobs(now = new Date()) {
  await prisma.auction.updateMany({
    where: { status: "SCHEDULED", startsAt: { lte: now }, endsAt: { gt: now } },
    data: { status: "LIVE" },
  });

  const due = await prisma.auction.findMany({
    where: { status: { in: ["SCHEDULED", "LIVE"] }, endsAt: { lte: now } },
    select: { id: true },
  });
  for (const { id } of due) {
    try {
      await closeAuction(id);
    } catch (err) {
      console.error(`[scheduler] failed to close auction ${id}`, err);
    }
  }

  await expireUnpaidOrders(now);
  await autoConfirmShippedOrders(now);

  await prisma.promotion.updateMany({
    where: { status: { in: ["ACTIVE", "PAUSED"] }, endsAt: { lte: now } },
    data: { status: "EXPIRED" },
  });

  // App Store / Google Play subscriptions renew on the store's side. Before ending one, ask the
  // store again in case a renewal notification was missed. Renewed ones get a later expiresAt.
  const storeDue = await prisma.subscription.findMany({
    where: { status: "ACTIVE", expiresAt: { lte: now }, store: { not: null }, storeTransactionId: { not: null } },
    select: { store: true, storeTransactionId: true },
    take: 50,
  });
  for (const sub of storeDue) await refreshStoreSubscription(sub.store!, sub.storeTransactionId!);

  // Subscriptions end at expiresAt and the user drops back to the Free plan.
  // Web/admin subscriptions don't renew on their own yet (no card processor).
  const ended = await prisma.subscription.findMany({
    where: { status: "ACTIVE", expiresAt: { lte: now } },
    select: { id: true, userId: true },
  });
  if (ended.length > 0) {
    const freePlan = await prisma.plan.findUnique({ where: { code: "FREE" } });
    await prisma.$transaction([
      prisma.subscription.updateMany({ where: { id: { in: ended.map((s) => s.id) } }, data: { status: "EXPIRED" } }),
      prisma.user.updateMany({
        where: { id: { in: ended.map((s) => s.userId) }, subscriptions: { none: { status: "ACTIVE", expiresAt: { gt: now } } } },
        data: { planId: freePlan?.id ?? null, planExpiresAt: null },
      }),
    ]);
  }

  // Accounts whose 14-day deletion grace period is over (Settings -> Delete Account).
  await purgeDueAccounts(now);
}

export function startScheduler() {
  const tick = () => runScheduledJobs().catch((err) => console.error("[scheduler] tick failed", err));
  tick();
  return setInterval(tick, TICK_MS).unref();
}
