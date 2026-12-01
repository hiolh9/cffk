# CFFK MooGold Relay (Fly/Fixie legacy and GCP direct IPv6)

The relay supports two explicit outbound modes:

- `EGRESS_MODE=fixie` (default): legacy Fly.io + Fixie HTTPS proxy.
- `EGRESS_MODE=direct-ipv6`: direct MooGold HTTPS requests over IPv6, intended for a GCP VM with working external IPv6 connectivity.

The direct mode uses an Undici `Agent({ connect: { family: 6 } })`. It does not fall back to IPv4 or Fixie. If IPv6 DNS/routing/TLS fails, the upstream request fails closed and returns a gateway error. Do not enable it until MooGold has allowlisted the VM's static external IPv6 address.

## Request path

Legacy:
`Cloudflare Worker -> Fly.io relay -> Fixie HTTPS proxy -> MooGold`

GCP:
`Cloudflare Worker -> HTTPS (AAAA) -> GCP VM / Caddy -> localhost Node relay -> MooGold over IPv6`

## Security

- Worker-to-relay traffic remains HTTPS only.
- HMAC-SHA256 signs timestamp, one-time nonce, exact API path and SHA-256 body digest.
- Stale signatures and replayed nonces are rejected. Nonce state is in memory: run exactly one relay instance; do not scale horizontally without shared replay storage.
- No caller-supplied hostname or URL is accepted; redirects are not followed and upstream POSTs are never retried.
- Only MooGold Authorization, auth, timestamp and Content-Type headers are forwarded.
- The relay only accesses its fixed MooGold origin and signed API path allowlist; it is not an open proxy.
- In GCP, bind the Node relay to `127.0.0.1` and put Caddy in front for TLS. Never expose port 8080 publicly.

## GCP deployment

See [gcp/README.md](./gcp/README.md) for VM, IPv6, firewall, Caddy, systemd and cutover instructions.

Required GCP relay environment:
- `EGRESS_MODE=direct-ipv6`
- `HOST=127.0.0.1`
- `PORT=8080`
- `RELAY_SECRET=<same 32+ byte secret configured in the Cloudflare Worker>`
- `FIXIE_URL` must be absent

Do not put secrets in source control, instance metadata visible to broad audiences, shell history, or logs.

## Legacy Fly.io + Fixie setup

For the old deployment, leave `EGRESS_MODE` unset (defaults to `fixie`) and configure:
- `RELAY_SECRET`
- `FIXIE_URL` (HTTPS proxy URL on port 443)

The relay refuses to start if Fixie is missing or invalid. Direct IPv6 is never selected implicitly.

## Safe verification and cutover

1. Keep the existing Fly/Fixie relay running.
2. Deploy GCP with a new static external IPv6 address and ask MooGold to allowlist that exact address.
3. Verify the GCP `/health` endpoint over HTTPS.
4. Run CFFK admin **Test Connection** once. Confirm the balance response is correct and the GCP logs show `moogold_upstream_response` with the expected upstream status.
5. Confirm the relay's external IPv6 is the source address observed by MooGold (ask their support if they can confirm).
6. Only then change Cloudflare Worker `MOOGOLD_RELAY_URL` to the GCP HTTPS URL. Keep `MOOGOLD_RELAY_SECRET` unchanged.
7. Run a controlled read-only balance check again. Do not test Create Order until balance works.
8. Keep Fly/Fixie available for rollback. Remove them only after a stable observation period and successful fulfilment reconciliation.

A Create Order timeout is uncertain: reconcile using the existing Partner Order ID; never blindly resubmit.
