# Paymegate EVM → SideShift → MooGold setup

This integration is deliberately fail-closed. Creating a reload does not mean funds have been sent or that MooGold has credited its wallet. Keep automatic signing disabled until the wallet, Turnkey policy, limits, and reconciliation have been independently verified.

## 1. Required runtime secrets

Configure these as Cloudflare Worker secrets/vars for the production environment:

- `PAYMEGATE_EVM_PAYOUT_ADDRESS`: the exact EVM receiving wallet configured in Paymegate Custom payout. The same address must be represented by the matching digital-asset ledger accounts.
- `SIDESHIFT_AFFILIATE_ID`: SideShift affiliate ID.
- `SIDESHIFT_REFUND_ADDRESS`: EVM refund address; if omitted, the code falls back to `PAYMEGATE_EVM_PAYOUT_ADDRESS`.
- SideShift authentication: either `SIDESHIFT_ACCOUNT_SECRET`, or both `SIDESHIFT_PUBLIC_KEY` and `SIDESHIFT_PRIVATE_KEY` (32-byte Ed25519 public key and private seed in hex, without `0x`). Prefer signed API authentication when available.

Optional RPC overrides:

- `PAYMEGATE_EVM_RPC_URLS`: JSON object mapping supported network names (`ETHEREUM`, `BASE`, `ARBITRUM`, `OPTIMISM`, `POLYGON`, `BSC`, `AVALANCHE`) to HTTPS JSON-RPC URLs. Each endpoint is checked against its expected chain ID. All supported chains must be scannable for automatic payout reconciliation.
- `BASE_RPC_URL`: legacy Base-only RPC override; `PAYMEGATE_EVM_RPC_URLS.BASE` takes precedence.
- `TRONGRID_API_KEY`: TronGrid API key used for confirmed TRC-20 settlement lookups. A key is required for reliable production use; without it, requests use the public endpoint and may be rate-limited or rejected.

## 2. First-stage operation: manual wallet transfer

1. Configure Paymegate Custom EVM payout and record the exact payout wallet address.
2. Configure the SideShift credentials and affiliate ID above.
3. Run the administrator SideShift readiness check. It must report that fixed USDT/TRON settlement is available.
4. Confirm the Paymegate payout wallet has the expected USDC/USDT balance and native gas balance on the same network. The accounting ledger must contain matching digital-asset accounts and balances.
5. Create a MooGold reload from the administrator page. The system requests an exact fixed SideShift quote and uses MooGold's returned one-time TRON payment address.
6. If automatic signing is not enabled, send the exact quoted deposit asset, network, amount, and address manually from the configured wallet. Never substitute a different chain or token.
7. Submit the transaction hash for verification. The service verifies the receipt against the exact SideShift shift details.
8. Allow the Worker cron to poll SideShift. Once the exact USDT/TRON settlement transfer is independently verified on-chain to the reload's unique MooGold payment address, the system automatically books the supplier-prepayment asset at the settlement-time BNM USD/MYR valuation and records the source asset FIFO cost. This does not wait for the supplier wallet display to update.
9. Check MooGold account history and wallet balance independently. A chain-confirmed transfer is evidence of payment to the unique address, not proof that MooGold's internal wallet display has posted the credit. The administrator balance-sync confirmation updates the operational reconciliation status only; it does not create a second supplier-prepayment journal.

## 3. Optional Turnkey signing — keep disabled until independently secured

Automatic signing is OFF unless both `SIDESHIFT_AUTO_TRANSFER_ENABLED=true` and `SIDESHIFT_AUTO_TRANSFER_POLICY_ACK=SIDESHIFT_STABLECOIN_ONLY` are set and valid Turnkey credentials are present.

Turnkey secrets:

- `TURNKEY_API_PUBLIC_KEY`: compressed P-256 API public key, 33-byte hex beginning `02` or `03`.
- `TURNKEY_API_PRIVATE_KEY`: matching 32-byte P-256 private key in hex.
- `TURNKEY_ORGANIZATION_ID`: Turnkey organization ID.
- `TURNKEY_SIGN_WITH`: exact wallet address to sign with; it must equal `PAYMEGATE_EVM_PAYOUT_ADDRESS`.
- `TURNKEY_API_URL`: optional HTTPS API origin; defaults to `https://api.turnkey.com`.

Before enabling, create a dedicated Turnkey wallet and restricted API identity. Independently configure and verify Turnkey policies to restrict the wallet, supported chains, allow-listed stablecoin contracts, and ERC-20 transfer method. The environment acknowledgement flag does not create, inspect, or enforce those policies. Never place a MetaMask seed phrase or private key in Worker secrets.

Additional guard:

- `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR` must be configured to a conservative positive MYR ceiling. The implementation rejects an estimated/actual gas fee above this limit.
- Automatic signing supports allow-listed USDC/USDT ERC-20 transfers only. Native-coin source transfers remain manual.
- Do not enable signing until Turnkey policy tests and a low-value end-to-end test have passed. If signing times out or the broadcast result is unknown, inspect the wallet and Turnkey activity before any retry.

## 4. Cron and reconciliation

The Worker cron is configured in `wrangler.jsonc` to run once per minute. It polls active SideShift shifts, checks wallet-transfer receipts, and verifies the TRON settlement transaction. Keep the cron enabled for status reconciliation.

Do not treat a balance increase alone as proof of a specific reload. MooGold's current public balance endpoint does not provide a reload-specific receipt; concurrent orders, other top-ups, and manual adjustments can change the balance. The Worker instead verifies SideShift's settlement hash against TronGrid's confirmed TRC-20 history, exact USDT contract, exact amount and unique MooGold address before automatically posting supplier prepayment. The later administrator balance-sync confirmation is separate and cannot post a duplicate journal.

## 5. Production go-live checklist

- Apply the repository's D1 migrations before deploying the Worker code.
- Configure and verify the Paymegate receiving wallet and SideShift credentials.
- Confirm the correct supplier account is enabled and is a MooGold account with MYR wallet currency.
- Confirm digital-asset ledger balances for the selected stablecoin and its native gas asset.
- Run readiness and a small manual transfer first; verify the EVM receipt, SideShift shift, TRON settlement, MooGold account history, and accounting journals independently.
- Review gateway settlement statements and reconcile the automatically posted Paymegate deduction. The journal uses one consolidated, unclassified settlement-fee/variance amount; it does not claim to split platform, provider, network and conversion components. Reclassify it if the provider statement shows a different treatment.
- Keep automatic signing disabled until Turnkey policies and all operational limits have been reviewed and tested.
- Do not merge or deploy this draft pull request as a substitute for production verification.

## Auto-reload policy foundation (not yet operational)

The D1 migration `0045_sideshift_auto_reload_policy.sql` adds a singleton policy record and idempotent claim records. The pure planner requires an explicit MYR/USDT maximum-rate ceiling, computes the gap to target, caps a single reload and daily budget, and enforces a cooldown. Defaults are disabled and zero-valued caps. These tables do not themselves trigger transfers. Do not create production policy rows or enable automated reload until the admin settings action, atomic daily-claim transaction, scheduler integration, audit trail, and operational tests are completed.

## Current limitations

- A persistent auto-reload policy schema and pure safety planner are being introduced, but the admin configuration UI, atomic daily-budget claim integration, cron trigger, and end-to-end tests are not yet wired. The policy defaults to disabled; do not enable or rely on it until those pieces are complete.
- MooGold's balance endpoint is not a reload-specific credit receipt. Chain verification confirms payment to the unique MooGold reload address and triggers supplier-prepayment accounting, but does not independently prove internal wallet posting. The visible wallet balance remains a separate operational reconciliation.
- Turnkey credentials and policies must be provisioned by the account owner; code configuration alone is not sufficient.
- No real-money end-to-end production transaction is implied by passing automated tests.