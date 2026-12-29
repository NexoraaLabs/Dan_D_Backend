import express, { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { verifyWebhook } from "../../utils/stripe";
import { onAccountUpdated } from "../payouts/payouts.service";
import { failOrderPayment, markOrderPaid } from "./orders.service";

export const stripeWebhookRouter = Router();

// Stripe dashboard -> Developers -> Webhooks, both pointed at /api/webhooks/stripe:
//  1. "Your account": payment_intent.succeeded, payment_intent.payment_failed,
//     payment_intent.canceled -> signing secret in STRIPE_WEBHOOK_SECRET.
//  2. "Connected accounts": account.updated -> STRIPE_CONNECT_WEBHOOK_SECRET.
// The signature covers the raw body, so this route must be mounted before express.json().
stripeWebhookRouter.post(
  "/",
  express.raw({ type: "application/json" }),
  asyncHandler(async (req, res) => {
    const event = verifyWebhook(req.body as Buffer, req.header("stripe-signature"));
    const object = event.data.object;
    switch (event.type) {
      case "payment_intent.succeeded":
        await markOrderPaid(object.id, object.latest_charge);
        break;
      case "payment_intent.payment_failed":
        // One declined card doesn't end the checkout: the buyer can try another card on the
        // same payment. The order stays PENDING until it is paid, abandoned or expires.
        break;
      case "payment_intent.canceled":
        await failOrderPayment(object.id);
        break;
      case "account.updated":
        await onAccountUpdated(object as unknown as { id: string; payouts_enabled: boolean });
        break;
    }
    res.json({ received: true });
  })
);
