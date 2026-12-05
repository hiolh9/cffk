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

### Wallet ownership, accounting account and Paymegate channel

The EVM address is Sparkpay's Turnkey-controlled wallet. Paymegate is only the customer payout channel configured to send funds to that address; it is not the wallet custodian and does not hold the Turnkey signing key. In the Digital Assets page, `custodianKey=TURNKEY` identifies the wallet/signing custodian, while `providerKey=PAYMEGATE` identifies the receipt/reconciliation channel. These fields must not be treated as the same thing.

Create one accounting sub-account for each asset on each network. The same EVM address can be used across the supported EVM chains, but Ethereum USDC, Ethereum PYUSD, Arbitrum PYUSD, Polygon PYUSD, Base USDC and Base ETH remain separate ledger accounts. PYUSD is registered on Ethereum Mainnet, Arbitrum One and Polygon PoS; use the separate official token contract for each network. The Base ETH account records the native gas asset; it is not a second wallet. For ERC-20 accounts, record the exact token contract; leave the contract blank only for native coins. Migration `0047_digital_asset_custodian.sql` adds the separate custodian field and backfills legacy account rows.

### PYUSD digital-asset account SQL

Run this once in the production D1 database after migration `0047_digital_asset_custodian.sql` has been applied. It creates three separate ledger accounts for the same Sparkpay EVM wallet—one per official PYUSD network. It deliberately creates them with zero opening value; verified Paymegate receipts and SideShift debits must populate the asset ledger. Do not insert a token balance manually.

```sql
INSERT OR IGNORE INTO acctAccount
  (accountId, accountType, accountName, providerKey, custodianKey,
   assetSymbol, network, walletAddress, tokenContractAddress,
   currency, openingBalanceMyr, isSystem, isActive, notes, createdAt, updatedAt)
VALUES
  (
    'DA-PAYMEGATE-TURNKEY-PYUSD-ETHEREUM', 'DIGITAL_ASSET',
    'Paymegate / Turnkey — PYUSD (Ethereum)', 'PAYMEGATE', 'TURNKEY',
    'PYUSD', 'ETHEREUM', '0x708Ace035dC55e2558AfF6C99f49BA68FF235747',
    '0x6c3ea9036406852006290770bedfcaba0e23a0e8',
    'MYR', 0, 0, 1, 'PYUSD ERC-20, Ethereum Mainnet, 6 decimals',
    unixepoch() * 1000, unixepoch() * 1000
  ),
  (
    'DA-PAYMEGATE-TURNKEY-PYUSD-ARBITRUM', 'DIGITAL_ASSET',
    'Paymegate / Turnkey — PYUSD (Arbitrum)', 'PAYMEGATE', 'TURNKEY',
    'PYUSD', 'ARBITRUM', '0x708Ace035dC55e2558AfF6C99f49BA68FF235747',
    '0x46850ad61c2b7d64d08c9c754f45254596696984',
    'MYR', 0, 0, 1, 'PYUSD ERC-20, Arbitrum One, 6 decimals',
    unixepoch() * 1000, unixepoch() * 1000
  ),
  (
    'DA-PAYMEGATE-TURNKEY-PYUSD-POLYGON', 'DIGITAL_ASSET',
    'Paymegate / Turnkey — PYUSD (Polygon)', 'PAYMEGATE', 'TURNKEY',
    'PYUSD', 'POLYGON', '0x708Ace035dC55e2558AfF6C99f49BA68FF235747',
    '0x99af3eea856556646c98c8b9b2548fe815240750',
    'MYR', 0, 0, 1, 'PYUSD ERC-20, Polygon PoS, 6 decimals',
    unixepoch() * 1000, unixepoch() * 1000
  );
```

## 2. First-stage operation: manual wallet transfer

1. Configure Paymegate Custom EVM payout and record the exact payout wallet address.
2. Configure the SideShift credentials and affiliate ID above.
3. Run the administrator SideShift readiness check. It must report that fixed USDT/TRON settlement is available.
4. Confirm the Paymegate payout wallet has the expected source asset and same-network native gas. For native-coin sources, reserve gas from the same balance; the accounting ledger must contain matching digital-asset accounts and balances.
5. Create a MooGold reload from the administrator page. The system requests an exact fixed SideShift quote and uses MooGold's returned one-time TRON payment address. You do not need a personal TRON wallet or TRX; SideShift sends USDT directly to MooGold.
6. If restricted Turnkey signing is enabled and the exact source pair is allow-listed, the Worker submits the exact ERC-20 token or native-coin transaction automatically. Otherwise, send the exact quoted deposit asset, network, amount, and address manually from the configured wallet. Never substitute a different chain or token.
7. For a manual transfer, submit the transaction hash for verification. The service verifies the receipt against the exact SideShift shift details.
8. Allow the Worker cron to poll SideShift. Once the exact USDT/TRON settlement transfer is independently verified on-chain to the reload's unique MooGold payment address, the reload moves to `SETTLED_PENDING_CONFIRMATION`. Chain confirmation alone does not prove that MooGold has credited its internal MYR wallet.
9. The Worker automatically polls the MooGold MYR balance and compares the live balance with the snapshot taken before this reload. It accepts the delta only when it is positive and within the conservative tolerance around the fixed-quote estimate. On a match, the existing digital-asset FIFO consumption, Supplier Prepaid journal and FX variance are generated automatically; the reload becomes `COMPLETED` and queued supplier tasks are released for a fresh balance/quote check. A missing or out-of-range delta remains locked for manual review. The admin preview/confirm action remains available as a recovery path.

