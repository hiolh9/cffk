# Paymegate EVM → SideShift → MooGold setup

本文的中文记账及日常操作说明：[`docs/zh-CN/accounting-and-operations-guide.md`](./zh-CN/accounting-and-operations-guide.md)。

This integration is deliberately fail-closed. Creating a reload does not mean funds have been sent or that MooGold has credited its wallet. Keep automatic signing disabled until the wallet, Turnkey policy, limits, and reconciliation have been independently verified.

## 1. Required runtime secrets

Configure these as Cloudflare Worker secrets/vars for the production environment: `.dev.vars.example` is only a local template and is not uploaded automatically. Add production values through the Worker Settings → Variables and Secrets page, or with Wrangler's secret commands. Note that `wrangler secret put` creates and deploys a new Worker version immediately; coordinate secret changes with the approved release window.

- `PAYMEGATE_EVM_PAYOUT_ADDRESS`: the exact EVM receiving wallet configured in Paymegate Custom payout. The same address must be represented by the matching digital-asset ledger accounts.
- `SIDESHIFT_AFFILIATE_ID`: SideShift affiliate ID.
- `SIDESHIFT_REFUND_ADDRESS`: EVM refund address; if omitted, the code falls back to `PAYMEGATE_EVM_PAYOUT_ADDRESS`.
- SideShift authentication: either `SIDESHIFT_ACCOUNT_SECRET`, or both `SIDESHIFT_PUBLIC_KEY` and `SIDESHIFT_PRIVATE_KEY` (32-byte Ed25519 public key and private seed in hex, without `0x`). Prefer signed API authentication when available.

Optional RPC overrides:

- `PAYMEGATE_EVM_RPC_URLS`: JSON object mapping supported network names (`ETHEREUM`, `BASE`, `ARBITRUM`, `OPTIMISM`, `POLYGON`, `BSC`, `AVALANCHE`) to HTTPS JSON-RPC URLs. Each endpoint is checked against its expected chain ID. All supported chains must be scannable for automatic payout reconciliation.
- `BASE_RPC_URL`: legacy Base-only RPC override; `PAYMEGATE_EVM_RPC_URLS.BASE` takes precedence.
- `TRONGRID_API_KEY`: TronGrid API key used for confirmed TRC-20 settlement lookups. A key is required for reliable production use; without it, requests use the public endpoint and may be rate-limited or rejected.

EVM payout receipts are not booked immediately after inclusion in a block. The reconciler waits for a minimum confirmation depth before recognizing the asset: Ethereum 12, Base 20, Arbitrum One 20, Optimism 20, Polygon 128, BNB Smart Chain 15 and Avalanche C-Chain 12 blocks. These are conservative operational thresholds, not a guarantee against every chain reorganization or a substitute for reviewing provider settlement finality. The same per-network thresholds are applied to outgoing SideShift funding transfers before their token and gas ledger entries are confirmed.

**Unknown MooGold submission safety:** before sending either an automatic or manual `reloadBalance` request, the system moves the shared supplier claim to `SUPPLIER_SUBMISSION_UNKNOWN`. It does not expire or release this claim automatically. If the worker times out or stops before persisting the MooGold order ID, the claim remains blocking so a retry cannot create a second supplier reload. An administrator must inspect MooGold order/history and resolve the uncertainty before another reload is attempted. A transport timeout is not proof that MooGold rejected the request.
- `SIDESHIFT_AUTOMATION_USER_IP`: stable public IPv4/IPv6 address sent in SideShift's `x-user-ip` header for scheduled reload creation. Use a real public IP you control (for example, the public IP of your GCP VM); do not use a private/LAN address.

## 2. First-stage operation: manual wallet transfer

1. Configure Paymegate Custom EVM payout and record the exact payout wallet address.
2. Configure the SideShift credentials and affiliate ID above.
3. Run the administrator SideShift readiness check. It must report that fixed USDT/TRON settlement is available.
4. Confirm the Paymegate payout wallet has the expected USDC/USDT balance and native gas balance on the same network. The accounting ledger must contain matching digital-asset accounts and balances.
5. Create a MooGold reload from the administrator page. The system requests an exact fixed SideShift quote and uses MooGold's returned one-time TRON payment address. You do not need a personal TRON wallet or TRX; SideShift sends USDT directly to MooGold.
6. If restricted Turnkey signing is enabled and readiness passes, the Worker submits the exact allow-listed ERC-20 transfer automatically. Otherwise, send the exact quoted deposit asset, network, amount, and address manually from the configured wallet. Never substitute a different chain or token.
7. For a manual transfer, submit the transaction hash for verification. The service verifies the receipt against the exact SideShift shift details.
8. Allow the Worker cron to poll SideShift. Once the exact USDT/TRON settlement transfer is independently verified on-chain to the reload's unique MooGold payment address, the system automatically books the supplier-prepayment asset at the settlement-time BNM USD/MYR valuation and records the source asset FIFO cost. This does not wait for the supplier wallet display to update.
9. Check MooGold account history and wallet balance independently. A chain-confirmed transfer is evidence of payment to the unique address, not proof that MooGold's internal wallet display has posted the credit. The administrator balance-sync confirmation updates the operational reconciliation status only; it does not create a second supplier-prepayment journal.

