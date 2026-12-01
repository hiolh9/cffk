# CFFK MooGold Relay (Fly.io + Fixie)

The request path is:

`Cloudflare Worker -> Fly.io Node.js relay -> Fixie HTTPS proxy (port 443) -> https://moogold.com`

Fly.io is only the authenticated relay host. It does **not** need a Static Egress IP. MooGold should continue allowlisting your existing Fixie static IP.

## How outbound proxying works

- The relay uses the `FIXIE_URL` environment secret on Fly.io.
- `FIXIE_URL` must be a standard `https://...` Proxy URL using port 443 (an omitted port means HTTPS default 443).
- The relay uses Undici `ProxyAgent` and Undici `fetch`. For an HTTPS destination it establishes TLS to the HTTPS proxy, sends CONNECT, then establishes the MooGold TLS connection through that tunnel.
- The ProxyAgent is created once per Machine and reused. Proxy credentials are never logged or returned.
- If `FIXIE_URL` is missing or invalid, the relay refuses to start. It never silently falls back to Fly direct egress.
- The relay only proxies its fixed MooGold origin and the signed API path allowlist. It is not an open proxy.

## Security

- Worker-to-relay traffic is HTTPS only.
- HMAC-SHA256 signs timestamp, one-time nonce, exact API path and SHA-256 body digest.
- Stale signatures and replayed nonces are rejected. Nonce state is in memory: keep one Machine running; do not scale horizontally without shared replay storage.
- No caller-supplied hostname or URL is accepted; redirects are not followed and upstream POSTs are never retried.
- Only MooGold Authorization, auth, timestamp and Content-Type headers are forwarded.
- The relay and Fixie proxy can handle MooGold credentials/request data in memory. Protect both Fly secrets and Fixie account credentials.

## Fly setup

1. Install flyctl, run `fly auth login`, and change the `app` name in `fly.toml` if needed.
2. Generate the relay shared secret locally: `openssl rand -hex 32`.
3. Set the relay HMAC secret and Fixie Proxy URL as Fly secrets. Avoid pasting credentials into source control or logs. For example:
   ```sh
   fly secrets set RELAY_SECRET='<generated-relay-secret>' FIXIE_URL='https://<fixie-user>:<fixie-password>@<fixie-proxy-host>:443' -a <app>
   ```
   Use the exact Proxy URL shown in your Fixie dashboard; do not invent or substitute a hostname. If your password contains reserved URL characters, ensure they are URL-encoded.
4. Deploy: `fly deploy -a <app>`.
5. Verify `curl -fsS https://<app>.fly.dev/health` returns `ok`. Health is local to the relay and does not prove Fixie authentication or MooGold connectivity.

No Fly egress IP allocation is required. Do not run `fly ip allocate-egress`.

## Cloudflare Worker secrets

Set Worker Secrets:
- `MOOGOLD_RELAY_URL=https://<app>.fly.dev/relay`
- `MOOGOLD_RELAY_SECRET=<same value as Fly RELAY_SECRET>`

The Worker must not receive `FIXIE_URL). Deploy CFFK after setting the Worker secrets.

## Safe verification

1. Confirm the existing Fixie static IP is still active and is the IP MooGold has allowlisted.
2. Keep automatic fulfilment disabled.
3. Verify Fly health.
4. Run CFFK admin **Test Connection** once; it should call the read-only MooGold balance endpoint through Fixie.
5. Confirm the returned balance matches. Never log request bodies, Basic Auth, supplier signatures, Fixie URL or secrets.
6. Only after balance succeeds consider a controlled test order. A Create Order timeout remains uncertain: reconcile with the existing Partner Order ID and never blindly resubmit.

The relay does not retry upstream POSTs. Proxy errors return a gateway failure and do not trigger direct egress. Fly compute/storage/network usage may still be billable under your Fly account; this change only avoids allocating a paid Static Egress IP.