## 3. Optional Turnkey signing — keep disabled until independently secured

Automatic signing is OFF unless `SIDESHIFT_AUTO_TRANSFER_ENABLED=true`, `SIDESHIFT_AUTO_TRANSFER_POLICY_ACK=SIDESHIFT_DYNAMIC_RECIPIENT_RISK_ACK`, a valid Turnkey signer is present, and the operator accepts that dynamic SideShift recipients are verified by Worker code rather than a static Turnkey destination allowlist. The Worker supports allow-listed USDC/USDT ERC-20 assets on seven EVM networks, PYUSD on Ethereum Mainnet, Arbitrum One and Polygon PoS, and separately allow-listed native ETH/BNB/POL/AVAX sources. Native signing is disabled by default and has a separate allowlist.

Turnkey secrets:

- `TURNKEY_API_PUBLIC_KEY`: compressed P-256 API public key, 33-byte hex beginning `02` or `03`.
- `TURNKEY_API_PRIVATE_KEY`: matching 32-byte P-256 private key in hex.
- `TURNKEY_ORGANIZATION_ID`: Turnkey organization ID.
- `TURNKEY_SIGN_WITH`: exact wallet address to sign with; it must equal `PAYMEGATE_EVM_PAYOUT_ADDRESS`.
- `TURNKEY_API_URL`: optional HTTPS API origin; defaults to `https://api.turnkey.com`.
- `SIDESHIFT_TURNKEY_EVM_ASSETS`: JSON array of exact EVM stablecoin sources that the Worker is allowed to consider for automatic signing. This deployment has 17 registry entries: USDC and USDT on Ethereum, Base, Arbitrum One, Optimism, Polygon PoS, BNB Smart Chain and Avalanche C-Chain, plus PYUSD on Ethereum Mainnet, Arbitrum One and Polygon PoS. The following is the complete Worker allowlist configuration:
```json
[
  { "network": "ETHEREUM", "assetSymbol": "USDC", "tokenContractAddress": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
  { "network": "ETHEREUM", "assetSymbol": "USDT", "tokenContractAddress": "0xdac17f958d2ee523a2206206994597c13d831ec7" },
  { "network": "ETHEREUM", "assetSymbol": "PYUSD", "tokenContractAddress": "0x6c3ea9036406852006290770bedfcaba0e23a0e8" },
  { "network": "ARBITRUM", "assetSymbol": "PYUSD", "tokenContractAddress": "0x46850ad61c2b7d64d08c9c754f45254596696984" },
  { "network": "POLYGON", "assetSymbol": "PYUSD", "tokenContractAddress": "0x99af3eea856556646c98c8b9b2548fe815240750" },
  { "network": "BASE", "assetSymbol": "USDC", "tokenContractAddress": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
  { "network": "BASE", "assetSymbol": "USDT", "tokenContractAddress": "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2" },
  { "network": "ARBITRUM", "assetSymbol": "USDC", "tokenContractAddress": "0xaf88d065e77c8cc2239327c5edb3a432268e5831" },
  { "network": "ARBITRUM", "assetSymbol": "USDT", "tokenContractAddress": "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" },
  { "network": "OPTIMISM", "assetSymbol": "USDC", "tokenContractAddress": "0x0b2c639c533813f4aa9d7837caf62653d097ff85" },
  { "network": "OPTIMISM", "assetSymbol": "USDT", "tokenContractAddress": "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58" },
  { "network": "POLYGON", "assetSymbol": "USDC", "tokenContractAddress": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359" },
  { "network": "POLYGON", "assetSymbol": "USDT", "tokenContractAddress": "0xc2132d05d31c914a87c6611c10748aeb04b58e8f" },
  { "network": "BSC", "assetSymbol": "USDC", "tokenContractAddress": "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d" },
  { "network": "BSC", "assetSymbol": "USDT", "tokenContractAddress": "0x55d398326f99059ff775485246999027b3197955" },
  { "network": "AVALANCHE", "assetSymbol": "USDC", "tokenContractAddress": "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e" },
  { "network": "AVALANCHE", "assetSymbol": "USDT", "tokenContractAddress": "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7" }
]
```
  **Important:** this JSON only grants the Worker permission to consider these assets. It does not create or approve Turnkey policies. Do not apply the complete list until each contract has its own Active Turnkey policy, matching ERC-20 ABI, amount limit and successful no-broadcast preflight. If any pair is not configured in Turnkey, leave it out. Set `[]` to disable all stablecoin signing sources. Leaving this variable unset keeps the backward-compatible Base USDC-only default.

