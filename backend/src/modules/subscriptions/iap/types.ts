/** One store subscription as the store currently sees it, the same shape for Apple and Google. */
export type StoreState = {
  store: "apple" | "google";
  productId: string;
  /** Apple originalTransactionId / Google purchaseToken: stable across renewals. */
  storeTransactionId: string;
  /** Apple transactionId / Google latestOrderId: changes with every renewal (one Payment row each). */
  latestTransactionId: string;
  expiresAt: Date;
  /** The user should have the plan right now (active, in grace period, or cancelled but not yet expired). */
  entitled: boolean;
  /** Refunded or revoked: ends access immediately. */
  revoked: boolean;
  autoRenew: boolean;
  environment: "Production" | "Sandbox";
  /** Google only: the token this purchase replaced (upgrade, downgrade, resubscribe). */
  linkedStoreTransactionId?: string;
};
