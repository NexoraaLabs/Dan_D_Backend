// Card declined, then paid with another card, against a LOCAL API and the Stripe SANDBOX.
// The API and this script need the same sandbox keys and webhook secret:
//   PORT=4006 npx tsx --env-file=<sandbox env> src/index.ts
//   API_URL=http://localhost:4006 node --env-file=<sandbox env> scripts/local-declined-card.mjs
// Payments are real sandbox payments. Webhooks are signed here and posted to the local API.
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const BASE = process.env.API_URL ?? "http://localhost:4006";
const KEY = process.env.STRIPE_SECRET_KEY ?? "";
const SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: local server only.`);
  process.exit(1);
}
if (!KEY.startsWith("sk_test_") || !SECRET) {
  console.error("Needs STRIPE_SECRET_KEY (sk_test_ only) and STRIPE_WEBHOOK_SECRET.");
  process.exit(1);
}

let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && extra !== "" ? `  (${JSON.stringify(extra)})` : ""}`);
  if (!ok) failures++;
};

async function api(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function stripe(method, path, params) {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}` },
    body: params ? new URLSearchParams(params) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, data: await res.json() };
}

const sql = (query) =>
  execFileSync("D:/tools/mariadb/bin/mariadb.exe", ["-u", "root", "dand_local", "-N", "-B", "-e", query], { encoding: "utf8" }).trim();
// Read straight from the database: GET /api/orders asks Stripe itself and would hide a missed webhook.
const orderRow = (id) => sql(`SELECT CONCAT(status, '/', payoutStatus) FROM orders WHERE id = ${Number(id)}`);
const listingRow = (id) => sql(`SELECT status FROM marketplace_listings WHERE id = ${Number(id)}`);

async function webhook(type, intentId) {
  const { data: object } = await stripe("GET", `/payment_intents/${intentId}`);
  const body = JSON.stringify({ id: `evt_local_${crypto.randomUUID()}`, type, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
  const res = await fetch(`${BASE}/api/webhooks/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${t},v1=${v1}` },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  return res.status;
}

const stamp = Date.now().toString(36) + crypto.randomBytes(2).toString("hex");
async function newUser(tag) {
  const data = await api("POST", "/api/auth/register", null, {
    email: `${tag}-${stamp}@local.test`, password: "Passw0rd!local", username: `${tag}${stamp}`, fullName: `Local ${tag}`, acceptedTerms: true,
  });
  const token = data.accessToken ?? data.tokens?.accessToken;
  if (data.devCode) await api("POST", "/api/auth/verify-email", token, { code: data.devCode });
  return { token };
}

const seller = await newUser("dseller");
const buyer = await newUser("dbuyer");
const address = await api("POST", "/api/shipping-addresses", buyer.token, {
  fullName: "Local Buyer", line1: "1 Test St", city: "Sturgis", state: "SD", zip: "57785", country: "US",
});

async function checkout(title) {
  const item = await api("POST", "/api/items", seller.token, { title });
  const listing = await api("POST", "/api/marketplace", seller.token, { itemId: item.id, listingType: "SALE", priceCents: 1500 });
  const order = await api("POST", "/api/orders/checkout", buyer.token, { listingId: listing.id, shippingAddressId: address.id });
  if (!order.payment?.clientSecret) throw new Error("The API has no Stripe key: start it with the sandbox env file.");
  return { id: order.id, listingId: listing.id, intent: order.paymentIntentId };
}
const pay = (intent, card) => stripe("POST", `/payment_intents/${intent}/confirm`, { payment_method: card });

// Checkouts one at a time (the local database deadlocks otherwise), then the payments together.
const a = await checkout("Declined Card Chip");
const b = await checkout("Late Payment Chip");
const c = await checkout("Cancelled Payment Chip");
const d = await checkout("Abandoned Chip");

// Declined, then a good card on the same payment.
async function secondCard() {
  const declined = await pay(a.intent, "pm_card_visa_chargeDeclined");
  check(declined.data.error?.code === "card_declined", "Stripe declines the first card", declined.data.error?.code);
  check((await webhook("payment_intent.payment_failed", a.intent)) === 200, "payment_failed webhook accepted");
  check(orderRow(a.id) === "PENDING/NONE", "order is still waiting for payment", orderRow(a.id));
  check(listingRow(a.listingId) === "SOLD", "chip is still reserved for the buyer", listingRow(a.listingId));
  const second = await pay(a.intent, "pm_card_visa");
  check(second.data.status === "succeeded", "Stripe takes the second card", second.data.error?.code ?? second.data.status);
  check((await webhook("payment_intent.succeeded", a.intent)) === 200, "succeeded webhook accepted");
  check(orderRow(a.id) === "PAID/HELD", "order is PAID, money HELD", orderRow(a.id));
  await webhook("payment_intent.payment_failed", a.intent);
  check(orderRow(a.id) === "PAID/HELD", "a late payment_failed doesn't undo it", orderRow(a.id));
}

// Payment lands on an order that is already cancelled.
async function latePayment() {
  sql(`UPDATE orders SET status = 'CANCELLED' WHERE id = ${Number(b.id)}; UPDATE marketplace_listings SET status = 'ACTIVE' WHERE id = ${Number(b.listingId)}`);
  await pay(b.intent, "pm_card_visa");
  check((await webhook("payment_intent.succeeded", b.intent)) === 200, "succeeded webhook accepted");
  check(orderRow(b.id) === "CANCELLED/REFUNDED", "order stays cancelled, marked refunded", orderRow(b.id));
  check(listingRow(b.listingId) === "ACTIVE", "chip stays on sale", listingRow(b.listingId));
  await webhook("payment_intent.succeeded", b.intent);
  const refunds = (await stripe("GET", `/refunds?payment_intent=${b.intent}`)).data.data;
  check(refunds.length === 1 && refunds[0].amount === 1500, "exactly one full refund, also after a repeat webhook", refunds.map((r) => r.amount));
  const notes = sql(`SELECT COUNT(*) FROM notifications WHERE userId = (SELECT buyerId FROM orders WHERE id = ${Number(b.id)}) AND title = 'Payment refunded'`);
  check(notes === "1", "buyer is told once", notes);
}

// Cancelled payments still free the chip.
async function cancelled() {
  await stripe("POST", `/payment_intents/${c.intent}/cancel`);
  await webhook("payment_intent.canceled", c.intent);
  check(orderRow(c.id) === "CANCELLED/NONE" && listingRow(c.listingId) === "ACTIVE", "canceled webhook: order cancelled, chip on sale", orderRow(c.id));
}

async function abandoned() {
  await pay(d.intent, "pm_card_visa_chargeDeclined");
  await webhook("payment_intent.payment_failed", d.intent);
  await api("POST", `/api/orders/${d.id}/abandon`, buyer.token);
  check(orderRow(d.id) === "CANCELLED/NONE" && listingRow(d.listingId) === "ACTIVE", "buyer gives up after a decline: chip on sale", orderRow(d.id));
  check((await pay(d.intent, "pm_card_visa")).status === 400, "an abandoned payment can't be charged");
}

await Promise.all([secondCard(), latePayment(), cancelled(), abandoned()]);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