- `SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS`: separate JSON array for native source assets. The registry supports these seven chain-native assets:
```json
[
  { "network": "ETHEREUM", "assetSymbol": "ETH" },
  { "network": "BASE", "assetSymbol": "ETH" },
  { "network": "ARBITRUM", "assetSymbol": "ETH" },
  { "network": "OPTIMISM", "assetSymbol": "ETH" },
  { "network": "POLYGON", "assetSymbol": "POL" },
  { "network": "BSC", "assetSymbol": "BNB" },
  { "network": "AVALANCHE", "assetSymbol": "AVAX" }
]
```
  **Native signing is still disabled by default.** Add an entry only after the corresponding chain-specific native-transfer Turnkey policy has been reviewed and its no-broadcast preflight succeeds. Native transfers require a separate policy limiting wallet, chain ID, maximum `eth.tx.value`, gas and empty calldata, plus the Worker-verified dynamic SideShift recipient boundary. Keep this variable as `[]` until those controls are in place. These seven entries describe the supported registry, not blanket permission to sign.
### Turnkey policy matrix for the complete registry

If you intend to enable every registry entry, prepare **24 separate constrained signing policies**: one for each of the 17 ERC-20 token/network pairs and one for each of the 7 native-coin/network pairs. For ERC-20, upload the transfer ABI against the exact token contract and create a policy that binds the API-only user, wallet, chain ID, token contract, `transfer` selector and a maximum `amount`. For native coins, create a separate policy bound to the API-only user, wallet, chain ID, maximum `eth.tx.value`, gas ceiling and empty calldata.

| Network | EVM Chain ID | Stablecoin decimals | Native asset |
|---|---:|---|---|
| Ethereum | 1 | USDC 6 / USDT 6 / PYUSD 6 | ETH |
| Base | 8453 | USDC 6 / USDT 6 | ETH |
| Arbitrum One | 42161 | USDC 6 / USDT 6 / PYUSD 6 | ETH |
| Optimism | 10 | USDC 6 / USDT 6 | ETH |
| Polygon PoS | 137 | USDC 6 / USDT 6 / PYUSD 6 | POL |
| BNB Smart Chain | 56 | 18 / 18 | BNB |
| Avalanche C-Chain | 43114 | 6 / 6 | AVAX |

For a 500-token ERC-20 example cap, the ABI-decoded `amount` condition uses `500000000` for a 6-decimal token, and `500000000000000000000` for an 18-decimal token. These are examples, not recommended business limits; choose a maximum that is no higher than your approved per-reload risk. Native-coin limits are denominated in wei and must be chosen separately for each chain and coin.

Do not make one generic ALLOW policy for every EVM chain or every contract. The Turnkey evaluator checks all applicable policies; remove or narrow any older broad ALLOW policy that could override the restrictions you intend. The Worker allowlist and the Turnkey policies are two independent gates, and both must permit the exact asset before automatic signing can proceed.

- Route selection: SideShift fixed-quote deposit amounts are compared by estimated USD value, not by raw token quantity. USDC/USDT/PYUSD are estimated at USD 1 per unit; native assets use the live Binance spot ticker for their chain's native asset. If a native-asset price cannot be retrieved, that candidate is excluded from automatic selection. This is a route-ranking estimate, not a guarantee of the lowest effective MYR cost.

Before enabling, create a dedicated Turnkey wallet and restricted API identity. Turnkey's current EVM policy parser exposes the transaction sender, recipient, native value, chain ID, gas fields and calldata. When a matching Smart Contract Interface (ABI) is uploaded for an ERC-20 token contract, it also exposes the function name/signature and named arguments such as the transfer recipient and token amount. These are useful independent limits and should be used.

For every stablecoin contract you intend to automate, add a Smart Contract Interface in Turnkey → Security → Smart Contract Interfaces for that exact token contract on that chain. The interface can use this minimal ERC-20 ABI (the input names become the names referenced in policy conditions):
```json
[
  {
    "type": "function",
    "name": "transfer",
    "inputs": [
      { "name": "to", "type": "address" },
      { "name": "amount", "type": "uint256" }
    ],
    "outputs": [{ "name": "", "type": "bool" }],
    "stateMutability": "nonpayable"
  }
]
```
Create a policy for the exact API identity, signing wallet, EVM chain ID and token contract, and require the ERC-20 `transfer` function/signature plus a conservative maximum `amount`. Example only: if the uploaded interface above is used for Base USDC, the policy JSON could be:
```json
{
  "policyName": "Sparkpay Base USDC bounded SideShift transfer",
  "effect": "EFFECT_ALLOW",
  "consensus": "approvers.any(user, user.id == '<TURNKEY_API_USER_ID>')",
  "condition": "activity.type == 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2' && eth.tx.from == '0x708Ace035dC55e2558AfF6C99f49BA68FF235747' && eth.tx.chain_id == 8453 && eth.tx.to == '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' && eth.tx.function_name == 'transfer' && eth.tx.function_signature == '0xa9059cbb' && eth.tx.contract_call_args['amount'] <= 500000000",
  "notes": "Only the designated API user may sign Base USDC transfers, capped at 500 USDC."
}
```
Replace `<TURNKEY_API_USER_ID>` with the exact Turnkey API-only user ID. The example caps the token amount at 500 USDC (6 decimals); choose a lower operational cap if appropriate and use the correct base-unit cap for each token's decimals. The policy can also compare `eth.tx.contract_call_args['to']` to a fixed recipient or static recipient allowlist. For native transfers, use a separate policy restricted to the wallet, chain ID, a maximum `eth.tx.value`, an acceptable gas ceiling, and empty calldata (`eth.tx.data == '0x'`).

