import jwt from "jsonwebtoken";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { isViewingConversation } from "../../realtime/io";
import { readPreferences } from "../users/preferences";

// Firebase Cloud Messaging HTTP v1. One API for Android, iOS (Firebase forwards to APNs) and web.

type ServiceAccount = { project_id: string; client_email: string; private_key: string };

let account: ServiceAccount | null | undefined;
function serviceAccount() {
  if (account === undefined) {
    try {
      const parsed = env.firebaseServiceAccountJson ? (JSON.parse(env.firebaseServiceAccountJson) as ServiceAccount) : null;
      account = parsed ? { ...parsed, private_key: parsed.private_key.replace(/\\n/g, "\n") } : null;
    } catch {
      console.error("[push] FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON; push notifications are off");
      account = null;
    }
  }
  return account;
}

export const pushConfigured = () => serviceAccount() !== null;

let cached: { token: string; expiresAt: number } | null = null;
async function accessToken(sa: ServiceAccount) {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const assertion = jwt.sign({ scope: "https://www.googleapis.com/auth/firebase.messaging" }, sa.private_key, {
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
  if (!res.ok) throw new Error(`Firebase sign-in failed (${res.status})`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

// Settings -> Push Notifications. Types not listed here (messages, trades, orders, account notices)
// always push: they're about the user's own deals and safety.
const PREFERENCE_FOR_TYPE: Record<string, "auctionAlerts" | "wishlistMatches" | "nearbyTopTrades" | "weeklyDigest"> = {
  bid_outbid: "auctionAlerts",
  auction_won: "auctionAlerts",
  wishlist_match: "wishlistMatches",
};

type Payload = { userId: number; type: string; title: string; body?: string | null; data?: unknown; notificationId?: number };

/** FCM data values must all be strings. */
function stringData(payload: Payload) {
  const out: Record<string, string> = { type: payload.type };
  if (payload.notificationId) out.notificationId = String(payload.notificationId);
  if (payload.data && typeof payload.data === "object") {
    for (const [k, v] of Object.entries(payload.data as Record<string, unknown>)) {
      if (v !== null && v !== undefined) out[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
  }
  return out;
}

/** Sends one notification to every phone and browser the user is signed in on. Never throws. */
export async function sendPush(payload: Payload) {
  const sa = serviceAccount();
  if (!sa) return;
  try {
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { preferences: true, deletedAt: true, deletionRequestedAt: true, deviceTokens: { select: { token: true, platform: true } } },
    });
    if (!user || user.deletedAt || user.deletionRequestedAt || user.deviceTokens.length === 0) return;
    const pref = PREFERENCE_FOR_TYPE[payload.type];
    if (pref && !readPreferences(user.preferences).push[pref]) return;

    const data = stringData(payload);
    // A chat that's open on screen already shows the message.
    if (payload.type === "new_message" && data.conversationId && (await isViewingConversation(payload.userId, Number(data.conversationId)))) return;

    const token = await accessToken(sa);
    const url = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
    await Promise.all(
      user.deviceTokens.map(async (device) => {
        const res = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            message: {
              token: device.token,
              notification: { title: payload.title, body: payload.body ?? undefined },
              data,
              android: { priority: "HIGH", notification: { sound: "default", channel_id: "dand_default" } },
              apns: { payload: { aps: { sound: "default" } } },
              webpush: { fcm_options: { link: "/notifications" } },
            },
          }),
        });
        if (res.ok) return;
        const err = (await res.json().catch(() => null)) as { error?: { status?: string; details?: { errorCode?: string }[] } } | null;
        const code = err?.error?.details?.find((d) => d.errorCode)?.errorCode ?? err?.error?.status;
        // The app was uninstalled or the token rotated: forget it.
        if (res.status === 404 || code === "UNREGISTERED" || code === "INVALID_ARGUMENT") {
          await prisma.deviceToken.deleteMany({ where: { token: device.token } });
        } else {
          console.error(`[push] FCM ${res.status} ${code ?? ""} for user ${payload.userId}`);
        }
      })
    );
  } catch (err) {
    console.error("[push] failed", err);
  }
}