## 3. Optional Turnkey signing — keep disabled until independently secured

Automatic signing is OFF unless `SIDESHIFT_AUTO_TRANSFER_ENABLED=true`, `SIDESHIFT_AUTO_TRANSFER_POLICY_ACK=SIDESHIFT_DYNAMIC_RECIPIENT_RISK_ACK`, a valid Turnkey signer is present, and the operator accepts that dynamic SideShift recipients are verified by Worker code rather than a static Turnkey destination allowlist. The Worker supports allow-listed USDC/USDT ERC-20 source assets on the seven Paymegate EVM networks; it does not automatically send native ETH/BNB/POL/AVAX in this release.

Turnkey secrets:

- `TURNKEY_API_PUBLIC_KEY`: compressed P-256 API public key, 33-byte hex beginning `02` or `03`.
- `TURNKEY_API_PRIVATE_KEY`: matching 32-byte P-256 private key in hex.
- `TURNKEY_ORGANIZATION_ID`: Turnkey organization ID.
- `TURNKEY_SIGN_WITH`: exact wallet address to sign with; it must equal `PAYMEGATE_EVM_PAYOUT_ADDRESS`.
- `TURNKEY_API_URL`: optional HTTPS API origin; defaults to `https://api.turnkey.com`.
- `SIDESHIFT_TURNKEY_EVM_ASSETS`: JSON array of exact EVM stablecoin sources that the Worker is allowed to quote and sign. Each entry has `network`, `assetSymbol` and `tokenContractAddress`. If omitted, the backward-compatible default is Base USDC only. Example to add Ethereum USDT and BSC USDT after creating and testing their Turnkey policies:
```json
[
  { "network": "BASE", "assetSymbol": "USDC", "tokenContractAddress": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
  { "network": "ETHEREUM", "assetSymbol": "USDT", "tokenContractAddress": "0xdac17f958d2ee523a2206206994597c13d831ec7" },
  { "network": "BSC", "assetSymbol": "USDT", "tokenContractAddress": "0x55d398326f99059ff775485246999027b3197955" }
]
```
  Do not add an entry until its exact chain/token policy is Active in Turnkey and the no-broadcast preflight succeeds for that pair. The Worker validates the contract against the hard-coded Paymegate asset registry and current chain ID. The maximum list size is 14 stablecoins (USDC/USDT across seven networks).

Before enabling, create a dedicated Turnkey wallet and restricted API identity. Configure a matching Turnkey policy for each network/token pair you intend to automate. Each policy must be restricted to the exact API identity, signing wallet, EVM chain ID, token contract and ERC-20 `transfer` selector. The Worker allowlist does not create or inspect Turnkey policies; adding an asset to the Worker list before its matching Turnkey policy exists must fail safely at signing time. Turnkey's policy language does not expose the ERC-20 recipient or transfer quantity as first-class decoded fields, so it cannot independently enforce a per-transfer token amount or a dynamic recipient allowlist. The Worker therefore verifies the exact recipient and amount against the live SideShift fixed-shift details, and separately enforces the configured single/daily MYR reload budgets and gas ceiling before signing. The acknowledgement flag explicitly accepts this Worker-level trust boundary and does not create, inspect, or enforce Turnkey policies. If you require Turnkey itself to independently whitelist every destination, keep automatic signing disabled and use manual wallet transfer. Never place a MetaMask seed phrase or private key in Worker secrets.

Additional guard:

- `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR` must be configured to a conservative positive MYR ceiling. The implementation rejects an estimated gas fee above this limit.
- The code supports allow-listed USDC/USDT on Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Smart Chain and Avalanche. The default configuration still enables Base USDC only; each additional pair requires a matching Active Turnkey policy and an individual preflight test. Native ETH/BNB/POL/AVAX source transfers remain manual.
- Do not enable signing until every configured Turnkey policy has passed its no-broadcast preflight and a low-value end-to-end test has passed. If signing times out or the broadcast result is unknown, inspect the wallet and Turnkey activity before any retry.

## 4. Cron and reconciliation

The Worker cron is configured in `wrangler.jsonc` to run once per minute. It polls active SideShift shifts, checks wallet-transfer receipts, and verifies the TRON settlement transaction. The opt-in MooGold balance policy is evaluated every five minutes after supplier balance checks. Keep the cron enabled for status reconciliation and automatic replenishment.