Turnkey evaluates all applicable policies: any applicable DENY wins, and otherwise at least one applicable ALLOW is required. Review the two existing Active policies in the Sparkpay organization to ensure that neither is a broader signing ALLOW that would bypass the intended contract/chain/amount restrictions. Do not assume that adding one constrained ALLOW makes a previously broad ALLOW restrictive.

### Exact PYUSD ABI and Turnkey policies

Paxos lists official PYUSD contracts on Ethereum Mainnet (`0x6c3ea9036406852006290770bedfcaba0e23a0e8`), Arbitrum One (`0x46850ad61c2b7d64d08c9c754f45254596696984`) and Polygon PoS (`0x99af3eea856556646c98c8b9b2548fe815240750`). PYUSD uses 6 decimals on these EVM networks. Upload this same minimal ABI in Turnkey → Security → Smart Contract Interfaces separately for each exact chain/contract pair:

```json
[
  {
    "type": "function",
    "name": "transfer",
    "inputs": [
      { "name": "to", "type": "address" },
      { "name": "amount", "type": "uint256" }
    ],
    "outputs": [{ "name": "", "type": "bool" }],
    "stateMutability": "nonpayable"
  }
]
```

Use a separate policy for each of the three networks. The following conditions use the Sparkpay API-only user, wallet, ERC-20 `transfer` selector, six-decimal amount cap, and one exact contract/chain pair. Each cap is 500 PYUSD (`500000000` base units); lower it to match or sit below the approved per-reload limit.

**Ethereum Mainnet — chain ID 1**
```json
{
  "policyName": "Sparkpay Ethereum PYUSD bounded SideShift transfer",
  "effect": "EFFECT_ALLOW",
  "consensus": "approvers.any(user, user.id == '546e78e0-a9d2-4c5b-9996-b74bb87a5bab')",
  "condition": "activity.type == 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2' && eth.tx.from == '0x708Ace035dC55e2558AfF6C99f49BA68FF235747' && eth.tx.chain_id == 1 && eth.tx.to == '0x6c3ea9036406852006290770bedfcaba0e23a0e8' && eth.tx.function_name == 'transfer' && eth.tx.function_signature == '0xa9059cbb' && eth.tx.contract_call_args['amount'] <= 500000000",
  "notes": "Only the Sparkpay API-only user may sign Ethereum PYUSD transfers from the designated wallet, capped at 500 PYUSD."
}
```

**Arbitrum One — chain ID 42161**
```json
{
  "policyName": "Sparkpay Arbitrum PYUSD bounded SideShift transfer",
  "effect": "EFFECT_ALLOW",
  "consensus": "approvers.any(user, user.id == '546e78e0-a9d2-4c5b-9996-b74bb87a5bab')",
  "condition": "activity.type == 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2' && eth.tx.from == '0x708Ace035dC55e2558AfF6C99f49BA68FF235747' && eth.tx.chain_id == 42161 && eth.tx.to == '0x46850ad61c2b7d64d08c9c754f45254596696984' && eth.tx.function_name == 'transfer' && eth.tx.function_signature == '0xa9059cbb' && eth.tx.contract_call_args['amount'] <= 500000000",
  "notes": "Only the Sparkpay API-only user may sign Arbitrum PYUSD transfers from the designated wallet, capped at 500 PYUSD."
}
```

**Polygon PoS — chain ID 137**
```json
{
  "policyName": "Sparkpay Polygon PYUSD bounded SideShift transfer",
  "effect": "EFFECT_ALLOW",
  "consensus": "approvers.any(user, user.id == '546e78e0-a9d2-4c5b-9996-b74bb87a5bab')",
  "condition": "activity.type == 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2' && eth.tx.from == '0x708Ace035dC55e2558AfF6C99f49BA68FF235747' && eth.tx.chain_id == 137 && eth.tx.to == '0x99af3eea856556646c98c8b9b2548fe815240750' && eth.tx.function_name == 'transfer' && eth.tx.function_signature == '0xa9059cbb' && eth.tx.contract_call_args['amount'] <= 500000000",
  "notes": "Only the Sparkpay API-only user may sign Polygon PYUSD transfers from the designated wallet, capped at 500 PYUSD."
}
```

The `consensus` user ID is the Sparkpay API-only user configured for this wallet. Each policy is bound to one chain and one official token contract; do not combine these into a generic cross-chain ALLOW. The policy does not pin the dynamic SideShift recipient; the Worker checks that recipient against the live fixed shift before signing. Do not add a broad ALLOW policy as a workaround. An existing unconditional ALLOW would defeat the purpose of these narrower policies.

**SideShift availability is a separate gate:** before enabling each source, the Worker reads SideShift `GET /api/v2/coins` and requires the matching PYUSD network, exact contract address, 6 decimals, and a route that supports the current fixed-quote workflow. If SideShift does not list the exact token/network or marks the deposit as variable-only/offline, the Worker must refuse this fixed route; it does not infer support from the token symbol alone. No live PYUSD SideShift quote has been proven by this configuration change.

