import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireAuth } from "../../middleware/auth";
import { sellerBalance } from "../orders/orders.service";
import { dashboardLink, startOnboarding, syncPayoutAccount } from "./payouts.service";

export const payoutsRouter = Router();

// Wallet -> "Sales" card: pending / ready / paid out, plus payout setup state.
payoutsRouter.get(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const account = await syncPayoutAccount(req.userId!);
    const balance = await sellerBalance(req.userId!);
    res.json({ ...balance, payoutAccount: account });
  })
);

const onboardSchema = z.object({ country: z.enum(["US", "CA"]).default("US") });

// Wallet -> Get paid: open the returned URL in a browser (app) or redirect (web).
payoutsRouter.post(
  "/onboard",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { country } = onboardSchema.parse(req.body ?? {});
    res.json(await startOnboarding(req.userId!, country));
  })
);

payoutsRouter.post(
  "/dashboard",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await dashboardLink(req.userId!));
  })
);
