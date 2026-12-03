# Store subscriptions setup: App Store Connect, Google Play Console, Railway

Silver, Gold and Platinum are sold in the mobile apps as auto-renewing **yearly** subscriptions.
The code is in place (backend `POST /api/subscriptions/iap/verify`, mobile `StoreController`).
This guide covers the work in the store consoles that only the account owner can do.

## The products (use these exact IDs in both stores)

| Plan | Product ID | Price | Length |
|---|---|---|---|
| Silver | `dand_silver_yearly` | $4.99 | 1 year, auto-renewing |
| Gold | `dand_gold_yearly` | $9.99 | 1 year, auto-renewing |
| Platinum | `dand_platinum_yearly` | $19.99 | 1 year, auto-renewing |

The 30-day Free Trial stays as it is: it starts at sign-up and isn't a store product.
App bundle / package ID: `com.dandcollection.app`.

---

## A. App Store Connect (iPhone)

1. **Agreements.** Business → *Agreements, Tax, and Banking*: the **Paid Apps** agreement must be
   *Active*, with bank and tax details filled in. Nothing can be sold until it is.
2. **Subscription group.** Apps → DAN D Collection → *Monetization → Subscriptions* → create a
   group named `DAN D Membership`. All three plans go in this **one** group, so Apple handles
   upgrades and downgrades and the user never pays twice.
3. **The three subscriptions.** In the group, create each row from the table: Reference Name
   (e.g. "Gold yearly"), **Product ID** exactly as above, Duration **1 Year**, the price, then a
   localization (display name such as "Gold", and a one-line description like "450 items,
   unlimited bids and trades") and a review screenshot of the plan screen.
   Set the **levels** in the group: Platinum = 1 (highest), Gold = 2, Silver = 3.
   Add a localization for the group itself too.
4. **In-App Purchase key** (for the server): *Users and Access → Integrations → In-App Purchase*
   → generate a key. Download the `.p8` file (you can download it **only once**), and note the
   **Key ID** and the **Issuer ID** shown on that page. Account Holder or Admin role needed.
5. **Server notifications.** App → *App Information → App Store Server Notifications*: set both
   the Production and Sandbox URL to
   `https://dandbackend-production.up.railway.app/api/subscriptions/iap/apple-notifications`,
   **Version 2**.
6. **Xcode.** Runner target → *Signing & Capabilities* → **+ Capability → In-App Purchase**.
7. **Sandbox tester.** *Users and Access → Sandbox → Test Accounts*: add an email that isn't a
   real Apple ID. On the test iPhone: *Settings → App Store → Sandbox Account*.
8. **Review.** The first subscriptions must go to review **with an app version**: on the version
   page, under *In-App Purchases and Subscriptions*, select all three. In the review notes, give a
   demo login and say where the plans are (Profile → Subscription → Choose your plan).

## B. Google Play Console (Android)

1. **Payments profile.** *Settings → Payments profile* must be set up (merchant account) to sell.
2. **Upload a build first.** Play only lets you create subscriptions after a build that includes
   Google Play Billing has been uploaded. Build an AAB from the new code and upload it to
   *Testing → Internal testing*.
3. **The three subscriptions.** *Monetize with Play → Products → Subscriptions → Create
   subscription*: Product ID from the table, a name. Inside each, **Add base plan**: ID `yearly`,
   type *Auto-renewing*, billing period **1 year**, the price (let Play convert other currencies),
   then **Activate** the base plan.
4. **Service account** (lets the server check purchases):
   - Google Cloud Console (use the project the client gave you): *APIs & Services → Enable APIs*
     → enable **Google Play Android Developer API**.
   - *IAM & Admin → Service accounts → Create service account* (name it `play-billing`), then
     *Keys → Add key → JSON*. Keep the file safe.
   - Play Console → **Users and permissions → Invite new users** → paste the service account's
     email → give it the DAN D app with **View app information**, **View financial data, orders
     and cancellation survey responses** and **Manage orders and subscriptions** → invite.
   - Google can take up to a day before the new account's API calls work.
5. **Real-time notifications** (renewals, cancellations, refunds):
   - Google Cloud → *Pub/Sub → Topics → Create topic* `play-billing`.
   - On the topic, *Permissions → Add principal*
     `google-play-developer-notifications@system.gserviceaccount.com` with role **Pub/Sub Publisher**.
   - Create a **push** subscription on the topic with endpoint
     `https://dandbackend-production.up.railway.app/api/subscriptions/iap/google-notifications?token=YOUR_SECRET`
     (make up a long random secret).
   - Play Console → *Monetize with Play → Monetization setup → Real-time developer
     notifications*: topic name `projects/<your-project-id>/topics/play-billing` → **Send test
     notification**.
6. **License testers.** *Settings → License testing*: add the Gmail accounts used for testing.
   Their purchases are free and renew every few minutes, which is useful for testing renewals.

## C. Railway (backend environment variables)

| Variable | Value |
|---|---|
| `APPLE_IAP_ISSUER_ID` | Issuer ID from A.4 |
| `APPLE_IAP_KEY_ID` | Key ID from A.4 |
| `APPLE_IAP_PRIVATE_KEY` | The whole `.p8` file, including the BEGIN/END lines (multi-line is fine in Railway; or one line with `\n`) |
| `APPLE_BUNDLE_ID` | `com.dandcollection.app` |
| `GOOGLE_PLAY_PACKAGE_NAME` | `com.dandcollection.app` |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | The whole JSON key file from B.4, pasted as one value |
| `GOOGLE_RTDN_TOKEN` | The secret used in the push URL in B.5 |

Check: `GET https://dandbackend-production.up.railway.app/api/subscriptions/iap/config` should
answer `"apple": true, "google": true` and list the three plans with their product IDs.

## D. Testing order

1. Merge the backend and deploy; set the Railway variables; check `/iap/config`.
2. iPhone: build from Xcode to a real device, sign in to the app, buy Silver with the sandbox
   tester, then upgrade to Gold. The plan should change right away, and in the admin panel the
   user shows the subscription with a payment from "App Store".
3. Android: install from the internal-testing link as a license tester, buy Silver, then upgrade
   to Gold (the old one is replaced, not charged twice).
4. Delete and reinstall the app, sign in, tap **Restore Purchases**: the plan comes back.
5. Cancel in the phone's subscription settings: the app keeps the plan until the end date, then
   drops to Free (the scheduler and store notifications handle this).

## E. Things the stores check

- The plan screen shows price, "1 year, renews automatically", the cancel/renewal wording, and
  links to the Terms of Use and Privacy Policy; Restore Purchases is on Choose Your Plan.
- The Terms page at dandcollection.com still has "[Insert …]" placeholders; fill them in.
- The web app's subscription page still activates plans without charging. That doesn't affect
  the store review, but it needs a real card processor (e.g. Stripe) before launch.
