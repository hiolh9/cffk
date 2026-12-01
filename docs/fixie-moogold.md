# MooGold static egress with Fixie

CFFK routes MooGold API traffic through Fixie's HTTP/S proxy when the Cloudflare
Worker Secret `FIXIE_URL` is configured. This includes supplier account tests,
catalog and product-detail requests, account validation, balance checks,
purchase submission, and order reconciliation, because these operations use
the shared supplier adapter factory.

Other supplier providers are not routed through Fixie.

## Configure Cloudflare

1. Rotate the Fixie proxy credentials if they were ever pasted into chat,
   tickets, logs, or source control. Do not reuse exposed credentials.
2. In the Fixie dashboard, copy the **HTTPS proxy URL** (TLS on port 443).
   Keep the exact proxy hostname provided by Fixie (the `*.usefixie.com`
   hostname); do not replace it with one of the proxy's resolved IP addresses.
3. Add **both** static outbound IP addresses shown for the proxy application to
   the MooGold IP allowlist.
4. In Cloudflare Dashboard, open Workers & Pages → the CFFK Worker → Settings
   → Variables and Secrets.
5. Add `FIXIE_URL` as a **Secret**, not a plain-text variable. Paste the newly
   rotated HTTPS proxy URL and deploy the secret.
6. Deploy the CFFK application containing this integration.
7. Run the supplier account's **Test Connection** action. Confirm the request
   appears in Fixie's request/usage dashboard and the MooGold balance check
   succeeds before enabling automatic fulfilment.

You can also set the secret with Wrangler:

```sh
wrangler secret put FIXIE_URL
```

For local `wrangler dev`, put the secret in `.dev.vars` (never commit that
file):

```dotenv
FIXIE_URL=https://<username>:<password>@<proxy-host>.usefixie.com:443
```

## Troubleshooting

- `fixie_https_proxy_requires_hostname` means the HTTPS proxy URL contains an
  IP address. Replace it with the exact DNS hostname from the Fixie dashboard.
  Fixie's TLS certificate is issued for that hostname.
- `ERR_INVALID_ARG_VALUE` from the HTTPS proxy path can also indicate that
  Node TLS rejected an IP address used as the SNI hostname. The transport now
  detects this configuration before attempting a network request.
- Keep the HTTPS proxy scheme and port together: `https://...:443`. Do not
  change only the scheme or only the port.

## Safety behaviour

- If `FIXIE_URL` is absent, MooGold retains the existing direct Fetch transport.
  This is intended for local tests and environments that do not require IP
  allowlisting. Production should configure the secret before enabling MooGold.
- If `FIXIE_URL` is present but invalid or the proxy is unavailable, the
  request fails. There is deliberately no direct-network fallback.
- Proxy credentials are never written to application logs or source code.
- A proxy timeout during a Create Order request remains an uncertain supplier
  outcome. The existing MooGold reconciliation flow looks up the persisted
  Partner Order ID; it must not submit a second Create Order request.
- The proxy is applied only to MooGold. Other supplier providers continue using
  their existing transport.

## Usage limits

Check the Fixie dashboard for request and bandwidth consumption. Catalog
refreshes can be request-intensive; avoid repeatedly forcing full catalog
refreshes. Upgrade the Fixie plan if observed production traffic exceeds the
plan's monthly request or bandwidth allowance.
