import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../../utils/asyncHandler";
import { requireAuth } from "../../../middleware/auth";
import { env } from "../../../config/env";
import { prisma } from "../../../config/prisma";
import { badRequest, forbidden } from "../../../utils/httpError";
import { appleConfigured, decodeJws, fetchAppleSubscription } from "./apple";
import { fetchGoogleSubscription, googleConfigured } from "./google";
import { applyStoreState, refreshStoreSubscription } from "./iap.service";

export const iapRouter = Router();

// Which stores the server can verify, and the product each plan is sold as.
iapRouter.get(
  "/config",
  asyncHandler(async (_req, res) => {
    const plans = await prisma.plan.findMany({
      where: { active: true, archivedAt: null, storeProductId: { not: null } },
      select: { id: true, code: true, name: true, storeProductId: true },
      orderBy: { priceCents: "asc" },
    });
    res.json({ apple: appleConfigured(), google: googleConfigured(), plans });
  })
);

const verifySchema = z
  .object({
    platform: z.enum(["ios", "android"]),
    productId: z.string().min(1),
    // iOS: the StoreKit transaction id (purchaseID in Flutter's in_app_purchase).
    transactionId: z.string().min(1).optional(),
    // Android: the purchase token (verificationData.serverVerificationData).
    purchaseToken: z.string().min(1).optional(),
  })
  .refine((v) => (v.platform === "ios" ? v.transactionId : v.purchaseToken), {
    message: "iOS needs transactionId; Android needs purchaseToken",
  });

// Called by the app after a purchase or a restore. Asks Apple/Google directly before giving the plan.
iapRouter.post(
  "/verify",
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = verifySchema.parse(req.body);
    const state =
      input.platform === "ios" ? await fetchAppleSubscription(input.transactionId!) : await fetchGoogleSubscription(input.purchaseToken!);
    if (state.productId !== input.productId && input.platform === "android") {
      // Android tokens belong to one product; iOS may report a newer product after an upgrade.
      throw badRequest("Purchase doesn't match the product");
    }
    const subscription = await applyStoreState(state, req.userId!);
    res.json({ entitled: state.entitled, expiresAt: state.expiresAt, subscription });
  })
);

// App Store Server Notifications V2 (App Store Connect -> App Information -> App Store Server Notifications).
// The payload only says which subscription changed; its state is re-read from Apple's API.
iapRouter.post(
  "/apple-notifications",
  asyncHandler(async (req, res) => {
    const signedPayload = z.object({ signedPayload: z.string() }).parse(req.body).signedPayload;
    const payload = decodeJws<{ notificationType?: string; data?: { signedTransactionInfo?: string; bundleId?: string } }>(signedPayload);
    const info = payload.data?.signedTransactionInfo;
    if (info && payload.data?.bundleId === env.appleBundleId) {
      const tx = decodeJws<{ originalTransactionId: string }>(info);
      await refreshStoreSubscription("apple", tx.originalTransactionId);
    }
    res.status(200).json({ ok: true });
  })
);

// Google Play Real-time developer notifications, pushed by a Pub/Sub push subscription to
// /api/subscriptions/iap/google-notifications?token=<GOOGLE_RTDN_TOKEN>.
iapRouter.post(
  "/google-notifications",
  asyncHandler(async (req, res) => {
    if (env.googleRtdnToken && req.query.token !== env.googleRtdnToken) throw forbidden();
    const data = (req.body as { message?: { data?: string } })?.message?.data;
    if (data) {
      const message = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as {
        packageName?: string;
        subscriptionNotification?: { purchaseToken: string };
      };
      const token = message.subscriptionNotification?.purchaseToken;
      if (token && message.packageName === env.googlePlayPackageName) await refreshStoreSubscription("google", token);
    }
    // Always 2xx so Pub/Sub doesn't retry forever; failures are logged.
    res.status(204).send();
  })
);