Do not treat a balance increase alone as proof of a specific reload. MooGold's current public balance endpoint does not provide a reload-specific receipt; concurrent orders, other top-ups, and manual adjustments can change the balance. The Worker instead verifies SideShift's settlement hash against TronGrid's confirmed TRC-20 history, exact USDT contract, exact amount and unique MooGold address before automatically posting supplier prepayment. The later administrator balance-sync confirmation is separate and cannot post a duplicate journal.

## 5. Opt-in automatic MooGold replenishment

The admin page now includes a MooGold automatic replenishment policy. It is OFF by default. To enable it, first configure `SIDESHIFT_AUTOMATION_USER_IP`, `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR`, Turnkey API credentials, the dedicated Turnkey wallet matching the Paymegate EVM payout address, and the restricted Turnkey policy described above. Exactly one enabled MooGold supplier account with MYR balance currency is required. The save action requires step-up authentication and refuses to enable the policy if signing readiness or the current BNM rate check fails.

Configure these limits in Accounting → Digital Assets → MooGold automatic replenishment:

- Minimum MYR balance: trigger threshold.
- Target MYR balance: desired balance after replenishment.
- Maximum single reload (MYR): per-reload budget cap.
- Maximum daily budget (MYR): Malaysia-local daily cap; it must be at least the single-reload cap.
- Cooldown (minutes): minimum time between claims.
- MYR / USDT maximum rate: a ceiling above the current BNM USD/MYR rate. The system rounds USDT down against this ceiling, so it may underfill the target rather than exceed the approved MYR cap. If the live BNM rate rises above the ceiling, the scheduler skips the reload.

The scheduler evaluates the policy every five minutes. It will not create a reload if there is an active reload/claim, the cooldown is active, the daily budget is exhausted, the MooGold balance cannot be read in MYR, more than one enabled MooGold account exists, the EVM source stablecoin/gas reserve is insufficient, SideShift fixed routing is unavailable, the configured gas-fee ceiling is missing, or Turnkey is not ready. Daily budget accounting includes same-day manual reloads as well as automatic claims. Manual and automatic creation both acquire the same atomic per-supplier claim before creating the MooGold dynamic address, preventing a manual admin click and the scheduled policy from racing into two simultaneous reloads. The automatic claim also rechecks that the exact policy version remains enabled inside the D1 statement.

After the exact TRON USDT transfer is confirmed, the supplier-prepayment journal is posted automatically. Because MooGold's public balance API has no reload-specific receipt, the system pauses further automatic replenishment for that account until an administrator checks MooGold account history and confirms the visible MYR balance sync. This is a deliberate duplicate-top-up safety gate, not a second accounting entry.

## 6. Production go-live checklist

- Apply the repository's D1 migrations before deploying the Worker code. From the repository root, run `bun run db:migrate:remote`, then `bun run build`, then `bunx wrangler deploy`. Do not run the remote seed script just to deploy this feature; migration 0045 does not require seeding.
- Configure and verify the Paymegate receiving wallet and SideShift credentials.
- Confirm the correct supplier account is enabled and is a MooGold account with MYR wallet currency.
- Confirm each enabled source token balance and its same-network native gas reserve belong to the configured payout wallet. Each network needs its own native gas asset account and sufficient on-chain gas.
- Run readiness, then a low-value manual Base USDC transfer first; verify the EVM receipt, SideShift shift, TRON settlement, MooGold account history, and accounting journals independently. Do not treat the Turnkey policy approval event as proof that a live signature and broadcast test passed.
- Review gateway settlement statements and reconcile the automatically posted Paymegate deduction. The journal uses one consolidated, unclassified settlement-fee/variance amount; it does not claim to split platform, provider, network and conversion components. Reclassify it if the provider statement shows a different treatment.
- Keep automatic signing disabled until Turnkey policies and all operational limits have been reviewed and tested.
- Do not merge or deploy this draft pull request as a substitute for production verification.

## Current limitations

- Automatic replenishment is opt-in and requires the owner to provision Turnkey, matching restricted policies for each enabled EVM network/token pair, the `SIDESHIFT_TURNKEY_EVM_ASSETS` allowlist, `SIDESHIFT_AUTOMATION_USER_IP`, and a positive `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR`. A MetaMask address by itself cannot sign from the Worker.
- MooGold's balance endpoint is not a reload-specific credit receipt. Chain verification confirms payment to the unique MooGold reload address and triggers supplier-prepayment accounting, but does not independently prove internal wallet posting. An administrator must confirm the visible wallet balance sync before the next automatic reload can run.
- Turnkey credentials and policies must be provisioned by the account owner; code configuration alone is not sufficient.
- No real-money end-to-end production transaction is implied by passing automated tests.