import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { BASE_USDC_CONTRACT, parseBaseUsdcTransferReceipt } from "../../server/payment/paymegate-settlement";

const wallet = "0x1111111111111111111111111111111111111111";
const sender = "0x2222222222222222222222222222222222222222";
const topicAddress = (address: string) => `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const transferLog = (amount: bigint, recipient = wallet, token = BASE_USDC_CONTRACT) => ({
  address: token,
  topics: [transferTopic, topicAddress(sender), topicAddress(recipient)],
  data: `0x${amount.toString(16).padStart(64, "0")}`,
});

test("Paymegate payout parser accepts only successful native Base USDC transfers to the configured EVM wallet", () => {
  const receipt = {
    status: "0x1",
    blockNumber: "0x123abc",
    logs: [
      transferLog(12_345_678n),
      transferLog(90_000_000n, "0x3333333333333333333333333333333333333333"),
      transferLog(50_000_000n, wallet, "0x4444444444444444444444444444444444444444"),
    ],
  };

  assert.deepEqual(parseBaseUsdcTransferReceipt(receipt, wallet), {
    quantity: "12.345678",
    sender,
    blockNumber: "0x123abc",
  });
});

test("Paymegate payout parser rejects failed receipts, wrong wallets and non-USDC token contracts", () => {
  assert.equal(parseBaseUsdcTransferReceipt({
    status: "0x0",
    blockNumber: "0x1",
    logs: [transferLog(1_000_000n)],
  }, wallet), null);

  assert.equal(parseBaseUsdcTransferReceipt({
    status: "0x1",
    blockNumber: "0x1",
    logs: [transferLog(1_000_000n, "0x3333333333333333333333333333333333333333")],
  }, wallet), null);

  assert.equal(parseBaseUsdcTransferReceipt({
    status: "0x1",
    blockNumber: "0x1",
    logs: [transferLog(1_000_000n, wallet, "0x4444444444444444444444444444444444444444")],
  }, wallet), null);
});
