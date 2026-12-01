-- Ensure the order idempotency and webhook-deduplication tables exist.
-- These tables were introduced in legacy migration 0013. This additive
-- reconciliation is safe when they already exist and repairs databases where
-- the legacy schema was not fully applied.

CREATE TABLE IF NOT EXISTS `orderIdempotency` (
  `keyHash` text PRIMARY KEY NOT NULL,
  `userId` text NOT NULL,
  `orderNo` text,
  `orderId` integer,
  `status` text DEFAULT 'PENDING' NOT NULL,
  `expiresAt` integer NOT NULL,
  `createdAt` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `orderIdempotency_userId_idx` ON `orderIdempotency` (`userId`);
CREATE INDEX IF NOT EXISTS `orderIdempotency_expiresAt_idx` ON `orderIdempotency` (`expiresAt`);

CREATE TABLE IF NOT EXISTS `paymentWebhookEvent` (
  `eventKey` text PRIMARY KEY NOT NULL,
  `provider` text NOT NULL,
  `orderNo` text,
  `orderId` integer,
  `paymentStatus` text,
  `createdAt` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `paymentWebhookEvent_provider_createdAt_idx`
  ON `paymentWebhookEvent` (`provider`, `createdAt`);
CREATE INDEX IF NOT EXISTS `paymentWebhookEvent_orderNo_idx`
  ON `paymentWebhookEvent` (`orderNo`);
