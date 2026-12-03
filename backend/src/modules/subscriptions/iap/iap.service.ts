import { prisma } from "../../../config/prisma";
import { HttpError, notFound } from "../../../utils/httpError";
import { createNotification } from "../../notifications/notifications.service";
import { fetchAppleSubscription } from "./apple";
import { fetchGoogleSubscription } from "./google";
import type { StoreState } from "./types";

const storeName = { apple: "App Store", google: "Google Play" } as const;

/** Re-reads a store subscription from Apple or Google: the only source of truth for store purchases. */
export function fetchStoreState(store: string, storeTransactionId: string) {
  if (store === "apple") return fetchAppleSubscription(storeTransactionId);
  if (store === "google") return fetchGoogleSubscription(storeTransactionId);
  throw new HttpError(400, "Unknown store");
}

/**
 * Records what the store says about a subscription and gives (or takes away) the plan.
 * `userId` is the signed-in buyer; null when a store notification arrives, in which case
 * the subscription must already be known.
 */
export async function applyStoreState(state: StoreState, userId: number | null) {
  const plan = await prisma.plan.findUnique({ where: { storeProductId: state.productId } });
  if (!plan) throw notFound(`No plan is linked to store product "${state.productId}"`);

  const [existing, replaced] = await Promise.all([
    prisma.subscription.findUnique({ where: { storeTransactionId: state.storeTransactionId } }),
    state.linkedStoreTransactionId
      ? prisma.subscription.findUnique({ where: { storeTransactionId: state.linkedStoreTransactionId } })
      : Promise.resolve(null),
  ]);

  const ownerId = existing?.userId ?? replaced?.userId ?? userId;
  if (ownerId === null) return null; // a notification for a purchase this server never saw verified
  if (userId !== null && ownerId !== userId) {
    // One store subscription can't unlock two DAN D accounts.
    throw new HttpError(409, `This ${storeName[state.store]} subscription is already used by another DAN D account.`, {
      code: "IAP_OTHER_ACCOUNT",
    });
  }

  const now = new Date();
  const status = state.entitled ? "ACTIVE" : state.revoked ? "CANCELLED" : "EXPIRED";

  return prisma.$transaction(async (tx) => {
    if (state.entitled) {
      // One active subscription per user: a store purchase replaces a web/admin one or an older store one.
      await tx.subscription.updateMany({
        where: { userId: ownerId, status: "ACTIVE", NOT: { storeTransactionId: state.storeTransactionId } },
        data: { status: "CANCELLED", autoRenew: false, renewsAt: null },
      });
    }

    const data = {
      planId: plan.id,
      amountCents: plan.priceCents,
      billingPeriod: plan.billingPeriod,
      status,
      autoRenew: state.autoRenew,
      renewsAt: state.autoRenew && state.entitled ? state.expiresAt : null,
      expiresAt: state.expiresAt,
      store: state.store,
      storeProductId: state.productId,
      storeEnvironment: state.environment,
    } as const;
    const subscription = existing
      ? await tx.subscription.update({ where: { id: existing.id }, data, include: { plan: true } })
      : await tx.subscription.create({
          data: { ...data, userId: ownerId, startedAt: now, storeTransactionId: state.storeTransactionId },
          include: { plan: true },
        });

    // One payment row per store transaction (first purchase and each renewal).
    if (state.entitled) {
      const transactionId = `${state.store}:${state.latestTransactionId}`;
      await tx.payment.upsert({
        where: { transactionId },
        create: {
          userId: ownerId,
          subscriptionId: subscription.id,
          amountCents: plan.priceCents,
          method: storeName[state.store],
          transactionId,
          status: "PAID",
          paidAt: now,
        },
        update: {},
      });
    }

    if (state.entitled) {
      await tx.user.update({ where: { id: ownerId }, data: { planId: plan.id, planExpiresAt: state.expiresAt } });
    } else {
      const other = await tx.subscription.findFirst({
        where: { userId: ownerId, status: "ACTIVE", expiresAt: { gt: now }, id: { not: subscription.id } },
      });
      if (!other) {
        const freePlan = await tx.plan.findUnique({ where: { code: "FREE" } });
        await tx.user.update({ where: { id: ownerId }, data: { planId: freePlan?.id ?? null, planExpiresAt: null } });
      }
    }

    if (!existing && state.entitled) {
      await createNotification(tx, {
        userId: ownerId,
        type: "subscription_started",
        title: `You're subscribed to ${plan.name}`,
        data: { subscriptionId: subscription.id },
      });
    }
    return subscription;
  });
}

/** Re-checks a known store subscription (scheduler, store notifications). Errors are logged, not thrown. */
export async function refreshStoreSubscription(store: string, storeTransactionId: string) {
  try {
    return await applyStoreState(await fetchStoreState(store, storeTransactionId), null);
  } catch (err) {
    console.error(`[iap] refresh failed for ${store} ${storeTransactionId.slice(0, 24)}…`, err);
    return null;
  }
}
