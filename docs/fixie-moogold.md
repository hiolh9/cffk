# MooGold API via Fly.io Singapore relay

CFFK routes production MooGold requests through a Node.js relay in Fly.io region `sin`. The relay uses the fixed official origin `https://moogold.com`, an allowlisted API path and HMAC-authenticated Worker-to-relay requests. No Axios proxy, Cloudflare Socket CONNECT, Rustls WASM or direct-network fallback is used.

See [infra/moogold-relay/README.md](../infra/moogold-relay/README.md) for provisioning, static egress-IP allowlisting, secrets and verification.

Worker Secrets: `MOOGOLD_RELAY_URL=https://<fly-app>.fly.dev/relay` and `MOOGOLD_RELAY_SECRET=<same random secret as Fly RELAY_SECRET>`. Remove old Fixie secret after the Fly egress IPv4 is allowlisted.

Missing relay configuration fails closed. The relay never retries an upstream POST or follows redirects. A Create Order timeout remains uncertain; use existing Partner Order ID reconciliation and never submit a duplicate order. Order creation, reconciliation, fulfilment states and automatic-fulfilment settings are unchanged.
