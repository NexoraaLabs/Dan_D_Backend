import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { HttpError, badRequest, forbidden, notFound } from "../../utils/httpError";
import { cancelPaymentIntent, createPaymentIntent, ensureCustomer, getPaymentIntent, refundPayment, stripeEnabled, transferToSeller } from "../../utils/stripe";
import { recordAudit } from "../admin/admin.shared";
import { syncPayoutAccount } from "../payouts/payouts.service";
import { createNotification } from "../notifications/notifications.service";
import { assertNotBlocked } from "../blocks/blocks";

// Unpaid Stripe orders hold the listing this long before it goes back on sale.
export const PAYMENT_WINDOW_MS = 30 * 60 * 1000;

// Screens: Shipping -> Payment - Checkout -> Order Placed -> Track Order
//
// With STRIPE_SECRET_KEY set, checkout creates a PENDING order, reserves the
// listing and returns a PaymentIntent client secret for the app's payment
// sheet. The Stripe webhook then marks the order PAID. A declined card leaves it
// PENDING so the buyer can try another one. Without it, checkout is stubbed and the order is PAID at once.
export async function checkout(input: {
  buyerId: number;
  listingId: number;
  shippingAddressId?: number;
  paymentMethodId?: number;
}) {
  if (stripeEnabled()) return checkoutWithStripe(input);
  // The stub hands out chips for free, so it only runs outside production.
  if (process.env.NODE_ENV === "production") {
    throw new HttpError(503, "Card payments aren't available yet.", { code: "PAYMENTS_UNAVAILABLE" });
  }

  return prisma.$transaction(async (tx) => {
    const listing = await tx.marketplaceListing.findUnique({ where: { id: input.listingId }, include: { item: true } });
    if (!listing) throw notFound("Listing not found");
    if (listing.status !== "ACTIVE") throw badRequest("Listing is not available for purchase");
    if (listing.listingType === "AUCTION") throw badRequest("Auction items are settled via the auction winner flow, not direct checkout");
    if (listing.sellerId === input.buyerId) throw badRequest("Can't buy your own listing");
    if (!listing.priceCents) throw badRequest("Listing has no price");
    await assertNotBlocked(input.buyerId, listing.sellerId, tx);
    await assertBuyerAddress(tx, input.buyerId, input.shippingAddressId);

    const order = await tx.order.create({
      data: {
        listingId: listing.id,
        buyerId: input.buyerId,
        sellerId: listing.sellerId,
        totalCents: listing.priceCents,
        shippingAddressId: input.shippingAddressId,
        paymentMethodId: input.paymentMethodId,
        status: "PAID", // stubbed: treat checkout as immediately paid in dev
        payoutStatus: "HELD",
        items: { create: [{ itemId: listing.itemId, priceCents: listing.priceCents }] },
      },
      include: { items: true },
    });

    await tx.marketplaceListing.update({ where: { id: listing.id }, data: { status: "SOLD" } });

    await createNotification(tx, {
      userId: listing.sellerId,
      type: "order_placed",
      title: "Your item sold!",
      data: { orderId: order.id },
    });

    return order;
  });
}

/** A physical chip has to be posted somewhere: the address must be the buyer's own. */
async function assertBuyerAddress(tx: Prisma.TransactionClient, buyerId: number, shippingAddressId?: number) {
  if (!shippingAddressId) throw badRequest("Choose a shipping address");
  const address = await tx.shippingAddress.findUnique({ where: { id: shippingAddressId } });
  if (!address || address.userId !== buyerId) throw badRequest("Choose a shipping address");
}

