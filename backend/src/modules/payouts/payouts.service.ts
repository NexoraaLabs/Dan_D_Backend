import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { HttpError, badRequest, notFound } from "../../utils/httpError";
import {
  createConnectAccount,
  createDashboardLink,
  createOnboardingLink,
  getConnectAccount,
  stripeEnabled,
} from "../../utils/stripe";

function requireStripe() {
  if (!stripeEnabled()) throw new HttpError(503, "Payouts aren't available yet.", { code: "PAYMENTS_UNAVAILABLE" });
}

/**
 * Wallet -> Get paid. Creates the seller's Stripe Express account on first use and
 * returns a Stripe-hosted page where they add their bank and ID details.
 */
export async function startOnboarding(userId: number, country: "US" | "CA" = "US") {
  requireStripe();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, stripeAccountId: true } });
  if (!user) throw notFound("User not found");

  let accountId = user.stripeAccountId;
  if (!accountId) {
    const account = await createConnectAccount({ userId, email: user.email, country });
    accountId = account.id;
    await prisma.user.update({ where: { id: userId }, data: { stripeAccountId: accountId } });
  }
  const url = await createOnboardingLink(accountId, `${env.webAppUrl}/payouts/return`, `${env.webAppUrl}/payouts/refresh`);
  return { url };
}

/** Reads the account from Stripe and stores whether payouts are switched on. */
export async function syncPayoutAccount(userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { stripeAccountId: true, stripePayoutsEnabled: true } });
  if (!user?.stripeAccountId || !stripeEnabled()) {
    return { connected: Boolean(user?.stripeAccountId), payoutsEnabled: Boolean(user?.stripePayoutsEnabled), detailsSubmitted: false };
  }
  const account = await getConnectAccount(user.stripeAccountId);
  if (account.payouts_enabled !== user.stripePayoutsEnabled) {
    await prisma.user.update({ where: { id: userId }, data: { stripePayoutsEnabled: account.payouts_enabled } });
  }
  return { connected: true, payoutsEnabled: account.payouts_enabled, detailsSubmitted: account.details_submitted };
}

/** Stripe's account.updated webhook (Connect endpoint). */
export async function onAccountUpdated(account: { id: string; payouts_enabled: boolean }) {
  await prisma.user.updateMany({
    where: { stripeAccountId: account.id },
    data: { stripePayoutsEnabled: account.payouts_enabled },
  });
}

/** Seller's own Stripe Express dashboard (payout history, bank details). */
export async function dashboardLink(userId: number) {
  requireStripe();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { stripeAccountId: true } });
  if (!user?.stripeAccountId) throw badRequest("Set up payouts first");
  return { url: await createDashboardLink(user.stripeAccountId) };
}
