# DAN D Collection — API Reference

Plain endpoint + request/response reference for frontend integration. No repo
access or backend source needed — everything a client needs to call the API
is below.

Base URL: `http://localhost:4000` while running locally (ask for the shared
URL once it's deployed). All paths below are relative to that, e.g.
`POST /api/auth/login` = `POST http://localhost:4000/api/auth/login`.

## Auth

Every endpoint marked **Auth: yes** requires a header:

```
Authorization: Bearer <accessToken>
```

Get `accessToken` from `POST /api/auth/register` or `POST /api/auth/login`.
It expires in 15 minutes — use `POST /api/auth/refresh` with the
`refreshToken` (valid 30 days) to get a new pair without asking the user to
log in again.

Money fields are always integer **cents** (e.g. `499` = $4.99), not decimals.

---

## Auth

### `POST /api/auth/register` — Auth: no
Create Account → Verify Your Email → Enter The Code → Congratulations

Request body:
```json
{
  "email": "rider@example.com",
  "password": "at-least-8-chars",
  "username": "hd_collector",
  "fullName": "Jamie Rivera"
}
```
Response `201`:
```json
{ "accessToken": "eyJ...", "refreshToken": "eyJ..." }
```
`409` if email or username is already taken.

### `POST /api/auth/login` — Auth: no
Request body:
```json
{ "email": "rider@example.com", "password": "at-least-8-chars" }
```
Response `200`: same shape as register. `401` on bad credentials.

### `POST /api/auth/refresh` — Auth: no
Request body:
```json
{ "refreshToken": "eyJ..." }
```
Response `200`: new `{ accessToken, refreshToken }` pair.

### `POST /api/auth/logout` — Auth: yes
Request body:
```json
{ "refreshToken": "eyJ..." }
```
Response `204`, empty body.

---

## Users

### `GET /api/users/me` — Auth: yes
Screen: My Profile. No body. Response `200`:
```json
{
  "id": 12, "email": "rider@example.com", "username": "hd_collector",
  "fullName": "Jamie Rivera", "avatarUrl": null, "bio": null, "phone": null,
  "lat": null, "lng": null, "address": null,
  "planId": 1, "plan": { "id": 1, "code": "FREE", "name": "Free Trial", "priceCents": 0, "billingPeriod": "trial_15d", "itemLimit": 100 },
  "trialEndsAt": "2026-09-22T00:00:00.000Z", "createdAt": "2026-09-07T00:00:00.000Z"
}
```

### `GET /api/users/{id}` — Auth: no
Screens: Seller Profile - Tom, User Profile - Tom. Response `200`:
```json
{ "id": 7, "username": "tom_hd", "fullName": "Tom K.", "avatarUrl": null, "bio": null, "createdAt": "..." }
```

### `PATCH /api/users/me` — Auth: yes
Screen: Edit Profile. Request body (all fields optional):
```json
{ "fullName": "Jamie R.", "avatarUrl": "https://...", "bio": "Harley pin collector since 2010", "phone": "+1-555-0100", "lat": 39.96, "lng": -83.0, "address": "Columbus, OH" }
```
Response `200`: updated `User` object (same shape as `GET /api/users/me`).

### `POST /api/users/me/change-password` — Auth: yes
Screens: Change Password → Thank You - Password. Request body:
```json
{ "currentPassword": "old-pass", "newPassword": "new-pass-min-8" }
```
Response `204`. `401` if `currentPassword` is wrong.

---

## Plans

### `GET /api/plans` — Auth: no
Screen: Choose Your Plan. No body. Response `200`:
```json
[
  { "id": 1, "code": "FREE", "name": "Free Trial", "priceCents": 0, "billingPeriod": "trial_15d", "itemLimit": 100 },
  { "id": 2, "code": "SILVER", "name": "Silver Package", "priceCents": 499, "billingPeriod": "year", "itemLimit": 200 },
  { "id": 3, "code": "GOLD", "name": "Gold Package", "priceCents": 999, "billingPeriod": "year", "itemLimit": 450 },
  { "id": 4, "code": "PLATINUM", "name": "Platinum Package", "priceCents": 1999, "billingPeriod": "year", "itemLimit": null }
]
```

---

## Categories

### `GET /api/categories` — Auth: no
Screen: What Do You Collect. Top-level categories with nested `children`. Response `200`:
```json
[
  { "id": 1, "name": "Motorcycles & Memorabilia", "slug": "motorcycles", "icon": null, "parentId": null,
    "children": [ { "id": 2, "name": "Harley-Davidson Pins", "slug": "hd-pins", "icon": null, "parentId": 1, "children": [] } ] }
]
```

### `PUT /api/categories/me/interests` — Auth: yes
Screens: What Do You Collect, What Do You Collect - Edit. Request body:
```json
{ "categoryIds": [2, 3, 5] }
```
Response `204`. Replaces the user's full interest set (not additive).

---

## Collections

### `GET /api/collections` — Auth: yes
Screens: Collections - Events. My collections, each with an `_count.items`. Response `200`:
```json
[ { "id": 4, "ownerId": 12, "name": "Sturgis 2023", "description": null, "coverImageUrl": null, "eventDate": "2023-08-01T00:00:00.000Z", "createdAt": "...", "_count": { "items": 6 } } ]
```

### `POST /api/collections` — Auth: yes
Request body:
```json
{ "name": "Sturgis 2023", "description": "Rally run pins & patches", "coverImageUrl": "https://...", "eventDate": "2023-08-01T00:00:00.000Z" }
```
(`description`, `coverImageUrl`, `eventDate` optional.) Response `201`: the created `Collection`.

### `GET /api/collections/{id}` — Auth: no
Screen: Collections - Event Detail. Response `200`: `Collection` including `items` (each with `images`).

### `PATCH /api/collections/{id}` — Auth: yes
Request body: any subset of the create fields. Response `200`: updated `Collection`. `403` if you don't own it.

### `DELETE /api/collections/{id}` — Auth: yes
No body. Response `204`. `403` if you don't own it.

---

## Items (Collection Engine)

### `GET /api/items` — Auth: no
Screens: Home, My Profile - Listings, My Profile - Wishlist (`status=WANT`). Query params (all optional): `ownerId`, `status` (`HAVE`|`WANT`|`FOR_TRADE`|`SHOWCASE`), `categoryId`, `search`, `page` (default 1), `pageSize` (default 20).
Response `200`:
```json
{ "items": [ { "id": 101, "ownerId": 12, "collectionId": 4, "categoryId": 2, "title": "1994 Buckeye Chapter Pin", "description": null, "status": "SHOWCASE", "condition": "Mint", "brand": "Harley-Davidson", "year": 1994, "estimatedValueCents": 4500, "images": [ { "id": 1, "url": "https://...", "position": 0 } ], "createdAt": "..." } ], "total": 37, "page": 1, "pageSize": 20 }
```

### `POST /api/items/scan` — Auth: yes
Screens: Add Item - Camera Scan → Item Details Form. Body: `{ "imageUrl": "<url from POST /api/uploads>" }` (JPEG, PNG or WebP). Claude reads the chip and returns suggestions only — nothing is saved; the app shows them for the user to correct, then calls `POST /api/items`.
Response `200`: `{ imageUrl, suggestion: { isChip, title, dealership, city, state, year, denomination, colors[], condition, description, confidence: "high"|"medium"|"low", unreadable } }` (unknown fields are `null`).
Errors: `403 UPGRADE_REQUIRED` (same as item create — no scan if the user can't save), `429` after 20 scans an hour per user, `422` when the photo can't be read, `503` when `ANTHROPIC_API_KEY` is missing or Claude is busy. Every failure means "fill the form by hand".

### `POST /api/items` — Auth: yes
Screens: Add Item - Camera Scan → Item Details Form → Add to Collection. **Enforces the current plan's upload limit** (returns `403` once the plan's `itemLimit` is hit). Request body:
```json
{
  "title": "1994 Buckeye Chapter Pin",
  "description": "Enamel pin, minor wear",
  "status": "HAVE",
  "categoryId": 2,
  "collectionId": 4,
  "condition": "Mint",
  "brand": "Harley-Davidson",
  "year": 1994,
  "estimatedValueCents": 4500,
  "imageUrls": ["https://cdn.example.com/pin1.jpg"]
}
```
Only `title` is required. `dealerId` is the dealership the chip comes from (pick it with `GET /api/dealers?search=`); `400` if it doesn't exist, and `PATCH /api/items/{id}` with `"dealerId": null` clears it. Items now include `dealer: { id, name, address } | null`, and `GET /api/items?dealerId=` filters by it. `imageUrls` are already-uploaded URLs — this endpoint does not accept file uploads (see "Known gaps" below). Response `201`: the created `Item`.

### `GET /api/items/{id}` — Auth: no
Screens: Item Detail - *. Response `200`: `Item` plus `category`, `owner` (`{id, username, avatarUrl}`), and `listing` if it's on the marketplace.

### `PATCH /api/items/{id}` — Auth: yes
Request body: any subset of the create fields except `imageUrls`. Response `200`: updated `Item`. `403` if you don't own it.

### `DELETE /api/items/{id}` — Auth: yes
No body. Response `204`. `403` if you don't own it. `409` with a message to show if the chip has an active marketplace listing ("End the listing first") or is part of a trade offer or order.

---

## Wishlist

### `GET /api/wishlist` — Auth: yes
Screen: Wishlist. Response `200`: array of `Wishlist` entries with `category` and `matchedItem` (if any) populated.

### `POST /api/wishlist` — Auth: yes
Screen: Wishlist - Item Added. Request body:
```json
{ "query": "Sturgis 2005 rally pin", "categoryId": 2 }
```
(`categoryId` optional.) Response `201`: created `Wishlist` entry.

### `DELETE /api/wishlist/{id}` — Auth: yes
No body. Response `204`.

### `GET /api/wishlist/{id}/matches` — Auth: yes
Naive keyword match against active marketplace items in the same category. Response `200`: array of `Item`.

---

## Marketplace

### `GET /api/marketplace` — Auth: no
Screens: Marketplace, Filters. Query params (all optional): `listingType` (`SALE`|`TRADE`|`AUCTION`), `categoryId`, `minPriceCents`, `maxPriceCents`, `search`, `page`, `pageSize`.
Response `200`:
```json
{ "listings": [ { "id": 55, "itemId": 101, "item": { "...": "Item" }, "sellerId": 12, "listingType": "SALE", "priceCents": 2500, "status": "ACTIVE", "auction": null, "createdAt": "..." } ], "total": 12 }
```

### `POST /api/marketplace` — Auth: yes
List an item for sale, trade, or auction. You must own the item. Request body for a **sale**:
```json
{ "itemId": 101, "listingType": "SALE", "priceCents": 2500 }
```
Request body for an **auction**:
```json
{
  "itemId": 101, "listingType": "AUCTION",
  "auction": { "startPriceCents": 1000, "bidIncrementCents": 500, "startsAt": "2026-09-08T00:00:00Z", "endsAt": "2026-09-15T00:00:00Z" }
}
```
Response `201`: created `MarketplaceListing` (with `auction` populated for auction listings).

### `GET /api/marketplace/{id}` — Auth: no
Response `200`: `MarketplaceListing` with `item`, `seller`, and `auction` (including its 5 highest bids) populated.

### `POST /api/marketplace/{id}/cancel` — Auth: yes
No body. Response `200`: listing with `status: "CANCELLED"`. `403` if you're not the seller.

---

## Auctions

### `GET /api/auctions/{id}` — Auth: no
Screen: Auction Detail. Response `200`: `Auction` with `listing.item` and up to 20 recent `bids` (each with `bidder.{id,username}`).

### `POST /api/auctions/{id}/bids` — Auth: yes
Screens: Place Your Bid, Bid Placed. Request body:
```json
{ "amountCents": 1500 }
```
Must be `>= currentPriceCents + bidIncrementCents`. `400` if too low or the auction isn't `LIVE`; sellers get `403` bidding on their own auction. Plan limits: the Free Trial allows `bidLimit` (20) bids in total and none after `trialEndsAt`; paid plans are unlimited. Over the limit returns `403` with `details: { code: "UPGRADE_REQUIRED", reason: "bid_limit" | "trial_ended", limit?, used? }` — show the plan picker. `POST /api/items` returns the same shape with `reason: "item_limit" | "trial_ended"`. Response `201`: the created `Bid`. The previous high bidder gets a `bid_outbid` notification automatically.

### `POST /api/auctions/{id}/close` — Auth: yes
Screens: Auction Winner, Auction Lost. No body. Picks the highest bidder as winner, marks the listing `SOLD`, and notifies the winner. Response `200`: the closed `Auction`.

---

## Trades ("You Give / You Get")

### `GET /api/trades` — Auth: yes
Screen: Trade Matches. Response `200`: array of `TradeRequest` (sent or received), each with `offerItems` (tagged `GIVE`/`GET`) and `initiator`/`recipient`.

### `POST /api/trades` — Auth: yes
Screens: Propose Trade → Add to Trade → Review & Confirm → Trade Offer Sent. Request body:
```json
{
  "recipientId": 7,
  "message": "Would you trade your Asheville pin for my Buckeye + Bourbon Street?",
  "offerItems": [
    { "itemId": 101, "side": "GIVE" },
    { "itemId": 205, "side": "GIVE" },
    { "itemId": 340, "side": "GET" }
  ]
}
```
`side: "GIVE"` items must be owned by you (the caller); `side: "GET"` items must be owned by `recipientId`. Response `201`: created `TradeRequest`, status `PENDING`. Recipient gets a `trade_request` notification.

Plan limits: the Free Trial allows `tradeLimit` (3) trades, counting trades you proposed (unless cancelled) and trades you accepted, and none after `trialEndsAt`; paid plans are unlimited. Over the limit, proposing or accepting returns `403` with `details: { code: "UPGRADE_REQUIRED", reason: "trade_limit" | "trial_ended", limit?, used? }`. Rejecting is always allowed.

### `GET /api/trades/{id}` — Auth: yes
Response `200`: `TradeRequest` detail. `403` if you're neither party.

### `POST /api/trades/{id}/respond` — Auth: yes
Screens: Trade Confirmed, Trade Rejected. Only the **recipient** can call this. Request body:
```json
{ "accept": true }
```
Accepting **atomically swaps ownership** of every offered item and sets status `COMPLETED`; rejecting sets `REJECTED`. Response `200`: updated `TradeRequest`.

### `POST /api/trades/{id}/cancel` — Auth: yes
Only the **initiator** can cancel, and only while still `PENDING`. No body. Response `200`: updated `TradeRequest`.

---

## Orders (Buy Flow)

### `GET /api/orders` — Auth: yes
Screens: Orders - Purchase, Orders - Trade. Response `200`: array of `Order` (as buyer or seller), each with `items` and `listing`.

### `GET /api/orders/{id}` — Auth: yes
Response `200`: `Order` detail with `shippingAddress`. `403` if you're neither buyer nor seller.

### `POST /api/orders/checkout` — Auth: yes
Screens: Shipping → Payment - Checkout → Order Placed. Only for `SALE` listings (not `AUCTION` — those settle via `/auctions/{id}/close`). Request body:
```json
{ "listingId": 55, "shippingAddressId": 3, "paymentMethodId": 8 }
```
(`shippingAddressId`/`paymentMethodId` optional.) **Payment capture is currently stubbed** — the order is marked `PAID` immediately without an actual charge (see "Known gaps"). Response `201`: created `Order`.

### `POST /api/orders/{id}/advance` — Auth: yes (seller only)
Screen: Track Order. Valid transitions: `PAID`→`SHIPPED`|`CANCELLED`, `SHIPPED`→`DELIVERED`. Request body:
```json
{ "status": "SHIPPED", "trackingNumber": "1Z999AA10123456784" }
```
Response `200`: updated `Order`. `400` if the transition isn't valid from the order's current status.

### `POST /api/orders/requests` — Auth: yes
Screens: Order Request - Sent, Order Request - Received. Propose a different price on a `SALE` listing before checkout. Request body:
```json
{ "listingId": 55, "offerAmountCents": 2000 }
```
Response `201`: created `OrderRequest`, status `PENDING`. Seller gets an `order_request` notification.

### `GET /api/orders/requests/mine` — Auth: yes
Response `200`: array of `OrderRequest` (sent or received).

### `POST /api/orders/requests/{id}/respond` — Auth: yes (seller only)
Screens: Confirm Request → Request Sent, Order Rejected. Request body:
```json
{ "accept": true }
```
Response `200`: updated `OrderRequest`. Note: accepting an order request does **not** auto-create an `Order` — the buyer still calls `/orders/checkout` afterward at the agreed price.

---

## Checkout profile: shipping addresses & cards

### `GET /api/shipping-addresses` — Auth: yes
Response `200`: array of `ShippingAddress`.

### `POST /api/shipping-addresses` — Auth: yes
Request body:
```json
{ "fullName": "Jamie Rivera", "line1": "123 Main St", "line2": "Apt 4", "city": "Columbus", "state": "OH", "zip": "43215", "country": "US", "phone": "+1-555-0100", "isDefault": true }
```
(`line1`/`city`/`state`/`zip`/`country`/`fullName` required, rest optional.) Response `201`: created `ShippingAddress`.

### `DELETE /api/shipping-addresses/{id}` — Auth: yes
No body. Response `204`.

### `GET /api/payment-methods` — Auth: yes
Screen: Payment Methods. Response `200`: array of `PaymentMethod` (no raw card numbers ever stored or returned — only `brand`/`last4`/expiry/`isDefault`).

### `POST /api/payment-methods` — Auth: yes
Screens: Add Card → Card Added. **Tokenize the card client-side (e.g. Stripe SDK) first — never send a raw card number to this API.** Request body:
```json
{ "brand": "Visa", "last4": "4242", "expMonth": 12, "expYear": 2028, "providerToken": "pm_xxx_from_stripe_sdk", "isDefault": true }
```
Response `201`: created `PaymentMethod`.

### `DELETE /api/payment-methods/{id}` — Auth: yes
Screen: Manage Card. No body. Response `204`.

---

## Messages

### `GET /api/messages/conversations` — Auth: yes
Screens: Messages, Messages 2. Response `200`: array of `Conversation`, each with `participants` (`{userId, user}`) and the latest `messages[0]` as a preview.

### `POST /api/messages/conversations` — Auth: yes
Screens: Chat - Tom, Chat - ChipKing92 (starting a new thread). Reuses an existing 1:1 conversation with that user if one exists. Request body:
```json
{ "userId": 7, "body": "Hey, is the Asheville pin still available?" }
```
Response `201`:
```json
{ "conversationId": 9, "message": { "id": 41, "conversationId": 9, "senderId": 12, "body": "Hey, is the Asheville pin still available?", "attachmentUrl": null, "createdAt": "..." } }
```

### `GET /api/messages/conversations/{id}/messages` — Auth: yes
Response `200`: array of `Message`, oldest first. `403` if you're not a participant.

### `POST /api/messages/conversations/{id}/messages` — Auth: yes
Request body (need `body` and/or `attachmentUrl`):
```json
{ "body": "Yep, still have it!" }
```
Response `201`: created `Message`. Other participants get a `new_message` notification.

### `POST /api/messages/conversations/{id}/read` — Auth: yes
No body. Marks the conversation read for the caller. Response `204`.

### Realtime chat (WebSocket)

Everything above also works live over Socket.IO — same auth, same data,
instant delivery instead of polling. Connect once per app session:

```js
import { io } from "socket.io-client";
const socket = io("http://localhost:4000", { auth: { token: accessToken } });
```

Connection is rejected (`connect_error`) if `token` is missing, invalid, or
expired — refresh and reconnect the same way you'd retry a REST call.

**Client → server events:**

| Event | Payload | What it does |
|---|---|---|
| `conversation:join` | `{ conversationId }` | Start receiving `message:new` for this conversation. Call before opening a chat screen. Ack: `{ ok: true }` or `{ ok: false, error }` (e.g. not a participant). |
| `conversation:leave` | `{ conversationId }` | Stop receiving events for it (e.g. on screen close). |
| `message:send` | `{ conversationId, body?, attachmentUrl? }` | Same validation as the REST send endpoint. Ack returns `{ ok: true, message }` or `{ ok: false, error }`. |
| `typing:start` / `typing:stop` | `{ conversationId }` | Broadcasts a typing indicator to the other participant(s). |
| `conversation:read` | `{ conversationId }` | Same as the REST read endpoint; also notifies the room. |

**Server → client events:**

| Event | Payload | When |
|---|---|---|
| `message:new` | `Message` object | Any time a message is created in a conversation you've joined — whether it was sent via socket or via the REST endpoint. |
| `typing` | `{ conversationId, userId, isTyping }` | Another participant started/stopped typing. |
| `conversation:read` | `{ conversationId, userId }` | Another participant marked the conversation read. |
| `conversation:new` | `{ conversationId }` | Sent to you personally (no join needed) when someone starts a brand-new thread with you. |
| `notification:new` | `{ type, conversationId }` | Lightweight ping for badge/unread-count updates; same events as the `/api/notifications` list. |

Every socket auto-joins a personal room, so `conversation:new` and
`notification:new` arrive without calling `conversation:join` first — only
in-conversation events (`message:new`, `typing`, `conversation:read`) need
that join.

---

## Notifications

### `GET /api/notifications` — Auth: yes
Screen: Notifications. Response `200`: up to 100 most recent `Notification`, newest first. `type` values currently emitted: `trade_request`, `trade_accepted`, `trade_rejected`, `bid_outbid`, `auction_won`, `order_placed`, `order_status`, `order_request`, `order_request_accepted`, `order_request_rejected`, `new_message`.

### `POST /api/notifications/{id}/read` — Auth: yes
No body. Response `200`: updated `Notification`. `403` if it's not yours.

### `POST /api/notifications/read-all` — Auth: yes
No body. Response `204`.

---

## Dealers (Map)

### `GET /api/dealers/nearby` — Auth: no
Screens: Map, Map - Dealers List. Query params: `lat` (required), `lng` (required), `radiusKm` (optional, default 50).
Response `200`: array of `Dealer` sorted nearest-first, each with a computed `distanceKm`.

---

## Error shape

Every non-2xx response looks like:
```json
{ "error": "Human-readable message", "details": { } }
```
`details` is present for validation failures (`400`) and omitted otherwise. Common status codes: `400` bad input, `401` missing/invalid/expired token, `403` not allowed (wrong owner, wrong role in a flow), `404` not found, `409` conflict (duplicate email/username on register).

## Known gaps (things that look real but are stubbed)

- **Payment capture**: `/orders/checkout` marks the order `PAID` without calling a real payment processor.
- **Card tokenization**: `/payment-methods` expects a `providerToken` already produced by a client-side SDK (e.g. Stripe) — it does not accept raw card numbers.
- **Image upload**: `/items` takes `imageUrls` (already-hosted URLs), not file uploads.
- **Forgot-password OTP**: not implemented yet (no email/SMS provider chosen).
- **Real-time delivery**: chat now has full WebSocket support (see above). Bid updates and general notifications are still poll-via-REST — no live push for those yet.

---

## Added 2026-10-29 — integration endpoints

Everything below was added for wiring up the mobile app, web app and admin
dashboard. Changes to existing endpoints are listed first.

### Changes to existing endpoints

- `POST /api/auth/register` now also emails a 6-digit verification code. The
  response may include `devCode` (see "Email codes" below).
- `GET /api/users/me` now includes `preferences` and
  `stats: { items, listings, trades, collections, wishlist }`.
- `GET /api/users/{id}` now includes the same `stats` object (seller profile header).
- `POST/PATCH /api/items`: new optional `rarity`, one of `COMMON | RARE | ULTRA_RARE | LEGENDARY`.
  `GET /api/items` accepts `?rarity=`.
- `POST/PATCH /api/collections`: new optional `location` (string, e.g. `"Sturgis, SD"`).
- `GET /api/marketplace` takes these new query params:
  - `rarity`
  - `sort`: `newest` (default), `price_asc`, `price_desc` or `nearest`
  - `lat` + `lng` (the viewer's position). With these, every listing gets a `distanceKm` field.
  - `radiusKm`: needs `lat`/`lng`. `sort=nearest` also needs `lat`/`lng`.
  - Each listing's `item` now includes `category`.
- `GET /api/trades` and `GET /api/trades/{id}` now return only public fields
  for `initiator` / `recipient` (`id, username, fullName, avatarUrl`).

### Email codes (verification + password reset)

No email provider has been chosen yet. Codes are written to the server log
(Railway → Deployments → Logs, look for `[mailer]`). If the server sets
`EXPOSE_DEV_CODES=true`, responses that send a code also include
`"devCode": "123456"` so the apps can be tested end to end. Turn this off
before real users sign up. Codes are 6 digits, expire after 10 minutes, and
stop working after 5 wrong attempts.

### `POST /api/auth/verify-email/resend` — Auth: yes
Verify Your Email → "Resend". Response: `{ "sent": true, "devCode"?: "123456" }`

### `POST /api/auth/verify-email` — Auth: yes
Enter The Code. Body: `{ "code": "123456" }` → `204`. Sets `emailVerifiedAt` on the user.

### `POST /api/auth/forgot-password` — Auth: no
Forgot Password. Body: `{ "email": "rider@example.com" }` → `{ "sent": true }`.
Always returns `sent: true`, even for unknown emails, so it can't be used to
probe for accounts.

### `POST /api/auth/forgot-password/verify` — Auth: no
Enter OTP (Reset). Body: `{ "email", "code" }` → `{ "valid": true }`, or `400`
with `"Incorrect code"` / `"Code expired. Request a new one."`. The code is
not used up by this call.

### `POST /api/auth/reset-password` — Auth: no
Create New Password. Body: `{ "email", "code", "newPassword" }` → `204`.
Signs the user out on every device (all refresh tokens are revoked).

### `POST /api/uploads` — Auth: yes
Upload images before referencing them. Send `multipart/form-data` with 1–10
parts named `files` (JPEG/PNG/WebP/HEIC, max 20 MB each; `file`, `image`
and `images` also work as field names).
Every image is re-encoded before it's stored: resized to fit 1600 × 1600 (never
enlarged), rotated upright, all metadata (including GPS) removed. Opaque images
come back as `.jpg`, images with transparency as `.webp`, so the returned URL's
extension can differ from the file you sent. If an image can't be compressed
(unusual format, or the request runs long), the original is stored unchanged
rather than failing the upload.
Response `201`: `{ "urls": ["https://<host>/uploads/ab12....jpg"] }`.
Put the URLs in `imageUrls` (items, feedback), `avatarUrl` (profile),
`coverImageUrl` (collections) or `attachmentUrl` (messages).

### Subscriptions (app side)

Choose Your Plan → Payment → Subscribed. **The charge is stubbed**: it always
succeeds and records a `PAID` payment. For the store builds this must become
Apple/Google in-app purchase validation.

- `GET /api/subscriptions/me` — Auth: yes →
  `{ plan, trialEndsAt, planExpiresAt, itemCount, bidCount, tradeCount, subscription | null }`
  (`plan.itemLimit` / `plan.bidLimit` / `plan.tradeLimit` are `null` when unlimited.)
- `POST /api/subscriptions` — Auth: yes. Body: `{ "planId": 2, "paymentMethodId"?: 5 }` → `201` subscription with `plan` and `payments`.
  Ends any current subscription. The free trial plan can't be bought.
- `PATCH /api/subscriptions/me` — Auth: yes. Body: `{ "autoRenew": false }`
- `POST /api/subscriptions/me/cancel` — Auth: yes. Stops renewal. The plan
  stays active until `expiresAt`, then the user drops back to Free.

### `GET /api/trades/matches` — Auth: yes
Trade Matches. Built from the user's WANT items and wishlist entries. Up to 20 results, best first:
```json
[{ "user": { "id": 7, "username": "HDCollector", "fullName": null, "avatarUrl": null },
   "userTrades": 156, "match": 92,
   "get":  { "id": 41, "title": "Yankee Bristol Teal", "rarity": "RARE", "images": [...] },
   "give": { "id": 12, "title": "Bristol Wide", "images": [...] } }]
```
`give` is `null` when nothing of yours matches their wants. `match` is 0–100.

### `GET /api/users/me/activity` — Auth: yes
My Activity. Newest first, up to 50 entries. Each entry has `type` and `at`:
- `listed`: `item`, `listingType`, `listingId`
- `bid`: `item`, `amountCents`, `winning`, `auctionId`
- `trade_completed`: `tradeId`, `with` (user)
- `wishlist_added`: `wishlistId`, `query`

### `GET /api/users/me/preferences` · `PATCH /api/users/me/preferences` — Auth: yes
Settings → Push Notifications and Trade Preferences. The PATCH body is partial at every level:
```json
{ "push": { "auctionAlerts": true, "wishlistMatches": true, "nearbyTopTrades": false, "weeklyDigest": false },
  "trade": { "autoAcceptFairTrades": false, "willingToTradeFor": ["Harley chips", "Patches"] } }
```

### `POST /api/users/me/device-tokens` · `DELETE /api/users/me/device-tokens` — Auth: yes
Registers the device's FCM/APNs token after login, and removes it on logout.
Body: `{ "token": "...", "platform": "ios" | "android" | "web" }`. DELETE needs only `{ "token" }`.
Nothing sends pushes yet. This only stores the tokens.

### `POST /api/feedback` — Auth: yes
Help & Feedback. Body: `{ "message": "...", "imageUrls"?: [...] }` → `201`.

### `GET /api/promotions/active` — Auth: no
Home carousel: promotions running right now. Optional `?type=PROFILE|SELLER|LISTING`.

---

## Admin dashboard

Log in with `POST /api/auth/admin/login` (same body and response as `/login`,
but only accounts with `isAdmin` can sign in). Every `/api/admin/*` route
needs that token and returns `403` if the account isn't an admin.

For the admin's own profile and password, use `GET/PATCH /api/users/me` and
`POST /api/users/me/change-password`. Forgot password uses the same
`/api/auth/forgot-password` flow as above.

Lists are paginated with `?page=1&pageSize=20` and return `{ items, total, page, pageSize }`.

| Endpoint | Screen |
|---|---|
| `GET /api/admin/dashboard?days=30` | Dashboard: `stats {totalUsers,newUsers,activeSubscriptions,activePromotions}`, `userGrowth[] {date,newUsers,totalUsers}`, `weeklyActivity[] {date,subscriptions,promotions}`, `recentUsers[]`, `recentSubscriptionActivity[]` |
| `GET /api/admin/analytics?months=12` | Analytics: `revenue {totalCents,subscriptionsCents,promotionsCents,growthPercent}`, `series[] {month,subscriptionsCents,promotionsCents,totalCents,newUsers,totalUsers}` |
| `GET /api/admin/settings` · `PATCH /api/admin/settings` | Settings → General: `{ storeName, supportEmail, timezone }` |
| `GET /api/admin/notifications` | Top-bar panel, last 7 days: `type` is `user_signup`, `subscription_started`, `payment_failed` or `feedback` |
| `GET /api/admin/feedback` | Feedback sent from the apps |
| `GET /api/admin/users?filter=all\|active\|free\|suspended\|subscribed\|banned&search=&sort=newest\|oldest\|lastActive` | User Management |
| `GET /api/admin/users/{id}` | User Details |
| `POST /api/admin/users/{id}/suspend` · `/restore` · `/ban` | Body `{ "reason": "..." }`, recorded in the audit log |
| `GET /api/admin/subscriptions?status=&planId=&search=` · `GET /api/admin/subscriptions/{id}` | Subscribers, Subscription Details + billing history |
| `GET/POST /api/admin/plans` · `GET/PATCH/DELETE /api/admin/plans/{id}` | Plans tab, Create / Edit Plan |
| `GET/POST /api/admin/promotions` · `GET/PATCH/DELETE /api/admin/promotions/{id}` · `POST /api/admin/promotions/{id}/cancel` | Ads Promotion |

---

## Added 2026-11-04 — points, check-ins, wallet, leaderboard, official chips

Points are the only currency for now: **10 points = $1** (`centsPerPoint: 10`).
Card top-ups and withdrawals are not built yet. The balance is the sum of the
user's points ledger, so every change shows up in the transaction history.

### `GET /api/dealers/nearby` (changed)
Archived dealers are no longer returned. With a bearer token each dealer also
has `lastCheckInAt`, `nextCheckInAt` (null if never checked in) and
`checkInRadiusM` (50).

### `POST /api/dealers/{id}/check-in` — Auth: yes
Body: `{ "lat": 44.41, "lng": -103.51, "accuracyM"?: 12 }` (the phone's fix).
The phone must be within 50 m of the dealer; up to 25 m of reported GPS
inaccuracy is forgiven. 5 points for the first ever check-in at that dealer,
1 point after that, at most once per dealer per 24 hours (other dealers are
not affected).
Response `201`:
```json
{ "checkIn": { "id": 9, "createdAt": "...", "points": 5, "firstVisit": true },
  "dealer": { "id": 3, "name": "Black Hills HD" },
  "nextCheckInAt": "...",
  "wallet": { "points": 25, "balanceCents": 250, "centsPerPoint": 10 } }
```
Errors: `400 details.code = "TOO_FAR"` (+ `distanceM`), `409 details.code = "ALREADY_CHECKED_IN"` (+ `nextAt`), `404` unknown or archived dealer.

### `GET /api/dealers?search=&limit=` — Auth: no
Add Item → dealership picker. Active dealers whose name or address contains every word typed ("bristol", "kenai soldotna"); brand words like "Harley-Davidson" are ignored, so the scan's `dealership` text can be passed as is. Alphabetical, `limit` 1–50 (default 20); empty search returns the first 20.
`[{ "id": 214, "name": "...", "address": "...", "lat": 0, "lng": 0 }]`

### `GET /api/dealers/ranking` — Auth: no
Dealer Ships Ranking: the 20 **least visited** active dealers, fewest check-ins first.
`[{ "rank": 1, "id": 3, "name": "...", "address": "...", "lat": 0, "lng": 0, "checkInCount": 5 }]`

### `GET /api/wallet` — Auth: yes
`{ "points": 1450, "balanceCents": 14500, "centsPerPoint": 10 }`

### `GET /api/wallet/transactions?page=&pageSize=` — Auth: yes
Newest first. `{ items: [{ id, points, amountCents, reason, note, createdAt }], total, page, pageSize }`.
`reason`: `CHECK_IN_FIRST` | `CHECK_IN_REPEAT` | `CHIP_PURCHASE` | `ADJUSTMENT`. `points`
is negative for spending. `note` is the dealer or chip name, or the admin's reason.

### `GET /api/leaderboard` — Auth: yes
Top 20 collectors by number of chips owned (active, non-admin accounts with at least one chip), plus the caller:
`{ "top": [{ rank, id, username, fullName, avatarUrl, address, chipCount }], "me": { ...same } }`

### `GET /api/official-chips` — Auth: yes
Chip Marketplace: DanD's own chips. Each has `title, series, location, description, imageUrl, badge, priceCents, pricePoints, stock (null = unlimited), perUserLimit, owned (by caller), soldOut, limitReached`.

### `POST /api/official-chips/{id}/buy` — Auth: yes
No body. Spends `pricePoints`, adds a copy of the chip to the buyer's collection
(counts toward the plan's item limit) and returns `{ purchase, item, wallet }`.
Errors: `400 details.code = "INSUFFICIENT_POINTS"` (+ `balance`, `price`), `400` sold out / per-user limit, `403 UPGRADE_REQUIRED` from the item limit.

### Admin
| Endpoint | Purpose |
|---|---|
| `GET /api/admin/dealers?search=&active=&page=` · `POST` · `PATCH /{id}` · `DELETE /{id}` | Dealers. Body `{ name, address, lat, lng, phone?, website?, tags?, active? }`. A dealer with check-ins can't be deleted; set `active: false` to archive it. |
| `GET /api/admin/official-chips` · `POST` · `PATCH /{id}` | Chip Marketplace catalogue. Body `{ title, priceCents, series?, location?, description?, imageUrl?, badge?, stock?, perUserLimit?, active? }`. List adds `pricePoints` and `sold`. |
| `GET /api/admin/check-ins?dealerId=&userId=&page=` | Recent check-ins with user and dealer. |
| `GET /api/admin/points/{userId}` · `POST /api/admin/points/{userId}/adjust` | A user's balance and ledger; manual correction `{ points: -20, note: "..." }` (audited). |

---

## Added 2026-12-03 — report & block (App Store 1.2 / Google Play UGC)

Both stores reject apps with user content (profiles, items, listings, chat) unless users
can **report** content and **block** abusive users from inside the app, and agree to
the Terms of Use at sign-up. The app needs, at minimum:

- A **Report** action on user profiles, item and listing screens, and on each chat message (long-press).
- A **Block user** action on user profiles and in a chat's menu.
- **Settings → Blocked Users**, listing blocked users with an **Unblock** button.
- A Terms of Use checkbox on Create Account that must be ticked before signing up.

### Changes to existing endpoints

- `POST /api/auth/register` takes `acceptedTerms: true` once the user ticks the Terms checkbox; it's stored as `termsAcceptedAt`.
- `GET /api/users/{id}` returns `blockedByMe: boolean` (send the bearer token). Shows **Unblock** instead of **Block** when true. If that user has blocked the viewer, it returns `404`.
- Blocks work both ways. Between two users where either blocked the other:
  - `POST /api/messages/conversations`, sending a message (REST or `message:send` socket), `POST /api/trades`, accepting a trade, `POST /api/orders/requests`, accepting an offer, `POST /api/orders/checkout` and `POST /api/auctions/{id}/bids` return `403`. `details.code` is `USER_BLOCKED` (you blocked them; offer Unblock) or `USER_UNAVAILABLE` (they blocked you; the message is deliberately vague).
  - Conversations with that user drop out of `GET /api/messages/conversations`.
  - Their listings, items, auctions and collections are left out of `GET /api/marketplace`, `GET /api/items`, trade matches and wishlist matches, and their detail endpoints return `404` to the person they blocked. Send the bearer token on the public browse endpoints so this applies.
- Blocking cancels pending trade requests and rejects pending offers between the two users.

### `GET /api/blocks` — Auth: yes
Screen: Settings → Blocked Users. Response `200`: `[{ "user": { "id", "username", "fullName", "avatarUrl" }, "blockedAt" }]`, newest first.

### `POST /api/blocks/{userId}` — Auth: yes
Block a user. No body. Response `201`: `{ "blocked": true, "userId": 12 }`. Calling it twice is fine. `400` blocking yourself; `403` the account is an admin (moderators can't be blocked).

### `DELETE /api/blocks/{userId}` — Auth: yes
Unblock. Response `204`.

### `POST /api/reports` — Auth: yes
```json
{ "targetType": "MESSAGE", "targetId": 381, "reason": "HARASSMENT", "details": "Keeps sending threats" }
```
`targetType`: `USER` | `ITEM` | `LISTING` | `MESSAGE`. `reason`: `SPAM` | `HARASSMENT` | `INAPPROPRIATE` | `SCAM` | `COUNTERFEIT` | `OTHER`. `details` optional (max 2000).
Response `201`: the `Report`. If you already have an open report on the same thing, `200` with that report. `400` reporting your own content; `403` reporting a message from a conversation you're not in; `404` target not found. Every admin gets a `report_new` notification.
Tip: after "Report", offer "Also block this user?" and call `POST /api/blocks/{userId}`.

### Admin: reports queue
Apple expects reports to be acted on within 24 hours (remove the content, and eject the user where warranted).

| Endpoint | Purpose |
|---|---|
| `GET /api/admin/reports?status=OPEN&targetType=&reportedUserId=&page=` | The queue. `status=OPEN` lists oldest first. Response `{ items, total, open, page, pageSize }`; each item has `reporter`, `reportedUser`, `handledBy`. |
| `GET /api/admin/reports/{id}` | One report plus `target` (the reported user/item/listing/message), `otherReportsAgainstUser` and `moderationHistory`. |
| `PATCH /api/admin/reports/{id}` | Close it: `{ "status": "ACTIONED" \| "DISMISSED", "removeContent"?: true, "note"?: "..." }`. `removeContent` cancels a listing; takes an item off the market and clears its photos and text; replaces a message with "[This message was removed by a moderator]". It isn't used for `USER` reports: act on the person with `/api/admin/users/{id}/warn`, `/suspend` or `/ban`, then close the report as `ACTIONED`. Closing a report closes every other open report on the same thing. Audited. |

---

## Added 2026-12-03 — in-app subscriptions (App Store / Google Play)

Silver, Gold and Platinum are sold in the mobile apps as **auto-renewing yearly subscriptions**
through Apple and Google, as both stores require. The server never trusts the app: it asks
Apple/Google for the purchase before giving the plan, and keeps it in step with renewals,
cancellations and refunds through store notifications.

Store product IDs (identical in both stores) live on `Plan.storeProductId`:
`dand_silver_yearly`, `dand_gold_yearly`, `dand_platinum_yearly`. `GET /api/plans` returns them.

### `GET /api/subscriptions/iap/config` — Auth: no
`{ apple: boolean, google: boolean, plans: [{ id, code, name, storeProductId }] }`: whether the
server has the store credentials yet, and which product each plan is sold as.

### `POST /api/subscriptions/iap/verify` — Auth: yes
After a purchase or a restore, the app sends what the store gave it:
```json
{ "platform": "ios", "productId": "dand_gold_yearly", "transactionId": "2000000812345678" }
{ "platform": "android", "productId": "dand_gold_yearly", "purchaseToken": "opaque-token-from-play" }
```
Response `200`: `{ entitled, expiresAt, subscription }`. When `entitled` is true the user is on
the plan until `expiresAt` (`GET /api/subscriptions/me` shows it too). Only then should the app
call `completePurchase`. Errors: `404 IAP_NOT_FOUND`, `400 IAP_WRONG_APP`,
`409 IAP_OTHER_ACCOUNT` (that store subscription already unlocks a different DAN D account),
`503 IAP_NOT_CONFIGURED` (server credentials missing), `502 IAP_STORE_ERROR`.

### Store-managed subscriptions
`subscription.store` is `"apple"` or `"google"` for app purchases. `PATCH /api/subscriptions/me`
and `POST /api/subscriptions/me/cancel` answer `409 STORE_MANAGED` for those: users change or
cancel them in their phone's subscription settings.

### Webhooks (configured in the stores, not called by the apps)
- `POST /api/subscriptions/iap/apple-notifications`: App Store Server Notifications V2.
- `POST /api/subscriptions/iap/google-notifications?token=<GOOGLE_RTDN_TOKEN>`: Google Play
  Real-time developer notifications via a Pub/Sub push subscription.

Both only identify which subscription changed; the server then re-reads it from Apple/Google.
The scheduler also re-checks any store subscription that reaches its expiry date before ending it.

---

## Added 2026-12-03 — account deletion (App Store 5.1.1(v) / Google Play)

Follows dandcollection.com/delete-account: Settings → Delete Account → password + type DELETE →
Confirm Deletion. The user is signed out everywhere; signing in again within **14 days** keeps
the account; after that it is permanently removed.

### `POST /api/users/me/delete` — Auth: yes
```json
{ "password": "their-password", "confirm": "DELETE" }
```
Response `200`: `{ deletionRequestedAt, deleteAfter, graceDays: 14, storeSubscription: "apple" | "google" | null }`.
All sessions end (refresh tokens revoked, push tokens removed); the app should clear its tokens and
go to Login. If `storeSubscription` is set, tell the user to cancel it in the App Store / Google Play,
because the store keeps billing until they do. `401` wrong password; `400` if `confirm` isn't `DELETE`.

### Signing back in
`POST /api/auth/login` during the 14 days cancels the deletion and returns `accountRestored: true`
alongside the tokens; show "Welcome back, your account won't be deleted". Any other request with
an old token gets `401` `details.code = "ACCOUNT_DELETION_PENDING"`. After 14 days the login fails
like an unknown account.

### What removal does (scheduler, after 14 days)
Deletes the user's chips (and their photos, listings and offers), collections, wishlist, messages,
notifications, feedback, addresses, saved cards and blocks; cancels pending trades, offers,
promotions and subscriptions. Chips that are part of someone else's order or completed trade keep
only "Deleted item". The user row stays as an anonymous "deleted_<id>" so other people's orders,
trades and payments still add up; the email is freed, so they can sign up again later.
`GET /api/users/{id}` returns `404` for a deleted account.

### Admin
| Endpoint | Purpose |
|---|---|
| `POST /api/admin/users/{id}/delete` | Act on an emailed request (info@dandcollection.com): same 14-day deletion. Body `{ reason? }`, audited. |
| `POST /api/admin/users/{id}/cancel-deletion` | Undo a pending deletion. |

`GET /api/admin/users` leaves out deleted accounts; each user row includes `deletionRequestedAt`.

---

## Added 2026-12-04 — push notifications (Firebase Cloud Messaging)

Every in-app notification (outbid, auction won, trade request/accepted/rejected, offers, order
updates, new messages, warnings, reports for admins, …) is now also sent as a push to each
device and browser the user is signed in on, once `FIREBASE_SERVICE_ACCOUNT_JSON` is set.

- **Register a device:** `POST /api/users/me/device-tokens` `{ token, platform: "ios" | "android" | "web" }`
  with the FCM token after sign-in and whenever it refreshes. On logout:
  `DELETE /api/users/me/device-tokens` `{ token }`. Account deletion removes all of a user's tokens.
- **Payload:** `notification.title` / `body` as in the app's list; `data` holds strings:
  `type` (e.g. `new_message`, `bid_outbid`, `trade_request`), `notificationId`, and the ids from the
  notification's `data` (`conversationId`, `auctionId`, `tradeRequestId`, `orderId`, …) for opening
  the right screen. Android uses channel `dand_default`.
- **Settings:** "Auction alerts" off stops `bid_outbid` and `auction_won` pushes. Messages, trades,
  orders and account notices always push.
- **New messages** aren't pushed while the recipient has that chat open (joined over the socket).
- Tokens Firebase reports as unregistered are deleted automatically.

## Added 2026-12-04 — notifications, completed

- **Live ping:** every notification now also emits `notification:new` over the socket to the
  user's room (`{ type, notificationId, ...data }`), about 1.5 s after it's saved and only if the
  action committed. Chat keeps its own immediate `{ type: "new_message", conversationId }` ping.
- **New types:**
  - `wishlist_match` — `data: { itemId, wishlistId }`. Sent when a chip is listed on the marketplace,
    or created/changed to For Trade or Showcase, and its title contains a collector's wishlist text
    (category must match when the wishlist entry has one). Once per collector per chip; blocked users
    and the owner are skipped. Respects Settings → "When items near you match" (`wishlistMatches`).
  - `subscription_expired` — `data: { subscriptionId }`. Sent by the scheduler when a plan ends and
    the user drops back to Free.
- **`bid_outbid` / `auction_won`** now also carry `listingId` (the marketplace listing, for opening
  the auction screen).
- **`GET /api/admin/notifications`** also returns reports:
  `{ type: "report", at, user (reporter), reportedUser, reason, targetType, status, targetId (report id) }`.
  Open reports stay in the feed whatever their age; handled ones show for 7 days.
