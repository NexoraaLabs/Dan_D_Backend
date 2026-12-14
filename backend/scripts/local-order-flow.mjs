// End-to-end check of buy -> ship -> received -> payout against a LOCAL server.
// Usage: node scripts/local-order-flow.mjs   (server on http://localhost:4000, EXPOSE_DEV_CODES=true)
// Refuses any other host so it can never write test rows to Railway.
import { execFileSync } from "node:child_process";

const BASE = process.env.API_URL ?? "http://localhost:4000";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: local server only.`);
  process.exit(1);
}

let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!ok) failures++;
};

async function api(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function newUser(tag) {
  const stamp = Date.now().toString(36);
  const email = `${tag}-${stamp}@local.test`;
  const r = await api("POST", "/api/auth/register", null, {
    email, password: "Passw0rd!local", username: `${tag}${stamp}`.slice(0, 30), fullName: `Local ${tag}`, acceptedTerms: true,
  });
  if (r.status !== 201) throw new Error(`register ${tag}: ${r.status} ${JSON.stringify(r.data)}`);
  const token = r.data.accessToken ?? r.data.tokens?.accessToken;
  const userId = r.data.user?.id;
  const code = r.data.devCode;
  if (code) await api("POST", "/api/auth/verify-email", token, { code });
  return { token, userId, email };
}

const health = await api("GET", "/health").catch(() => null);
if (!health || health.status !== 200) {
  console.error(`No local server at ${BASE}. Start it with: npm run dev`);
  process.exit(1);
}

const seller = await newUser("seller");
const buyer = await newUser("buyer");
check(Boolean(seller.token && buyer.token), "register buyer + seller");

const item = await api("POST", "/api/items", seller.token, { title: "Local Test Chip" });
check(item.status === 201 || item.status === 200, "seller adds a chip", `${item.status}`);
const listing = await api("POST", "/api/marketplace", seller.token, { itemId: item.data.id, listingType: "SALE", priceCents: 4500 });
check(listing.status === 201 || listing.status === 200, "seller lists it for $45", `${listing.status} ${listing.status >= 300 ? JSON.stringify(listing.data) : ""}`);

const noAddress = await api("POST", "/api/orders/checkout", buyer.token, { listingId: listing.data.id });
check(noAddress.status === 400, "checkout without an address is refused", `${noAddress.status}`);

const address = await api("POST", "/api/shipping-addresses", buyer.token, {
  fullName: "Local Buyer", line1: "1 Test St", city: "Sturgis", state: "SD", zip: "57785", country: "US",
});
check(address.status === 201 || address.status === 200, "buyer saves an address", `${address.status}`);

const order = await api("POST", "/api/orders/checkout", buyer.token, { listingId: listing.data.id, shippingAddressId: address.data.id });
check(order.status === 201, "buyer checks out", `${order.status} ${order.status >= 300 ? JSON.stringify(order.data) : ""}`);
const orderId = order.data.id;
const viaStripe = Boolean(order.data.payment?.clientSecret);
console.log(viaStripe ? "      (Stripe test mode: card step must be paid in the app)" : "      (no Stripe key: server test mode marks it paid)");
if (viaStripe) process.exit(failures ? 1 : 0);
check(order.data.status === "PAID", "order is PAID, money HELD", `${order.data.status}/${order.data.payoutStatus}`);

const again = await api("POST", "/api/orders/checkout", buyer.token, { listingId: listing.data.id, shippingAddressId: address.data.id });
check(again.status === 400, "the same chip can't be bought twice", `${again.status}`);

const buyerShips = await api("POST", `/api/orders/${orderId}/advance`, buyer.token, { status: "SHIPPED" });
check(buyerShips.status === 403, "buyer can't mark it shipped", `${buyerShips.status}`);
const earlyReceive = await api("POST", `/api/orders/${orderId}/advance`, buyer.token, { status: "DELIVERED" });
check(earlyReceive.status === 400, "buyer can't confirm before it ships", `${earlyReceive.status}`);

let wallet = await api("GET", "/api/payouts", seller.token);
check(wallet.status === 200 && wallet.data.pendingCents === 4500, "seller wallet: $45 pending", JSON.stringify(wallet.data));

const shipped = await api("POST", `/api/orders/${orderId}/advance`, seller.token, { status: "SHIPPED", trackingNumber: "1Z999LOCAL" });
check(shipped.status === 200 && shipped.data.status === "SHIPPED", "seller marks shipped with tracking", `${shipped.status}`);

const sellerReceive = await api("POST", `/api/orders/${orderId}/advance`, seller.token, { status: "DELIVERED" });
check(sellerReceive.status === 403, "seller can't confirm delivery", `${sellerReceive.status}`);

const received = await api("POST", `/api/orders/${orderId}/advance`, buyer.token, { status: "DELIVERED" });
check(received.status === 200 && received.data.payoutStatus === "READY", "buyer confirms, money READY", `${received.status} ${received.data?.payoutStatus}`);

wallet = await api("GET", "/api/payouts", seller.token);
check(wallet.data.readyCents === 4500 && wallet.data.pendingCents === 0, "seller wallet: $45 ready", JSON.stringify(wallet.data));

const notAdmin = await api("GET", "/api/admin/payouts", seller.token);
check(notAdmin.status === 403 || notAdmin.status === 401, "non-admin can't see payouts", `${notAdmin.status}`);

// Make the seller an admin in the LOCAL database to try the admin endpoints.
try {
  execFileSync("D:/tools/mariadb/bin/mariadb.exe", ["-u", "root", "dand_local", "-e", `UPDATE users SET isAdmin = 1 WHERE email = '${seller.email}'`]);
  const relog = await api("POST", "/api/auth/login", null, { email: seller.email, password: "Passw0rd!local" });
  const adminToken = relog.data.accessToken ?? relog.data.tokens?.accessToken;
  const list = await api("GET", "/api/admin/payouts", adminToken);
  check(list.status === 200 && list.data.items.some((o) => o.id === orderId), "admin sees the order under payouts", `${list.status}`);
  const release = await api("POST", `/api/admin/payouts/${orderId}/release`, adminToken);
  check(release.status === 503 || release.status === 400, "release without Stripe/Connect is refused cleanly", `${release.status} ${JSON.stringify(release.data)}`);
  const mark = await api("POST", `/api/admin/payouts/${orderId}/mark-released`, adminToken, { transferId: "tr_local_test" });
  check(mark.status === 200 && mark.data.payoutStatus === "RELEASED", "admin marks a manual transfer as released", `${mark.status}`);
  wallet = await api("GET", "/api/payouts", seller.token);
  check(wallet.data.paidOutCents === 4500, "seller wallet: $45 paid out", JSON.stringify(wallet.data));
} catch (e) {
  check(false, "admin steps", e.message);
}

// Seller cancel before shipping (no Stripe: no refund call, payout NONE).
const item2 = await api("POST", "/api/items", seller.token, { title: "Local Test Chip 2" });
const listing2 = await api("POST", "/api/marketplace", seller.token, { itemId: item2.data.id, listingType: "SALE", priceCents: 2000 });
const order2 = await api("POST", "/api/orders/checkout", buyer.token, { listingId: listing2.data.id, shippingAddressId: address.data.id });
const cancelled = await api("POST", `/api/orders/${order2.data.id}/advance`, seller.token, { status: "CANCELLED" });
check(cancelled.status === 200 && cancelled.data.status === "CANCELLED", "seller cancels before shipping", `${cancelled.status}`);

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
