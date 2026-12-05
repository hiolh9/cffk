import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { getConfiguredEvmGasReserveUnits } from "../../server/supplier/evm-transfer";

const reserves = {
  ETHEREUM: "0.02",
  BASE: "0.001",
  ARBITRUM: "0.001",
  OPTIMISM: "0.001",
  POLYGON: "1",
  BSC: "0.005",
  AVALANCHE: "0.05",
};

test("all seven EVM networks require a positive, valid native gas reserve quantity", () => {
  const runtime = { SIDESHIFT_EVM_GAS_RESERVES: JSON.stringify(reserves) };
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "ETHEREUM"), 20_000_000_000_000_000n);
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "BASE"), 1_000_000_000_000_000n);
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "ARBITRUM"), 1_000_000_000_000_000n);
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "OPTIMISM"), 1_000_000_000_000_000n);
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "POLYGON"), 1_000_000_000_000_000_000n);
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "BSC"), 5_000_000_000_000_000n);
  assert.equal(getConfiguredEvmGasReserveUnits(runtime, "AVALANCHE"), 50_000_000_000_000_000n);
});

test("gas reserve config fails closed when missing, zero, over-precision or malformed", () => {
  assert.throws(() => getConfiguredEvmGasReserveUnits({}, "BASE"), /SIDESHIFT_EVM_GAS_RESERVES_REQUIRED/);
  assert.throws(() => getConfiguredEvmGasReserveUnits({ SIDESHIFT_EVM_GAS_RESERVES: JSON.stringify({ BASE: "0" }) }, "BASE"), /SIDESHIFT_EVM_GAS_RESERVE_MISSING_OR_INVALID/);
  assert.throws(() => getConfiguredEvmGasReserveUnits({ SIDESHIFT_EVM_GAS_RESERVES: JSON.stringify({ BASE: "0.0010000000000000001" }) }, "BASE"), /SIDESHIFT_EVM_GAS_RESERVE_MISSING_OR_INVALID/);
  assert.throws(() => getConfiguredEvmGasReserveUnits({ SIDESHIFT_EVM_GAS_RESERVES: "{" }, "BASE"), /SIDESHIFT_EVM_GAS_RESERVES_INVALID_JSON/);
});
