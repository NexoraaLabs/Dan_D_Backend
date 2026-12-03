import jwt from "jsonwebtoken";
import { env } from "../../../config/env";
import { HttpError } from "../../../utils/httpError";
import type { StoreState } from "./types";

// App Store Server API: https://developer.apple.com/documentation/appstoreserverapi
const HOSTS = {
  Production: "https://api.storekit.itunes.apple.com",
  Sandbox: "https://api.storekit-sandbox.itunes.apple.com",
} as const;

export function appleConfigured() {
  return Boolean(env.appleIapIssuerId && env.appleIapKeyId && env.appleIapPrivateKey);
}

function token() {
  if (!appleConfigured()) throw new HttpError(503, "App Store purchases aren't set up on the server yet", { code: "IAP_NOT_CONFIGURED" });
  return jwt.sign({ bid: env.appleBundleId }, env.appleIapPrivateKey!, {
    algorithm: "ES256",
    keyid: env.appleIapKeyId,
    issuer: env.appleIapIssuerId,
    audience: "appstoreconnect-v1",
    expiresIn: "20m",
    header: { alg: "ES256", kid: env.appleIapKeyId, typ: "JWT" },
  });
}

/**
 * Reads the payload of a JWS Apple signed. Only used on data fetched straight from Apple's API
 * over TLS, or to find which transaction to fetch, so the signature chain isn't re-checked.
 */
export function decodeJws<T>(jws: string): T {
  const part = jws.split(".")[1];
  if (!part) throw new HttpError(400, "Malformed signed data from Apple");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
}

type JwsTransaction = {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  bundleId: string;
  expiresDate?: number;
  revocationDate?: number;
  environment: "Production" | "Sandbox";
};
type JwsRenewal = { autoRenewStatus?: 0 | 1 };
type StatusResponse = {
  bundleId: string;
  environment: "Production" | "Sandbox";
  data: { lastTransactions: { originalTransactionId: string; status: 1 | 2 | 3 | 4 | 5; signedTransactionInfo: string; signedRenewalInfo: string }[] }[];
};

async function getStatuses(transactionId: string, environment: keyof typeof HOSTS) {
  const res = await fetch(`${HOSTS[environment]}/inApps/v1/subscriptions/${encodeURIComponent(transactionId)}`, {
    headers: { Authorization: `Bearer ${token()}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(502, `App Store check failed (${res.status})`, { code: "IAP_STORE_ERROR" });
  return (await res.json()) as StatusResponse;
}

/** The current state of the subscription that `transactionId` belongs to. Production first, then Sandbox (TestFlight / review). */
export async function fetchAppleSubscription(transactionId: string): Promise<StoreState> {
  const response = (await getStatuses(transactionId, "Production")) ?? (await getStatuses(transactionId, "Sandbox"));
  if (!response) throw new HttpError(404, "The App Store doesn't know this purchase", { code: "IAP_NOT_FOUND" });
  if (response.bundleId !== env.appleBundleId) throw new HttpError(400, "This purchase is for a different app", { code: "IAP_WRONG_APP" });

  const all = response.data.flatMap((group) => group.lastTransactions);
  // The latest transaction for the chain this purchase belongs to; one subscription group means one chain per user.
  const decoded = all.map((t) => ({ ...t, tx: decodeJws<JwsTransaction>(t.signedTransactionInfo) }));
  const mine =
    decoded.find((t) => t.tx.transactionId === transactionId || t.tx.originalTransactionId === transactionId) ??
    decoded.find((t) => t.originalTransactionId) ??
    null;
  if (!mine) throw new HttpError(404, "The App Store doesn't know this purchase", { code: "IAP_NOT_FOUND" });

  const renewal = decodeJws<JwsRenewal>(mine.signedRenewalInfo);
  const expiresAt = new Date(mine.tx.expiresDate ?? 0);
  const revoked = mine.status === 5 || Boolean(mine.tx.revocationDate);
  // 1 active, 3 billing retry, 4 grace period, 2 expired, 5 revoked.
  const entitled = !revoked && (mine.status === 1 || mine.status === 4 || expiresAt > new Date());

  return {
    store: "apple",
    productId: mine.tx.productId,
    storeTransactionId: mine.tx.originalTransactionId,
    latestTransactionId: mine.tx.transactionId,
    expiresAt,
    entitled,
    revoked,
    autoRenew: renewal.autoRenewStatus === 1,
    environment: response.environment,
  };
}
