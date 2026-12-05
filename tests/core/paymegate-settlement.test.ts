import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  BASE_USDC_CONTRACT,
  calculatePaymegateSettlementFeeMyr,
  PAYMEGATE_EVM_CHAINS,
  parseBaseUsdcTransferReceipt,
  parseEvmNativeTransfer,
  parseEvmStablecoinTransferReceipt,
  hasSufficientEvmConfirmations,
} from "../../server/payment/paymegate-settlement";

const wallet = "0x1111111111111111111111111111111111111111";
const sender = "0x2222222222222222222222222222222222222222";
const otherWallet = "0x3333333333333333333333333333333333333333";
const topicAddress = (address: string) => `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const transferLog = (amount: bigint, recipient = wallet, token = BASE_USDC_CONTRACT) => ({
  address: token,
  topics: [transferTopic, topicAddress(sender), topicAddress(recipient)],
  data: `0x${amount.toString(16).padStart(64, "0")}`,
});

test("Base USDC compatibility parser accepts only successful transfers to the configured EVM wallet", () => {
  const receipt = {
    status: "0x1",
    blockNumber: "0x123abc",
    logs: [
      transferLog(12_345_678n),
      transferLog(90_000_000n, otherWallet),
      transferLog(50_000_000n, wallet, "0x4444444444444444444444444444444444444444"),
    ],
  };

  assert.deepEqual(parseBaseUsdcTransferReceipt(receipt, wallet), {
    quantity: "12.345678",
    sender,
    blockNumber: "0x123abc",
  });
});

test("multi-chain stablecoin parser detects the allow-listed BSC USDT contract and its 18 decimals", () => {
  const bsc = PAYMEGATE_EVM_CHAINS.find((chain) => chain.network === "BSC")!;
  const usdt = bsc.stablecoins.find((token) => token.symbol === "USDT")!;
  const receipt = {
    status: "0x1",
    blockNumber: "0x10",
    logs: [transferLog(1_234_567_890_123_456_789n, wallet, usdt.contract)],
  };

  const result = parseEvmStablecoinTransferReceipt(receipt, wallet, bsc);
  assert.equal(result?.assetSymbol, "USDT");
  assert.equal(result?.quantity, "1.234567890123456789");
  assert.equal(result?.contractAddress, usdt.contract);
  assert.equal(result?.valuation, "USD_PEG");
});

test("multi-chain stablecoin parser accepts Ethereum native USDC only at its exact contract and recipient", () => {
  const ethereum = PAYMEGATE_EVM_CHAINS.find((chain) => chain.network === "ETHEREUM")!;
  const usdc = ethereum.stablecoins.find((token) => token.symbol === "USDC")!;
  const result = parseEvmStablecoinTransferReceipt({
    status: "0x1",
    blockNumber: "0xabc",
    logs: [transferLog(25_000_000n, wallet, usdc.contract)],
  }, wallet, ethereum);

  assert.equal(result?.assetSymbol, "USDC");
  assert.equal(result?.quantity, "25");
  assert.equal(result?.contractAddress, usdc.contract);
  assert.equal(parseEvmStablecoinTransferReceipt({
    status: "0x1",
    blockNumber: "0xabc",
    logs: [transferLog(25_000_000n, wallet, "0x4444444444444444444444444444444444444444")],
  }, wallet, ethereum), null);
});

test("PYUSD payouts are recognized only from the authentic six-decimal contract on Ethereum, Arbitrum and Polygon", () => {
  const contracts = [
    ["ETHEREUM", "0x6c3ea9036406852006290770bedfcaba0e23a0e8"],
    ["ARBITRUM", "0x46850ad61c2b7d64d08c9c754f45254596696984"],
    ["POLYGON", "0x99af3eea856556646c98c8b9b2548fe815240750"],
  ] as const;
  for (const [network, contract] of contracts) {
    const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network)!;
    const pyusd = chain.stablecoins.find((token) => token.symbol === "PYUSD")!;
    assert.equal(pyusd.contract, contract);
    assert.equal(pyusd.decimals, 6);
    const result = parseEvmStablecoinTransferReceipt({
      status: "0x1",
      blockNumber: "0xabc",
      logs: [transferLog(123_456_789n, wallet, pyusd.contract)],
    }, wallet, chain);
    assert.equal(result?.assetSymbol, "PYUSD");
    assert.equal(result?.quantity, "123.456789");
    assert.equal(result?.contractAddress, pyusd.contract);
    assert.equal(result?.valuation, "USD_PEG");
    assert.equal(parseEvmStablecoinTransferReceipt({
      status: "0x1",
      blockNumber: "0xabc",
      logs: [transferLog(123_456_789n, otherWallet, pyusd.contract)],
    }, wallet, chain), null);
    assert.equal(parseEvmStablecoinTransferReceipt({
      status: "0x1",
      blockNumber: "0xabc",
      logs: [transferLog(123_456_789n, wallet, "0x4444444444444444444444444444444444444444")],
    }, wallet, chain), null);
  }
});

test("native ETH payouts are detected only for a successful direct transfer to the configured wallet", () => {
  const ethereum = PAYMEGATE_EVM_CHAINS.find((chain) => chain.network === "ETHEREUM")!;
  const receipt = { status: "0x1", blockNumber: "0x123" };
  const result = parseEvmNativeTransfer({
    from: sender,
    to: wallet,
    value: "0xde0b6b3a7640000",
  }, receipt, wallet, ethereum);

  assert.equal(result?.assetSymbol, "ETH");
  assert.equal(result?.quantity, "1");
  assert.equal(result?.sender, sender);
  assert.equal(result?.valuation, "BINANCE_1M");
  assert.equal(parseEvmNativeTransfer({
    from: sender,
    to: otherWallet,
    value: "0xde0b6b3a7640000",
  }, receipt, wallet, ethereum), null);
  assert.equal(parseEvmNativeTransfer({
    from: sender,
    to: wallet,
    value: "0xde0b6b3a7640000",
  }, { ...receipt, status: "0x0" }, wallet, ethereum), null);
});

test("EVM payout parsers reject failed receipts, wrong wallets and invalid addresses", () => {
  assert.equal(parseBaseUsdcTransferReceipt({
    status: "0x0",
    blockNumber: "0x1",
    logs: [transferLog(1_000_000n)],
  }, wallet), null);

  assert.equal(parseBaseUsdcTransferReceipt({
    status: "0x1",
    blockNumber: "0x1",
    logs: [transferLog(1_000_000n, otherWallet)],
  }, wallet), null);

  assert.equal(parseBaseUsdcTransferReceipt({
    status: "0x1",
    blockNumber: "0x1",
    logs: [transferLog(1_000_000n)],
  }, "not-an-address"), null);
});


test("Paymegate fee reconciliation derives only the positive gross-order to verified-payout variance", () => {
  assert.equal(calculatePaymegateSettlementFeeMyr("10000", 4.5, 445.5), 4.5);
  assert.equal(calculatePaymegateSettlementFeeMyr("10000", 1, 98.5), 1.5);
  assert.equal(calculatePaymegateSettlementFeeMyr("10000", 1, 100), 0);
  assert.equal(calculatePaymegateSettlementFeeMyr("10000", 1, 101), -1);
  assert.throws(() => calculatePaymegateSettlementFeeMyr("0", 1, 1), /VALUE_INVALID/);
});

test("EVM payout accounting waits for the configured chain confirmation depth", () => {
  assert.equal(hasSufficientEvmConfirmations("0x64", "0x6f", 12), true);
  assert.equal(hasSufficientEvmConfirmations("0x64", "0x6e", 12), false);
  assert.equal(hasSufficientEvmConfirmations("0x64", "0x63", 12), false);
  assert.equal(hasSufficientEvmConfirmations("0x64", "0x6f", 0), false);
  assert.equal(hasSufficientEvmConfirmations("invalid", "0x6f", 12), false);
  assert.equal(hasSufficientEvmConfirmations("0x64", "0x6f", Number.MAX_SAFE_INTEGER + 1), false);
});

test("supported EVM networks use explicit conservative confirmation thresholds", () => {
  const expected: Record<string, number> = { ETHEREUM: 12, BASE: 20, ARBITRUM: 20, OPTIMISM: 20, POLYGON: 128, BSC: 15, AVALANCHE: 12 };
  for (const chain of PAYMEGATE_EVM_CHAINS) assert.equal(chain.minimumConfirmations, expected[chain.network]);
});

test("EVM confirmation depth uses inclusive block counts for L2 and Polygon thresholds", () => {
  assert.equal(hasSufficientEvmConfirmations("0x10", "0x23", 20), true);
  assert.equal(hasSufficientEvmConfirmations("0x10", "0x22", 20), false);
  assert.equal(hasSufficientEvmConfirmations("0x10", "0x8f", 128), true);
  assert.equal(hasSufficientEvmConfirmations("0x10", "0x8e", 128), false);
});
