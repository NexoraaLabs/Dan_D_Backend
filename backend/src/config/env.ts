import "dotenv/config";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? "development",
  databaseUrl: required("DATABASE_URL"),
  jwtAccessSecret: required("JWT_ACCESS_SECRET"),
  jwtRefreshSecret: required("JWT_REFRESH_SECRET"),
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? "15m",
  jwtRefreshTtl: process.env.JWT_REFRESH_TTL ?? "30d",
  // Where uploaded images are written. On Railway, mount a Volume here or the
  // files vanish on every redeploy.
  uploadDir: process.env.UPLOAD_DIR ?? "uploads",
  // Public origin used to build upload URLs, e.g. https://api.example.com.
  // Falls back to the request's own host when unset.
  publicBaseUrl: process.env.PUBLIC_BASE_URL?.replace(/\/$/, ""),
  // Email (OTP codes) goes through Resend. RESEND_FROM must be an address on a
  // domain verified in Resend, e.g. "DAN D Collection <no-reply@dandcollection.com>".
  // Without both, codes are only written to the server log.
  resendApiKey: process.env.RESEND_API_KEY,
  resendFrom: process.env.RESEND_FROM,
  // With this on, codes are also returned in the API response so the apps can be
  // tested end to end. Never enable it once real users sign up.
  exposeDevCodes: process.env.EXPOSE_DEV_CODES === "true",

  // In-app subscriptions. Apple: App Store Server API key (App Store Connect -> Users and Access ->
  // Integrations -> In-App Purchase). Google: a service account with Play Console financial access.
  appleIapIssuerId: process.env.APPLE_IAP_ISSUER_ID,
  appleIapKeyId: process.env.APPLE_IAP_KEY_ID,
  // The .p8 file's contents; newlines may be written as \n in the env var.
  appleIapPrivateKey: process.env.APPLE_IAP_PRIVATE_KEY?.replace(/\\n/g, "\n"),
  appleBundleId: process.env.APPLE_BUNDLE_ID ?? "com.dandcollection.app",
  googlePlayPackageName: process.env.GOOGLE_PLAY_PACKAGE_NAME ?? "com.dandcollection.app",
  // The service account key file's JSON, on one line.
  googleServiceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
  // Optional secret the Pub/Sub push URL must carry as ?token=… (Google Play notifications).
  googleRtdnToken: process.env.GOOGLE_RTDN_TOKEN,
  // Google Places API (New) key for the admin dealer address search. Unset = admin uses the free Photon search.
  googlePlacesApiKey: process.env.GOOGLE_PLACES_API_KEY,
  // Push notifications (Firebase Cloud Messaging, Android + iOS + web): the Firebase service
  // account key JSON (Project settings -> Service accounts -> Generate new private key), on one line.
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,

  // Card payments for chips bought from other users (physical goods, so Stripe is
  // allowed inside the iOS/Android apps). Without the key, checkout is a stub.
  stripeSecretKey: process.env.STRIPE_SECRET_KEY,
  // pk_test_… / pk_live_…, handed to the apps with each checkout so they need no rebuild.
  stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
  // Signing secret of the webhook endpoint pointed at /api/webhooks/stripe.
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  // Signing secret of the second endpoint, for Connect (seller account) events.
  stripeConnectWebhookSecret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
  // Website origin Stripe sends sellers back to after payout setup,
  // e.g. https://dandcollection.com (pages /payouts/return and /payouts/refresh).
  webAppUrl: (process.env.WEB_APP_URL ?? "https://dan-d-collection-webaap-and-admin-3.vercel.app").replace(/\/$/, ""),
  // Days after shipping before an order counts as received if the buyer never confirms.
  autoConfirmDays: Number(process.env.ORDER_AUTO_CONFIRM_DAYS ?? 14),
};
