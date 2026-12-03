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
  // No email provider is chosen yet, so codes are only logged. With this on,
  // they're also returned in the API response so the apps can be tested end
  // to end. Never enable it once real users sign up.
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
  // Push notifications (Firebase Cloud Messaging, Android + iOS + web): the Firebase service
  // account key JSON (Project settings -> Service accounts -> Generate new private key), on one line.
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
};
