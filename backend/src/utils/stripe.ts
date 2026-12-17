import crypto from "crypto";
import { env } from "../config/env";
import { HttpError } from "./httpError";

export const stripeEnabled = () => Boolean(env.stripeSecretKey);

type PaymentIntent = {
  id: string;
  client_secret: string;
  status: string;
  latest_charge: string | null;
  metadata: Record<string, string>;
};

// Stripe's REST API takes form-encoded bodies with bracketed keys for nested
// objects, e.g. metadata[orderId]=12.
function form(params: Record<string, string | number | Record<string, string | number>>) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "object") {
      for (const [k, v] of Object.entries(value)) body.append(`${key}[${k}]`, String(v));
    } else {
      body.append(key, String(value));
    }
  }
  return body;
}

async function call<T>(method: "GET" | "POST", path: string, params?: Parameters<typeof form>[0], idempotencyKey?: string): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${env.stripeSecretKey}` };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers,
    body: params ? form(params) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok) {
    console.error(`[stripe] ${method} ${path} -> ${res.status}`, data.error);
    throw new HttpError(502, "Payment provider error. Try again.");
  }
  return data;
}

/**
 * Returns a Stripe Customer id for a buyer. Reuses the stored one while Stripe still
 * has it; makes a new one if there is none, or if it was deleted or belongs to other
 * keys (test vs live, or a different Stripe account).
 */
export async function ensureCustomer(input: {
  userId: number;
  email: string;
  name: string;
  existingId: string | null;
}): Promise<string> {
  if (input.existingId) {
    const res = await fetch(`https://api.stripe.com/v1/customers/${encodeURIComponent(input.existingId)}`, {
      headers: { Authorization: `Bearer ${env.stripeSecretKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json()) as { id?: string; deleted?: boolean; error?: { code?: string } };
    if (res.ok && data.id && !data.deleted) return data.id;
    if (res.status !== 404) {
      console.error(`[stripe] GET /customers -> ${res.status}`, data.error);
      throw new HttpError(502, "Payment provider error. Try again.");
    }
  }
  const customer = await call<{ id: string }>("POST", "/customers", {
    email: input.email,
    name: input.name,
    metadata: { userId: input.userId },
  });
  return customer.id;
}

export function createPaymentIntent(input: {
  amountCents: number;
  orderId: number;
  buyerId: number;
  customerId: string;
  description: string;
}) {
  return call<PaymentIntent>(
    "POST",
    "/payment_intents",
    {
      amount: input.amountCents,
      currency: "usd",
      customer: input.customerId,
      description: input.description,
      // Cards only: bank debits take days to clear and would outlive the 30-minute hold on the chip.
      "payment_method_types[0]": "card",
      metadata: { orderId: input.orderId, buyerId: input.buyerId },
    },
    // Retrying the same checkout must not create a second charge.
    `order-${input.orderId}`
  );
}

export function getPaymentIntent(id: string) {
  return call<PaymentIntent>("GET", `/payment_intents/${id}`);
}

export function cancelPaymentIntent(id: string) {
  return call<PaymentIntent>("POST", `/payment_intents/${id}/cancel`);
}

export function refundPayment(input: { paymentIntentId: string; orderId: number }) {
  return call<{ id: string; status: string }>(
    "POST",
    "/refunds",
    { payment_intent: input.paymentIntentId, metadata: { orderId: input.orderId } },
    `refund-order-${input.orderId}`
  );
}

// --- Connect: sellers get paid through Express accounts ---------------------

export type ConnectAccount = { id: string; payouts_enabled: boolean; details_submitted: boolean };

// Stripe accounts opened in late 2026 can't create connected accounts through
// v1 /accounts any more, only through v2 (JSON body, pinned version). Everything
// else about a seller (onboarding link, status, transfers) still goes through v1.
const STRIPE_V2_VERSION = "2026-12-16.endive";

export async function createConnectAccount(input: { userId: number; email: string; country: "US" | "CA" }) {
  const res = await fetch("https://api.stripe.com/v2/core/accounts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.stripeSecretKey}`,
      "Stripe-Version": STRIPE_V2_VERSION,
      "Content-Type": "application/json",
      "Idempotency-Key": `connect-account-v2-${input.userId}`,
    },
    body: JSON.stringify({
      contact_email: input.email,
      identity: { country: input.country },
      dashboard: "express",
      // DAN D pays Stripe's fees and covers refunds and disputes.
      defaults: { responsibilities: { fees_collector: "application", losses_collector: "application" } },
      // Sellers only receive transfers; they never take card payments themselves.
      configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
      metadata: { userId: String(input.userId) },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json()) as { id?: string; error?: { message?: string } };
  if (!res.ok || !data.id) {
    console.error(`[stripe] POST /v2/core/accounts -> ${res.status}`, data.error);
    throw new HttpError(502, "Payment provider error. Try again.");
  }
  return { id: data.id };
}

export function getConnectAccount(id: string) {
  return call<ConnectAccount>("GET", `/accounts/${id}`);
}

/** One-time URL to Stripe's hosted payout setup. Expires after a few minutes. */
export async function createOnboardingLink(accountId: string, returnUrl: string, refreshUrl: string) {
  const link = await call<{ url: string }>("POST", "/account_links", {
    account: accountId,
    type: "account_onboarding",
    return_url: returnUrl,
    refresh_url: refreshUrl,
  });
  return link.url;
}

/** Express dashboard link where a seller sees their payouts and bank details. */
export async function createDashboardLink(accountId: string) {
  const link = await call<{ url: string }>("POST", `/accounts/${accountId}/login_links`);
  return link.url;
}

/** Sends an order's money from DanD's balance to the seller's Stripe account. */
export function transferToSeller(input: { orderId: number; amountCents: number; accountId: string; chargeId?: string | null }) {
  return call<{ id: string }>(
    "POST",
    "/transfers",
    {
      amount: input.amountCents,
      currency: "usd",
      destination: input.accountId,
      transfer_group: `order-${input.orderId}`,
      ...(input.chargeId ? { source_transaction: input.chargeId } : {}),
      metadata: { orderId: input.orderId },
    },
    // A double click or a retry must never pay the seller twice.
    `transfer-order-${input.orderId}`
  );
}

export type StripeEvent = { id: string; type: string; data: { object: PaymentIntent } };

/** Checks the Stripe-Signature header against the raw body (5 minute tolerance). */
export function verifyWebhook(rawBody: Buffer, header: string | undefined): StripeEvent {
  const secrets = [env.stripeWebhookSecret, env.stripeConnectWebhookSecret].filter((s): s is string => Boolean(s));
  if (secrets.length === 0 || !header) throw new HttpError(400, "Missing webhook signature");

  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const signatures = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  const timestamp = Number(parts.t);
  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > 300) throw new HttpError(400, "Stale webhook");

  const payload = `${parts.t}.${rawBody.toString("utf8")}`;
  const ok = secrets.some((secret) => {
    const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
    return signatures.some((sig) => sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
  });
  if (!ok) throw new HttpError(400, "Bad webhook signature");
  return JSON.parse(rawBody.toString("utf8")) as StripeEvent;
}
