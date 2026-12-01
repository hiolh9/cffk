# CFFK MooGold Relay (Fly.io)

Node.js relay in Fly.io region `sin` with fixed egress IPv4. It is not a generic proxy: upstream is hard-coded to `https://moogold.com`; only signed POSTs for `product/*`, `order/*`, and `user/*` API paths are accepted.

## Security
- Worker-to-relay traffic is HTTPS only.
- HMAC-SHA256 signs timestamp, one-time nonce, exact API path and SHA-256 body digest.
- Stale signatures and replayed nonces are rejected. Nonce state is in memory: keep one Machine running; do not scale horizontally without shared replay storage.
- No caller-supplied hostname or URL is accepted; redirects are not followed and upstream POSTs are never retried.
- Only MooGold Authorization, auth, timestamp and Content-Type headers are forwarded.
- The relay handles MooGold credentials in memory. Treat the Fly app and secrets as production infrastructure.

## Fly setup
1. Install flyctl and run `fly auth login`.
2. Change the `app` name in `fly.toml` to a globally unique name.
3. From this directory run `fly launch --no-deploy --region sin`; keep this Fly configuration.
4. Generate a secret: `openssl rand -hex 32`.
5. Set it only as a Fly secret: `fly secrets set RELAY_SECRET='<generated-secret>' -a <app>`.
6. Deploy: `fly deploy -a <app>`.
7. Allocate and list app-scoped Singapore egress IP:
   ```sh
   fly ips allocate-egress -r sin -a <app>
   fly ips list -a <app>
   ```
   Confirm it is an egress IPv4 in region sin, not public ingress. Check current Fly billing; static egress IPs may be billed.
8. Ask MooGold to allowlist that exact egress IPv4 for your Partner ID.
9. Verify `curl -fsS https://<app>.fly.dev/health` returns `ok`.

## Cloudflare secrets
Set both as Worker Secrets: `MOOGOLD_RELAY_URL=https://<app>.fly.dev/relay` and `MOOGOLD_RELAY_SECRET=<same value as Fly RELAY_SECRET>`. Or use `wrangler secret put MOOGOLD_RELAY_URL` and `wrangler secret put MOOGOLD_RELAY_SECRET`. Deploy CFFK after both exist, then remove old `FIXIE_URL`.

## Safe verification
1. Keep automatic fulfilment disabled.
2. Verify Fly health and MooGold allowlist confirmation.
3. Run CFFK admin **Test Connection** once; it only reads wallet balance.
4. Confirm balance matches. Never log request bodies, Basic Auth, supplier signatures or secrets.
5. Only after balance succeeds consider fulfilment. A Create Order timeout remains uncertain: reconcile with existing Partner Order ID and never blindly resubmit.

Keep one Machine running, monitor health/volume/memory, and rotate the shared secret on Fly and Cloudflare together. Missing config or relay failure is fail-closed; there is no direct Cloudflare egress fallback.