Important limitation for this integration: SideShift generates a new, per-reload deposit address, so a static Turnkey policy cannot know the next exact recipient before the quote exists. The current Worker therefore verifies the exact dynamic destination and quoted amount against the live fixed-shift details before signing. Turnkey can still independently enforce the token contract/chain/function and maximum amount (after ABI upload), or the native chain/maximum value/empty calldata. The acknowledgement flag accepts only the remaining dynamic-recipient trust boundary; it does not create, inspect, or enforce Turnkey policies. The Worker allowlists do not create or inspect Smart Contract Interfaces or policies, and adding an asset to a Worker allowlist without its matching Turnkey policy is insufficient. If you need Turnkey to independently pin every exact destination with no Worker-level dynamic-recipient trust, automatic signing must remain disabled unless a separately approved per-quote policy workflow is deployed. Never place a MetaMask seed phrase or private key in Worker secrets.

Additional guard:

- `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR` must be configured to a conservative positive MYR ceiling. The implementation rejects an estimated gas fee above this limit.
- The code supports allow-listed USDC/USDT on Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Smart Chain and Avalanche, plus PYUSD on Ethereum, Arbitrum and Polygon. The stablecoin default still enables Base USDC only. Native ETH/BNB/POL/AVAX can also be selected as a source, but automatic sending is disabled until the separate native allowlist, matching Turnkey policy and individual preflight are completed.
- Do not enable signing until every configured Turnkey policy has passed its no-broadcast preflight and a low-value end-to-end test has passed. A definitive HTTP 4xx from Turnkey's initial `submit/sign_transaction` request (including quota-exhausted HTTP 429) is recorded as `REJECTED`: no transaction is broadcast, and the scheduler does not retry that attempted signing request. Resolve the Turnkey account/policy/quota issue before creating a fresh reload or use the documented manual-transfer path. A transport timeout, server error, activity-query failure, or any failure after `eth_sendRawTransaction` begins is treated as outcome-unknown; inspect Turnkey activity and the source wallet/chain before any retry. Never reset an attempted reload to `MANUAL_REQUIRED` to force another signature. After a definitive rejection, automatic top-ups remain paused until an administrator reviews the issue and saves the MooGold auto-reload policy again after the rejected signing attempt. Any still-active fixed shift remains locked until SideShift reports its terminal status; this prevents Cron from creating another unfundable supplier reload every cooldown period.

## 4. Cron and reconciliation

The Worker cron is configured in `wrangler.jsonc` to run once per minute. It polls active SideShift shifts, checks wallet-transfer receipts, and verifies the TRON settlement transaction. The opt-in MooGold balance policy is evaluated every five minutes after supplier balance checks. Keep the cron enabled for status reconciliation and automatic replenishment.

Do not treat a balance increase alone as proof of a specific reload. MooGold's current public balance endpoint does not provide a reload-specific receipt; concurrent orders, other top-ups, and manual adjustments can change the balance. The Worker verifies SideShift's settlement hash against TronGrid's confirmed TRC-20 history, exact USDT contract, exact amount and unique MooGold address, then polls MooGold's MYR balance. It compares the before/after delta with the fixed-quote estimate using a tolerance of the greater of RM2 or 5%. Only a matching delta triggers the existing FIFO source-asset consumption and Supplier Prepaid journal. If the balance is not yet visible or the delta is outside tolerance, the reload stays locked for manual review. Supplier orders remain queued until the balance delta is reconciled, but they do not wait for a separate accounting approval.

## 5. Opt-in automatic MooGold replenishment

The admin page now includes a MooGold automatic replenishment policy. It is OFF by default. To enable it, first configure `SIDESHIFT_AUTOMATION_USER_IP`, `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR`, Turnkey API credentials, the dedicated Turnkey wallet matching the Paymegate EVM payout address, and the restricted Turnkey policy described above. Exactly one enabled MooGold supplier account with MYR balance currency is required. The save action requires step-up authentication and refuses to enable the policy if signing readiness or the current BNM rate check fails.

Configure these limits in Accounting → Digital Assets → MooGold automatic replenishment:

- Minimum MYR balance: trigger threshold.
- Target MYR balance: desired balance after replenishment.
- Maximum single reload (MYR): per-reload budget cap.
- Maximum daily budget (MYR): Malaysia-local daily cap; it must be at least the single-reload cap.
- Cooldown (minutes): minimum time between claims.
- MYR / USDT maximum rate: a ceiling above the current BNM USD/MYR rate. The system rounds USDT down against this ceiling, so it may underfill the target rather than exceed the approved MYR cap. If the live BNM rate rises above the ceiling, the scheduler skips the reload.

For paid-order-triggered replenishment, the planner deliberately avoids funding only the exact current order cost. Its desired post-reload balance is the higher of the configured target balance and the current order's required supplier balance plus the configured minimum-balance buffer. The single-reload and daily caps still apply: if they cannot fund the whole buffer, the system may use the remaining permitted amount, but it will not create a partial reload that leaves the paid order underfunded. This lets the next small order use the remaining MooGold balance without another immediate conversion, while keeping the refill bounded.