async function checkoutWithStripe(input: Parameters<typeof checkout>[0]) {
  const order = await prisma.$transaction(async (tx) => {
    const listing = await tx.marketplaceListing.findUnique({ where: { id: input.listingId } });
    if (!listing) throw notFound("Listing not found");
    if (listing.listingType === "AUCTION") throw badRequest("Auction items are settled via the auction winner flow, not direct checkout");
    if (listing.sellerId === input.buyerId) throw badRequest("Can't buy your own listing");
    if (!listing.priceCents) throw badRequest("Listing has no price");
    await assertNotBlocked(input.buyerId, listing.sellerId, tx);

    await assertBuyerAddress(tx, input.buyerId, input.shippingAddressId);

    // Conditional update so two buyers can't reserve the same listing.
    const reserved = await tx.marketplaceListing.updateMany({
      where: { id: listing.id, status: "ACTIVE" },
      data: { status: "SOLD" },
    });
    if (reserved.count === 0) throw badRequest("Listing is not available for purchase");

    return tx.order.create({
      data: {
        listingId: listing.id,
        buyerId: input.buyerId,
        sellerId: listing.sellerId,
        totalCents: listing.priceCents,
        shippingAddressId: input.shippingAddressId,
        paymentMethodId: input.paymentMethodId,
        status: "PENDING",
        items: { create: [{ itemId: listing.itemId, priceCents: listing.priceCents }] },
      },
      include: { items: true },
    });
  });

  try {
    const customerId = await buyerCustomerId(input.buyerId);
    const intent = await createPaymentIntent({
      amountCents: order.totalCents,
      orderId: order.id,
      buyerId: input.buyerId,
      customerId,
      description: `DAN D order #${order.id}`,
    });
    const saved = await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: intent.id },
      include: { items: true },
    });
    return { ...saved, payment: { provider: "stripe", clientSecret: intent.client_secret, publishableKey: env.stripePublishableKey } };
  } catch (err) {
    await releaseOrder(order.id);
    throw err;
  }
}

/** The buyer's Stripe Customer, made on their first card checkout, so their payments show under them in Stripe. */
async function buyerCustomerId(buyerId: number) {
  const buyer = await prisma.user.findUnique({
    where: { id: buyerId },
    select: { email: true, username: true, fullName: true, stripeCustomerId: true },
  });
  if (!buyer) throw notFound("User not found");
  const customerId = await ensureCustomer({
    userId: buyerId,
    email: buyer.email,
    name: buyer.fullName?.trim() || buyer.username,
    existingId: buyer.stripeCustomerId,
  });
  if (customerId !== buyer.stripeCustomerId) {
    await prisma.user.update({ where: { id: buyerId }, data: { stripeCustomerId: customerId } });
  }
  return customerId;
}

/** Buyer closed the payment sheet: cancel the unpaid order now rather than in 30 minutes. */
export async function abandonCheckout(orderId: number, buyerId: number) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw notFound("Order not found");
  if (order.buyerId !== buyerId) throw forbidden();
  if (order.status !== "PENDING") return;
  // Cancel the intent first so a payment that is still going through can't land on a released listing.
  if (order.paymentIntentId) await cancelPaymentIntent(order.paymentIntentId);
  await releaseOrder(order.id);
}

/** Cancels an unpaid order and puts its listing back on sale. */
export async function releaseOrder(orderId: number) {
  await prisma.$transaction(async (tx) => {
    const cancelled = await tx.order.updateMany({ where: { id: orderId, status: "PENDING" }, data: { status: "CANCELLED" } });
    if (cancelled.count === 0) return;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    await tx.marketplaceListing.updateMany({ where: { id: order.listingId, status: "SOLD" }, data: { status: "ACTIVE" } });
  });
}

// Stripe webhook outcomes. Both are idempotent: Stripe retries deliveries.
export async function markOrderPaid(paymentIntentId: string, chargeId?: string | null) {
  const order = await prisma.order.findUnique({ where: { paymentIntentId } });
  if (!order) return;
  // Conditional update: the order may be cancelled between the read above and this write.
  const paid = await prisma.order.updateMany({
    where: { id: order.id, status: "PENDING" },
    data: { status: "PAID", payoutStatus: "HELD", chargeId: chargeId ?? undefined },
  });
  if (paid.count === 0) return refundCancelledOrder(order.id, paymentIntentId, chargeId);
  await createNotification(prisma, {
    userId: order.sellerId,
    type: "order_placed",
    title: "Your item sold!",
    data: { orderId: order.id },
  });
}

/**
 * The payment went through after the order was cancelled, so its chip may already be sold to
 * someone else: give the money back. If Stripe refuses, this throws and the webhook is retried.
 */
async function refundCancelledOrder(orderId: number, paymentIntentId: string, chargeId?: string | null) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  // payoutStatus is NONE only if the order was never paid; REFUNDED means this is a repeat delivery.
  if (!order || order.status !== "CANCELLED" || order.payoutStatus !== "NONE") return;
  await refundPayment({ paymentIntentId, orderId });
  const refunded = await prisma.order.updateMany({
    where: { id: orderId, status: "CANCELLED", payoutStatus: "NONE" },
    data: { payoutStatus: "REFUNDED", chargeId: chargeId ?? undefined },
  });
  if (refunded.count === 0) return;
  await createNotification(prisma, {
    userId: order.buyerId,
    type: "order_status",
    title: "Payment refunded",
    body: "Your payment arrived after the order was cancelled, so it has been refunded.",
    data: { orderId },
  });
}

