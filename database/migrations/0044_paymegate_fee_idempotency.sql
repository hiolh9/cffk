-- Prevent overlapping scheduled reconciliation runs from posting a Paymegate fee twice.
CREATE UNIQUE INDEX acctDigitalAssetEvent_paymegate_fee_unique
ON acctDigitalAssetEvent(externalRef)
WHERE eventType = char(70,69,69)
  AND substr(externalRef, 1, 14) = char(80,65,89,77,69,71,65,84,69,95,70,69,69,58);