The scheduler evaluates the policy every five minutes. It will not create a reload if there is an active reload/claim, the cooldown is active, the daily budget is exhausted, the MooGold balance cannot be read in MYR, more than one enabled MooGold account exists, the EVM source asset or same-network native gas reserve is insufficient, SideShift fixed routing is unavailable, the configured gas-fee ceiling is missing, or Turnkey is not ready. Native source quotes are capped at the lesser of the live on-chain and ledger balances after a conservative gas reserve. Daily budget accounting includes same-day manual reloads as well as automatic claims. Manual and automatic creation both acquire the same atomic per-supplier claim before creating the MooGold dynamic address, preventing a manual admin click and the scheduled policy from racing into two simultaneous reloads. The automatic claim also rechecks that the exact policy version remains enabled inside the D1 statement.

After the exact TRON USDT transfer is confirmed, the reload is marked `SETTLED_PENDING_CONFIRMATION`. The Worker automatically polls MooGold's MYR balance and compares the before/after delta with the expected fixed-quote credit. A positive delta within the greater of RM2 or 5% tolerance triggers FIFO asset consumption, the Supplier Prepaid journal, and `COMPLETED`; this releases queued supplier tasks. A missing or mismatched delta remains pending for manual preview/confirmation. This cautious reconciliation is required because MooGold does not expose a reload-specific credit receipt.
\n
### Order-triggered replenishment when MooGold is short

The current order flow can defer a MooGold MYR wallet shortage only for a **Paymegate** checkout, and only when all of these conditions hold:

- The selected customer payment provider is Paymegate. HitPay/FPX, bank transfers, manual orders and other gateways do not use this EVM funding route and continue to require the normal supplier wallet balance.
- The supplier account and live supplier balance are both MYR.
- The supplier is MooGold (this does not apply to ACG or other suppliers).
- A saved MooGold auto-reload policy is enabled by an administrator and has a valid actor.
- The configured target balance can cover the order cost plus the configured supplier reserve.
- The single-reload and daily policy caps can cover the calculated shortfall, including the minimum one-USDT SideShift transfer size.
- The live SKU remains active/in stock and the live quote remains within the binding and supplier-account cost limits.

A qualifying order may be created and paid while MooGold's wallet is short. After verified positive customer payment, the supplier task attempts the MooGold purchase. If the live MYR balance is still insufficient, the task is held as pending and asks the automatic SideShift replenishment service to fund the required balance. It is retried only after the reload flow has had time to settle; the supplier API order is not submitted until a fresh MooGold balance and quote pass the ordinary checks. A zero-value order does not authorize an automatic top-up.

This is not a guarantee of immediate delivery or a general credit facility. The daily remaining budget, cooldown, existing reload/claim locks, live FX ceiling, minimum transfer size, EVM source balance, network Gas, Turnkey policy/readiness, SideShift fixed route, TRON confirmation and MooGold account availability are rechecked when the reload is attempted. The checkout check only verifies the saved policy's per-order capacity; it does not reserve today's remaining reload budget for unpaid orders. If a daily cap is consumed by another reload, multiple orders are waiting, or any runtime check fails, the paid order remains pending for retry/review rather than being marked delivered. Operators must monitor pending supplier orders and refund/escalate if they cannot be fulfilled.

The order-triggered planner may top up to the configured target balance, not just the exact shortfall, while remaining inside the single and daily MYR caps. Once the SideShift/TRON payment is settled, the order remains pending until the Worker confirms the actual MooGold MYR balance increase and generates the Supplier Prepaid journal. The pending-reload lock prevents supplier API orders from consuming that balance before reconciliation. Accounting records are generated automatically through the existing FIFO and Supplier Prepaid logic; no separate accounting approval blocks fulfilment.

**Zero MooGold prepayment does not mean zero working capital.** The dedicated EVM wallet must already contain an allow-listed asset and its same-network native Gas reserve (or a sufficiently funded native source). MYR bank/HitPay proceeds are not automatically converted into EVM assets by this feature. A customer payment is not spendable as USDC until that separate conversion/settlement actually occurs.

## 6. Production go-live checklist

- Apply the repository's D1 migrations before deploying the Worker code. From the repository root, run `bun run db:migrate:remote`, then `bun run build`, then `bunx wrangler deploy`. Do not run the remote seed script just to deploy this feature; migration 0045 does not require seeding.
- Configure and verify the Paymegate receiving wallet and SideShift credentials.
- Confirm the correct supplier account is enabled and is a MooGold account with MYR wallet currency.
- Confirm each enabled token balance and its same-network native gas reserve belong to the configured payout wallet. For native sources, confirm the same native asset account holds both the quoted amount and a remaining gas reserve.
- Run readiness, then a low-value manual Base USDC transfer first; verify the EVM receipt, SideShift shift, TRON settlement, MooGold account history, and accounting journals independently. Do not treat the Turnkey policy approval event as proof that a live signature and broadcast test passed.
- Review gateway settlement statements and reconcile the automatically posted Paymegate deduction. The journal uses one consolidated, unclassified settlement-fee/variance amount; it does not claim to split platform, provider, network and conversion components. Reclassify it if the provider statement shows a different treatment.
- Keep automatic signing disabled until Turnkey policies and all operational limits have been reviewed and tested.
- Do not merge or deploy this draft pull request as a substitute for production verification.