/**
 * An unpaid order the buyer may have paid for already: ask Stripe instead of waiting for the
 * webhook (late, failed, or unreachable in local testing). Safe to call on every read.
 */
export async function syncOrderPayment(order: { status: string; paymentIntentId: string | null }) {
  if (order.status !== "PENDING" || !order.paymentIntentId || !stripeEnabled()) return false;
  try {
    const intent = await getPaymentIntent(order.paymentIntentId);
    if (intent.status !== "succeeded") return false;
    await markOrderPaid(intent.id, intent.latest_charge);
    return true;
  } catch (err) {
    console.error("[orders] payment sync failed", err);
    return false;
  }
}

export async function failOrderPayment(paymentIntentId: string) {
  const order = await prisma.order.findUnique({ where: { paymentIntentId } });
  if (order) await releaseOrder(order.id);
}

/** Scheduler: give up on orders the buyer never paid for. */
export async function expireUnpaidOrders(now = new Date()) {
  const stale = await prisma.order.findMany({
    where: { status: "PENDING", paymentIntentId: { not: null }, createdAt: { lte: new Date(now.getTime() - PAYMENT_WINDOW_MS) } },
    select: { id: true, status: true, paymentIntentId: true },
  });
  for (const order of stale) {
    try {
      // Paid but the webhook never came: keep the order.
      if (await syncOrderPayment(order)) continue;
      // Cancel first so a late payment can't land on a released listing.
      await cancelPaymentIntent(order.paymentIntentId!);
      await releaseOrder(order.id);
    } catch (err) {
      console.error(`[scheduler] failed to expire order ${order.id}`, err);
    }
  }
}

// Screen: Track Order (2/3/4).
// Seller: PAID -> SHIPPED (with tracking), or PAID -> CANCELLED (buyer refunded).
// Buyer:  SHIPPED -> DELIVERED ("I received it"), which lets an admin release the money.
export async function advanceOrderStatus(
  orderId: number,
  userId: number,
  nextStatus: "SHIPPED" | "DELIVERED" | "CANCELLED",
  trackingNumber?: string
) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw notFound("Order not found");

  if (nextStatus === "DELIVERED") {
    if (order.buyerId !== userId) throw forbidden("Only the buyer can confirm the chip arrived");
    if (order.status !== "SHIPPED") throw badRequest(`Can't move order from ${order.status} to DELIVERED`);
    await confirmDelivered(orderId);
    return prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  }

  if (order.sellerId !== userId) throw forbidden("Only the seller can update order status");
  if (order.status !== "PAID") throw badRequest(`Can't move order from ${order.status} to ${nextStatus}`);

  if (nextStatus === "CANCELLED") return cancelPaidOrder(order);

  const shipped = await prisma.order.updateMany({
    where: { id: orderId, status: "PAID" },
    data: { status: "SHIPPED", shippedAt: new Date(), trackingNumber: trackingNumber ?? order.trackingNumber },
  });
  if (shipped.count === 0) throw badRequest("Order was updated by someone else. Refresh and try again.");
  await createNotification(prisma, {
    userId: order.buyerId,
    type: "order_status",
    title: "Your chip is on its way",
    body: trackingNumber ? `Tracking number: ${trackingNumber}` : undefined,
    data: { orderId },
  });
  return prisma.order.findUniqueOrThrow({ where: { id: orderId } });
}

async function cancelPaidOrder(order: { id: number; buyerId: number; paymentIntentId: string | null }) {
  // Refund before touching the order: if Stripe fails, nothing changes and the seller can retry.
  if (order.paymentIntentId) await refundPayment({ paymentIntentId: order.paymentIntentId, orderId: order.id });
  await prisma.order.updateMany({
    where: { id: order.id, status: "PAID" },
    data: { status: "CANCELLED", payoutStatus: order.paymentIntentId ? "REFUNDED" : "NONE" },
  });
  await createNotification(prisma, {
    userId: order.buyerId,
    type: "order_status",
    title: "Order cancelled",
    body: order.paymentIntentId ? "The seller cancelled. Your payment has been refunded." : "The seller cancelled the order.",
    data: { orderId: order.id },
  });
  return prisma.order.findUniqueOrThrow({ where: { id: order.id } });
}

