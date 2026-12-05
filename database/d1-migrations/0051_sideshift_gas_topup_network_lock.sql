-- Prevent concurrent gas refill shifts for the same EVM network.
-- PAUSED_MANUAL_REVIEW deliberately remains locked until an operator resolves it.
CREATE UNIQUE INDEX sideShiftGasTopup_one_active_network_unique
ON sideShiftGasTopup(network)
WHERE status IN ('PLANNED','QUOTED','SIGNING','BROADCAST','SOURCE_CONFIRMED','SETTLING','SETTLED','RECONCILING','PAUSED_MANUAL_REVIEW');