## Current limitations

- Automatic replenishment is opt-in and requires the owner to provision Turnkey, matching restricted policies for each enabled EVM network/token pair and native network, the `SIDESHIFT_TURNKEY_EVM_ASSETS` and `SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS` allowlists, `SIDESHIFT_AUTOMATION_USER_IP`, and a positive `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR`. A MetaMask address by itself cannot sign from the Worker.
- MooGold's balance endpoint is not a reload-specific credit receipt. Chain verification confirms payment to the unique MooGold reload address but does not itself post Supplier Prepaid. The Worker must also confirm the visible MYR balance increase against the pre-reload snapshot. A matching delta automatically posts the existing FIFO/Supplier Prepaid entries and releases pending supplier orders; exceptions require admin review.
- Turnkey credentials and policies must be provisioned by the account owner; code configuration alone is not sufficient.
- No real-money end-to-end production transaction is implied by passing automated tests.

## 7. Per-network EVM gas treasury (reserve foundation)

The seven supported EVM networks require independent native-gas balances. ETH on Ethereum cannot pay Base, Arbitrum or Optimism gas; each network has its own balance and ledger account.

Migration `0049_sideshift_gas_reserve_policy.sql` creates seven zero-opening-balance digital-asset ledger accounts for the configured Turnkey wallet:

| Network | Gas asset | Ledger account |
|---|---|---|
| Ethereum | ETH | `GAS-ETH-ETHEREUM` |
| Base | ETH | `GAS-ETH-BASE` |
| Arbitrum | ETH | `GAS-ETH-ARBITRUM` |
| Optimism | ETH | `GAS-ETH-OPTIMISM` |
| Polygon | POL | `GAS-POL-POLYGON` |
| BSC | BNB | `GAS-BNB-BSC` |
| Avalanche | AVAX | `GAS-AVAX-AVALANCHE` |

The migration does not invent or seed wallet balances. Reconcile actual on-chain deposits into these accounts before using them. It also creates one disabled-by-default `sideShiftGasReservePolicy` row space per network (policies are inserted by the administrator workflow).

The pure gas-reserve planner uses the lesser of on-chain and ledger balances, preserves the minimum reserve, targets a configured reserve quantity, and obeys per-top-up and daily MYR caps, cooldown, and active-top-up locks. It fails closed when price, budget, decimal values, or policy inputs are invalid.

**Important deployment boundary:** this migration and planner establish the accounting and policy foundation; they do not by themselves create a SideShift gas-top-up quote, sign/broadcast a gas conversion, or reconcile a gas-top-up receipt. Do not enable an automatic gas-top-up policy or assume automatic gas replenishment is live until the dedicated gas-treasury execution/reconciliation worker, admin controls, per-network Turnkey policies and end-to-end tests are implemented. Keep the existing automatic EVM transfer switch disabled while that work remains outstanding.

For the approved automatic refill design, the future worker must:
1. Select only a configured, verified USDC/USDT/PYUSD source account on the same network (or a separately approved source network with an explicit bridge route).
2. Create a SideShift fixed quote whose settlement asset/network is the native Gas asset/network for that reserve.
3. Bind the quote to the exact gas-wallet destination address, source asset account, amount, expiry and network.
4. Sign only the source-asset transfer using the existing per-token Turnkey constraints; native source assets must retain their own gas reserve.
5. Verify the source-chain transaction and SideShift settlement transaction independently, then verify the native balance increase on the destination chain.
6. Post the source-asset disposal, conversion fee/FX result, native-asset receipt and gas-reserve ledger movement idempotently. A gas refill must never create a MooGold Supplier Prepayment journal.
7. Keep the network paused on unknown broadcast outcomes, chain/ledger mismatch, expired quote, unavailable fixed route, or missing gas price. Never automatically repeat an ambiguous signature or broadcast.


The transfer guard also requires `SIDESHIFT_EVM_GAS_RESERVES`, a JSON object mapping each enabled EVM network to its minimum native reserve quantity (18-decimal native units), for example:

```json
{
  "ETHEREUM": "<operator-approved ETH reserve>",
  "BASE": "<operator-approved ETH reserve>",
  "ARBITRUM": "<operator-approved ETH reserve>",
  "OPTIMISM": "<operator-approved ETH reserve>",
  "POLYGON": "<operator-approved POL reserve>",
  "BSC": "<operator-approved BNB reserve>",
  "AVALANCHE": "<operator-approved AVAX reserve>"
}
```

Do not copy the placeholders literally. The operator must choose each value from measured gas estimates, expected transaction frequency and an MYR risk budget. For ERC-20 source transfers, the code requires both the on-chain and ledger Gas balances to cover the estimated current transaction fee **plus** the configured reserve. For native-coin source transfers, the spendable quote quantity is reduced by both the estimated current transaction fee and the configured reserve. Missing or malformed reserve configuration blocks automatic funding.


## EVM Gas Treasury lifecycle storage (migration 0050)

