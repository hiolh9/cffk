-- Split supplier goods cost from MYR-only payment / FX fees.
-- Existing rows keep their historical MYR total as goods cost (fee defaults to zero).

ALTER TABLE `acctPersonalPurchase`
  ADD COLUMN `paymentFeeMyr` real NOT NULL DEFAULT 0;
