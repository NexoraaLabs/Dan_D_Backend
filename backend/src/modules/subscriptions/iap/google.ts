import jwt from "jsonwebtoken";
import { env } from "../../../config/env";
import { HttpError } from "../../../utils/httpError";
import type { StoreState } from "./types";

// Google Play Developer API: purchases.subscriptionsv2
const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

type ServiceAccount = { client_email: string; private_key: string };

export function googleConfigured() {
  return Boolean(env.googleServiceAccountJson);
}

function serviceAccount(): ServiceAccount {
  if (!env.googleServiceAccountJson) {
    throw new HttpError(503, "Google Play purchases aren't set up on the server yet", { code: "IAP_NOT_CONFIGURED" });
  }
  const parsed = JSON.parse(env.googleServiceAccountJson) as ServiceAccount;
  return { ...parsed, private_key: parsed.private_key.replace(/\\n/g, "\n") };
}

let cached: { token: string; expiresAt: number } | null = null;

async function accessToken() {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const sa = serviceAccount();
  const assertion = jwt.sign({ scope: "https://www.googleapis.com/auth/androidpublisher" }, sa.private_key, {
    algorithm: "RS256",
    issuer: sa.client_email,
    audience: "https://oauth2.googleapis.com/token",
    expiresIn: "1h",
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new HttpError(502, `Google sign-in for Play checks failed (${res.status})`, { code: "IAP_STORE_ERROR" });
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

type SubscriptionV2 = {
  subscriptionState: string;
  latestOrderId?: string;
  linkedPurchaseToken?: string;
  acknowledgementState?: string;
  testPurchase?: object;
  lineItems?: { productId: string; expiryTime?: string; autoRenewingPlan?: { autoRenewEnabled?: boolean } }[];
};

const ENTITLED_STATES = new Set(["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_CANCELED"]);

/** The current state of the Play subscription behind `purchaseToken`, acknowledging it if the app hasn't yet. */
export async function fetchGoogleSubscription(purchaseToken: string): Promise<StoreState> {
  const pkg = encodeURIComponent(env.googlePlayPackageName);
  const headers = { Authorization: `Bearer ${await accessToken()}` };
  const res = await fetch(`${API}/${pkg}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`, { headers });
  if (res.status === 404 || res.status === 410) throw new HttpError(404, "Google Play doesn't know this purchase", { code: "IAP_NOT_FOUND" });
  if (!res.ok) throw new HttpError(502, `Google Play check failed (${res.status})`, { code: "IAP_STORE_ERROR" });
  const sub = (await res.json()) as SubscriptionV2;

  // A plan change can leave several line items; the one ending last is the current plan.
  const item = [...(sub.lineItems ?? [])].sort((a, b) => Date.parse(b.expiryTime ?? "0") - Date.parse(a.expiryTime ?? "0"))[0];
  if (!item) throw new HttpError(400, "This Google Play purchase has no subscription", { code: "IAP_NOT_FOUND" });
  const expiresAt = new Date(item.expiryTime ?? 0);

  // Unacknowledged purchases are refunded by Google after 3 days.
  if (sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING" && sub.subscriptionState === "SUBSCRIPTION_STATE_ACTIVE") {
    await fetch(`${API}/${pkg}/purchases/subscriptions/${encodeURIComponent(item.productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`, {
      method: "POST",
      headers,
    }).catch(() => undefined);
  }

  return {
    store: "google",
    productId: item.productId,
    storeTransactionId: purchaseToken,
    latestTransactionId: sub.latestOrderId ?? purchaseToken.slice(0, 64),
    expiresAt,
    entitled: ENTITLED_STATES.has(sub.subscriptionState) && expiresAt > new Date(),
    revoked: sub.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED" && expiresAt > new Date(),
    autoRenew: item.autoRenewingPlan?.autoRenewEnabled === true && sub.subscriptionState === "SUBSCRIPTION_STATE_ACTIVE",
    environment: sub.testPurchase ? "Sandbox" : "Production",
    linkedStoreTransactionId: sub.linkedPurchaseToken,
  };
}