Migration 0050 adds `sideShiftGasTopup`, a durable state/audit record for a future native-gas refill. It binds one refill attempt to:
- one EVM network and native gas ledger account;
- one allow-listed stablecoin source account and exact token contract;
- the exact source amount, expected native output, and MYR cost ceiling;
- SideShift quote/shift identifiers, destination deposit address, expiry and settlement hash;
- source-chain transaction hash/nonce/block, before/after destination balances, and observed native amount;
- an idempotency key and explicit state, including `PAUSED_MANUAL_REVIEW`.

The migration does not start a worker, create a quote, sign a transfer, or enable automatic top-ups. Do not manually insert `COMPLETED` rows or treat a SideShift status alone as proof of native-coin receipt. The future worker must only mark completion after source transaction confirmation, SideShift settlement confirmation, observed destination balance delta, and an idempotent digital-asset ledger event all reconcile.


## 7. EVM native-gas reserve automation (separate from MooGold reload)

The gas reserve scanner runs every five minutes for rows in `sideShiftGasReservePolicy` where `enabled=1`. It compares the native-coin balance on-chain with the matching Turnkey ledger account and uses the lower balance. It also checks configured stablecoin balances on-chain and in the ledger, excluding any source or native-gas account held by the shared SideShift account lock.

The scanner can create a persisted `PLANNED` intent, request a fixed SideShift quote/shift, and bind the quote only when all of the following independent gates are satisfied:

- `SIDESHIFT_AUTO_TRANSFER_ENABLED=true` and `SIDESHIFT_AUTO_TRANSFER_POLICY_ACK=SIDESHIFT_DYNAMIC_RECIPIENT_RISK_ACK`.
- `SIDESHIFT_GAS_AUTO_CREATE_ENABLED=true`.
- `SIDESHIFT_GAS_SIGNER_PREFLIGHT_ACK=TURNKEY_ALL_NETWORK_SIGNER_PREFLIGHT_PASSED`. Set this only after the admin page reports every configured stablecoin source signer passed within the last 24 hours. The backend independently checks the persisted audit results as well as this operator acknowledgement; setting the variable alone cannot bypass a failed or stale preflight.
- `SIDESHIFT_AUTOMATION_USER_IP` is a public IP address.
- `SIDESHIFT_EVM_GAS_RESERVES` contains a positive native-gas reserve for every configured EVM network.
- `SIDESHIFT_AUTO_MAX_GAS_FEE_MYR` is a positive MYR limit.
- An enabled `sideShiftGasReservePolicy` row exists for the network, and a configured stablecoin source account has both chain and ledger balance.

**Keep all three automation gates off until the Turnkey quota/signing issue is resolved and every relevant policy is reviewed.** The production `wrangler.jsonc` deliberately sets `SIDESHIFT_AUTO_TRANSFER_ENABLED=false` and `SIDESHIFT_GAS_AUTO_CREATE_ENABLED=false`. Do not set the signer-preflight acknowledgement while Turnkey reports an organization quota error.

The seven policy network keys and native assets are:

| Network key | Native gas asset |
| --- | --- |
| `ETHEREUM` | ETH |
| `BASE` | ETH |
| `ARBITRUM` | ETH |
| `OPTIMISM` | ETH |
| `POLYGON` | POL |
| `BSC` | BNB |
| `AVALANCHE` | AVAX |

Each policy row must be deliberately configured with `minimumReserveQuantity`, `targetReserveQuantity`, `maxTopupMyrMinor`, `maxDailyTopupMyrMinor`, `cooldownMinutes`, and `maximumGasFeeMyr`. The minimum and target are native-coin quantities, not MYR. Do not copy one chain's gas thresholds to another chain without checking current fees and expected transaction volume.

Only stablecoins listed in `SIDESHIFT_TURNKEY_EVM_ASSETS` are considered as sources. Current production configuration lists the supported USDC/USDT assets and PYUSD on Ethereum, Arbitrum and Polygon. The scanner ranks funded sources USDC, then USDT, then PYUSD; the final signing path rechecks both ledger and live chain balances. Missing ledger accounts are skipped, not auto-created or assigned fabricated opening balances.

A task is first persisted as `PLANNED` before requesting a remote shift. If quote creation or persistence is ambiguous, it is moved to `PAUSED_MANUAL_REVIEW`; the scheduler does not create a second shift. An unbound `PLANNED` task that remains stale is also paused for manual SideShift inspection. A successfully bound quote enters `QUOTED`; actual transfer signing remains separately gated and the source/native-gas account lock is held until end-to-end reconciliation.


The per-network policies are managed in the admin menu **供应商 → EVM Gas 储备**. Saving a policy requires administrator step-up authentication. The page also provides an explicit read-only scan and displays the recent top-up lifecycle. The preview button never creates quotes or shifts, even if production auto-create flags are enabled. A policy can be configured while automation gates remain off; this is the recommended setup sequence.

The **稳定币 Turnkey 签名预检** panel tests only one USDC/USDT/PYUSD asset per click. A Turnkey/API 429 result automatically blocks further tests for one hour; other failures have a shorter cooldown. This avoids a burst of repeated signer requests when the organization quota is exhausted. Native-coin signer preflights are not required for this stablecoin-funded gas top-up flow.
