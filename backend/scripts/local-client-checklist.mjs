// Checks every server-side point on the client's list (25 Dec sheet) against a LOCAL API, so a
// later change can't quietly bring one back. Run before each deploy, takes a few seconds:
//   node scripts/local-client-checklist.mjs            (API on http://localhost:4005)
//   node scripts/local-client-checklist.mjs --keep     (leaves the data and logins for clicking around)
// Refuses any other host, so it can never write test rows to a real server.
import { execFileSync } from "node:child_process";
import sharp from "sharp";

const BASE = process.env.API_URL ?? "http://localhost:4005";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: local server only.`);
  process.exit(1);
}
const KEEP = process.argv.includes("--keep");
const PASSWORD = "Passw0rd!local"; // local test accounts only

let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && extra !== "" ? `  (${typeof extra === "string" ? extra : JSON.stringify(extra)})` : ""}`);
  if (!ok) failures++;
};

async function api(method, path, token, body) {
  const form = body instanceof FormData;
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(form ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? (form ? body : JSON.stringify(body)) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, data };
}
const must = async (label, ...args) => {
  const r = await api(...args);
  if (r.status >= 300) throw new Error(`${label}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

const stamp = Date.now().toString(36);
async function newUser(tag) {
  const email = `${tag}-${stamp}@local.test`;
  const data = await must(`register ${tag}`, "POST", "/api/auth/register", null, {
    email, password: PASSWORD, username: `${tag}${stamp}`, fullName: `Local ${tag}`, acceptedTerms: true,
  });
  const token = data.accessToken ?? data.tokens?.accessToken;
  if (data.devCode) await must("verify", "POST", "/api/auth/verify-email", token, { code: data.devCode });
  return { token, id: data.user?.id, email };
}

/** A chip-like picture, so front and back are easy to tell apart in the apps. */
async function photo(token, label, color) {
  const svg = `<svg width="800" height="800"><rect width="800" height="800" fill="#333"/><circle cx="400" cy="400" r="370" fill="${color}" stroke="#fff" stroke-width="24"/><text x="400" y="440" font-size="110" font-family="Arial" font-weight="bold" text-anchor="middle" fill="#fff">${label}</text></svg>`;
  const form = new FormData();
  form.append("files", new Blob([await sharp(Buffer.from(svg)).png().toBuffer()], { type: "image/png" }), `${label}.png`);
  const up = await must("upload", "POST", "/api/uploads", token, form);
  return up.urls[0];
}

const seller = await newUser("seller");
const buyer = await newUser("buyer");
const admin = await newUser("admin");
execFileSync(process.execPath, ["--env-file=.env", "node_modules/tsx/dist/cli.mjs", "scripts/make-admin.ts", admin.email]);
const A = (method, path, body) => api(method, `/api/admin${path}`, admin.token, body);

const front = await photo(seller.token, "FRONT", "#b5121b");
const back = await photo(seller.token, "BACK", "#1769e0");
const [dealer] = await must("dealers", "GET", "/api/dealers?search=sturgis&limit=1");
const add = (extra) => must("add item", "POST", "/api/items", seller.token, { dealerId: dealer.id, condition: "Mint", imageUrls: [front, back], ...extra });
let extraDealer;

try {
  // --- Chips and photos
  const chip = await add({ itemType: "chip" });
  check(chip.title === dealer.name, "a chip is named after its dealership", chip.title);
  check(chip.images.length === 2 && chip.images[0].url === front && chip.images[1].url === back, "front and back photos are both stored, in order", chip.images);

  const folders = await must("collections", "GET", "/api/collections/mine", seller.token).catch(() => must("collections", "GET", "/api/collections", seller.token));
  const flat = (Array.isArray(folders) ? folders : folders.items).flatMap((f) => [f, ...(f.children ?? [])]);
  const kindOf = (id) => flat.find((f) => f.id === id)?.kind;
  for (const [type, kind] of [["chip", "dealer-chips"], ["dip-dot", "dip-dots"], ["plate", "dealer-plates"], ["plate-frame", "dealer-plate-frames"], ["key-ring", "dealer-key-rings"]]) {
    const it = await add({ itemType: type });
    check(kindOf(it.collectionId) === kind, `a ${type} goes into the ${kind} folder`, kindOf(it.collectionId) ?? `collection ${it.collectionId}`);
  }

  // --- Dealers: one Open switch
  const near = () => must("nearby", "GET", `/api/dealers/nearby?lat=${dealer.lat}&lng=${dealer.lng}&radiusKm=5`);
  const onMap = async () => (await near()).some((d) => d.id === dealer.id);
  check(await onMap(), "an open dealer is on the map");
  check((await A("PATCH", `/dealers/${dealer.id}`, { closed: true })).status === 200, "admin closes a dealer");
  try {
    check(!(await onMap()), "a closed dealer leaves the map");
    const ci = await api("POST", `/api/dealers/${dealer.id}/check-in`, buyer.token, { lat: dealer.lat, lng: dealer.lng, accuracyM: 5 });
    check(ci.status >= 400, "no check-in points at a closed dealer", ci.status);
    const late = await add({ itemType: "chip" });
    check(late.dealerId === dealer.id, "a chip from a closed dealer still counts");
    const picker = await must("picker", "GET", `/api/dealers?search=${encodeURIComponent(dealer.name)}&limit=50`);
    check(picker.some((d) => d.id === dealer.id), "a closed dealer stays in the chip picker");
  } finally {
    await A("PATCH", `/dealers/${dealer.id}`, { closed: false });
  }
  check(await onMap(), "reopening puts it back on the map");
  const again = await api("POST", `/api/dealers/${dealer.id}/check-in`, buyer.token, { lat: dealer.lat, lng: dealer.lng, accuracyM: 5 });
  check(again.status === 201, "check-in works at an open dealer", again);

  // --- Dealers: brands, states, search
  const made = await A("POST", "/dealers", { name: `Test Kawasaki ${stamp}`, address: "1 Main St, Indianapolis, Indiana 46201, USA", lat: 39.77, lng: -86.13, brand: "kawasaki" });
  extraDealer = made.data?.id;
  check(made.status === 201 && made.data.brandColor === "#8BD341", "a new dealer gets its brand's pin colour", made.data);
  await A("PATCH", `/dealers/${extraDealer}`, { boutique: true });
  await A("PATCH", `/dealers/${extraDealer}`, { closed: true });
  const toggled = (await A("PATCH", `/dealers/${extraDealer}`, { closed: false })).data;
  check(toggled.brand === "kawasaki" && toggled.boutique === true && toggled.active && !toggled.closedAt, "the Open switch leaves brand and Boutique alone", toggled);
  const byState = (await A("GET", `/dealers?state=IN&search=${stamp}`)).data;
  check(byState.items?.some((d) => d.id === extraDealer), "the state filter finds a dealer whose address spells out the state", byState);
  const found = await must("search", "GET", `/api/dealers?search=${stamp}&openOnly=true`);
  check(found.length === 1 && found[0].brandCode === "KAW", "dealer search finds it by name", found);
  check((await must("brands", "GET", "/api/dealers/brands")).length === 37, "all 37 brands are available");

  // --- Marketplace and admin deletes
  const list = async (item) => must("list", "POST", "/api/marketplace", seller.token, { itemId: item.id, listingType: "SALE", priceCents: 4500 });
  const listing = await list(chip);
  check((await A("GET", `/listings?search=${seller.email}`)).data.items?.some((l) => l.id === listing.id), "admin sees marketplace listings");
  check((await api("DELETE", `/api/admin/listings/${listing.id}`, buyer.token)).status === 403, "a normal user can't use admin deletes");
  check((await A("DELETE", `/listings/${listing.id}`)).status === 204, "admin deletes a marketplace listing");
  check((await api("GET", `/api/items/${chip.id}`, seller.token)).status === 200, "the chip stays with its owner");
  check((await A("DELETE", `/items/${chip.id}`)).status === 204, "admin deletes a dealer chip");
  const oc = await A("POST", "/official-chips", { title: `Test chip ${stamp}`, priceCents: 1000 });
  check(oc.status === 201 && (await A("DELETE", `/official-chips/${oc.data.id}`)).status === 204, "admin deletes an official chip", oc);
  const coll = await must("collection", "POST", "/api/collections", seller.token, { name: "Test folder" });
  await add({ collectionId: coll.id });
  const del = await A("DELETE", `/collections/${coll.id}`);
  check(del.status === 200 && del.data.deletedItems === 1 && !del.data.folderKept, "admin deletes a collection with its chips", del);
  check((await A("DELETE", "/payouts/99999999")).status === 404, "payout delete is wired up");
  check((await A("DELETE", "/promotions/99999999")).status === 404, "ads promotion delete is wired up");

  if (KEEP) {
    await add({ itemType: "chip" }).then(list);
    await A("POST", "/official-chips", { title: "Local official chip", priceCents: 1000 });
    console.log(`\nLogins (password is in this script): ${seller.email}, ${buyer.email}, admin ${admin.email}`);
  }
} catch (e) {
  check(false, "stopped early", e.message);
} finally {
  if (extraDealer && !KEEP) check((await A("DELETE", `/dealers/${extraDealer}`)).status < 500, "cleanup");
}
console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
process.exit(failures ? 1 : 0);