/** Buyer has the chip (or the confirm window ran out): the seller's money may now be released. */
export async function confirmDelivered(orderId: number, auto = false) {
  const done = await prisma.order.updateMany({
    where: { id: orderId, status: "SHIPPED" },
    data: { status: "DELIVERED", deliveredAt: new Date() },
  });
  if (done.count === 0) return;
  await prisma.order.updateMany({ where: { id: orderId, payoutStatus: "HELD" }, data: { payoutStatus: "READY" } });

  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  await createNotification(prisma, {
    userId: order.sellerId,
    type: "order_status",
    title: auto ? "Order completed" : "The buyer received your chip",
    body: "Your payment will be released to your payout account shortly.",
    data: { orderId },
  });
}

/** Scheduler: buyers who never tap "Received" don't hold the seller's money forever. */
export async function autoConfirmShippedOrders(now = new Date()) {
  const cutoff = new Date(now.getTime() - env.autoConfirmDays * 24 * 60 * 60 * 1000);
  const due = await prisma.order.findMany({
    where: { status: "SHIPPED", shippedAt: { lte: cutoff } },
    select: { id: true },
  });
  for (const order of due) await confirmDelivered(order.id, true);
}

// --- Seller payouts (admin releases the money) ------------------------------

/** Admin: send a confirmed order's money to the seller's Stripe account. */
export async function releasePayout(orderId: number, adminId: number) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { seller: { select: { id: true, stripeAccountId: true, stripePayoutsEnabled: true } } },
  });
  if (!order) throw notFound("Order not found");
  if (order.payoutStatus !== "READY") throw badRequest(`This order's payout is ${order.payoutStatus}, not ready to release`);
  if (!stripeEnabled()) throw new HttpError(503, "Stripe isn't configured");

  const accountId = order.seller.stripeAccountId;
  if (!accountId) throw badRequest("The seller hasn't set up payouts yet. They can do it from Wallet -> Get paid.");
  if (!order.seller.stripePayoutsEnabled) {
    const fresh = await syncPayoutAccount(order.sellerId);
    if (!fresh.payoutsEnabled) throw badRequest("The seller's payout setup isn't finished in Stripe yet.");
  }

  const transfer = await transferToSeller({ orderId, amountCents: order.totalCents, accountId, chargeId: order.chargeId });
  await prisma.$transaction(async (tx) => {
    await tx.order.updateMany({
      where: { id: orderId, payoutStatus: "READY" },
      data: { payoutStatus: "RELEASED", transferId: transfer.id, releasedAt: new Date(), releasedById: adminId },
    });
    await recordAudit(tx, { actorId: adminId, action: "payout.release", targetType: "order", targetId: orderId, data: { transferId: transfer.id } });
  });
  await notifyPaid(order.sellerId, orderId, order.totalCents);
  return prisma.order.findUniqueOrThrow({ where: { id: orderId } });
}

/** Admin: the transfer was made by hand in the Stripe dashboard; record it here. */
export async function markPayoutReleased(orderId: number, adminId: number, transferId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw notFound("Order not found");
  if (order.payoutStatus !== "READY" && order.payoutStatus !== "HELD") {
    throw badRequest(`This order's payout is ${order.payoutStatus}`);
  }
  await prisma.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { payoutStatus: "RELEASED", transferId, releasedAt: new Date(), releasedById: adminId },
    });
    await recordAudit(tx, { actorId: adminId, action: "payout.mark_released", targetType: "order", targetId: orderId, data: { transferId } });
  });
  await notifyPaid(order.sellerId, orderId, order.totalCents);
  return prisma.order.findUniqueOrThrow({ where: { id: orderId } });
}

function notifyPaid(sellerId: number, orderId: number, cents: number) {
  return createNotification(prisma, {
    userId: sellerId,
    type: "payout_released",
    title: "You've been paid",
    body: `$${(cents / 100).toFixed(2)} was sent to your payout account. Your bank usually shows it in 2-7 days.`,
    data: { orderId },
  });
}

/** Wallet: a seller's sales money, separate from points. */
export async function sellerBalance(userId: number) {
  const groups = await prisma.order.groupBy({
    by: ["payoutStatus"],
    where: { sellerId: userId, payoutStatus: { in: ["HELD", "READY", "RELEASED"] } },
    _sum: { totalCents: true },
  });
  const sum = (s: string) => groups.find((g) => g.payoutStatus === s)?._sum.totalCents ?? 0;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { stripeAccountId: true, stripePayoutsEnabled: true } });
  return {
    currency: "usd",
    // Paid by the buyer, chip not received yet.
    pendingCents: sum("HELD"),
    // Received; waiting for DanD to release it.
    readyCents: sum("READY"),
    paidOutCents: sum("RELEASED"),
    payoutAccount: { connected: Boolean(user?.stripeAccountId), payoutsEnabled: Boolean(user?.stripePayoutsEnabled) },
  };
}
