# Deploy the MooGold relay on GCP with direct IPv6

This deployment keeps the existing Cloudflare Worker contract and moves only the relay host and outbound network path. The Node process is loopback-only; Caddy terminates HTTPS on the VM's static external IPv6.

## 1. Create the VM

In Google Cloud Console:

1. Select a project with billing enabled.
2. Enable Compute Engine.
3. Create an Ubuntu 24.04 LTS VM in an Always Free eligible US region/zone if you want the eligible e2-micro compute allowance (for example, `us-central1-a`). The Always Free compute allowance does not make all network traffic free.
4. Select machine type `e2-micro`.
5. Configure the VPC subnet for IPv6 and select an IPv6-only VM/network interface if the selected region and subnet offer it. Otherwise use dual-stack and ensure the relay's IPv6 route works.
6. Assign/reserve a **static external IPv6 address/range** for the VM. Do not rely on a temporary address.
7. Add firewall ingress for TCP 80 and 443 over IPv6. Restrict SSH to IAP or your trusted administration source; do not expose port 8080.
8. Record the complete static IPv6 address.

Google Cloud Console options and IPv6-only availability can vary by region/network. Verify the VM has an external IPv6 address and an IPv6 default route before proceeding.

## 2. MooGold allowlist

Ask MooGold to allowlist the VM's exact static external IPv6 address. Do not change the Worker URL or stop the current Fly/Fixie relay yet.

## 3. DNS and TLS

Create an AAAA record for a dedicated relay hostname (for example, `relay.example.com`) pointing to the VM's static external IPv6. Do not publish an A record unless you intentionally provide an IPv4 path too. Wait for public DNS to resolve correctly.

Copy `Caddyfile.example` to `/etc/caddy/Caddyfile` and replace the example hostname with your real hostname. Caddy obtains and renews the TLS certificate automatically when ports 80/443 are reachable.

## 4. Install Node and Caddy

Connect to the VM using IAP/SSH, then install Node.js 22 and Caddy using their official Ubuntu installation instructions. Clone the repository into `/opt/cffk` and install the relay package:

```bash
sudo mkdir -p /opt/cffk
sudo chown "$USER":"$USER" /opt/cffk
git clone https://github.com/Hiolh9/cffk.git /opt/cffk
cd /opt/cffk/infra/moogold-relay
npm install --omit=dev --ignore-scripts --no-audit --no-fund
sudo chown -R www-data:www-data /opt/cffk/infra/moogold-relay
```

For a private repository, use your normal secure GitHub deployment method; never put a personal access token in the clone URL or shell history.

## 5. Configure the secret

Create `/etc/cffk-moogold-relay.env` with root-only permissions:

```bash
sudo install -m 600 /dev/null /etc/cffk-moogold-relay.env
sudoedit /etc/cffk-moogold-relay.env
```

Contents:

```ini
NODE_ENV=production
PORT=8080
HOST=127.0.0.1
EGRESS_MODE=direct-ipv6
RELAY_SECRET=REPLACE_WITH_THE_EXISTING_WORKER_RELAY_SECRET
```

Do not set `FIXIE_URL` in direct IPv6 mode. Use the same `RELAY_SECRET` already configured as the Cloudflare Worker secret. Do not generate a new one unless you update both sides together.

Install the service:

```bash
sudo cp /opt/cffk/infra/moogold-relay/gcp/cffk-moogold-relay.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cffk-moogold-relay
sudo systemctl status cffk-moogold-relay
```

Install Caddy and configure the hostname:

```bash
sudo cp /opt/cffk/infra/moogold-relay/gcp/Caddyfile.example /etc/caddy/Caddyfile
sudoedit /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

## 6. Verify IPv6 before switching traffic

Run on the VM:

```bash
curl -6 -sS https://moogold.com/ -o /dev/null -w 'MooGold IPv6 HTTP %{http_code}\n'
curl -sS http://127.0.0.1:8080/health
```

A non-2xx HTTP response from the MooGold homepage can still prove DNS/TCP/TLS reachability; the important part is that `curl -6` completes without a network error. Then test:

```bash
curl -6 -sS https://relay.example.com/health
```

Expected body: `ok`.

Inspect logs:

```bash
sudo journalctl -u cffk-moogold-relay -n 100 --no-pager
```

Run the CFFK admin **Test Connection** once. Confirm the balance matches MooGold. If it fails, keep the Worker on Fly/Fixie and diagnose DNS, IPv6 route, firewall, TLS, or allowlisting.

## 7. Cut over

Only after the GCP read-only balance check succeeds:

1. Update Cloudflare Worker secret `MOOGOLD_RELAY_URL` to `https://relay.example.com/relay`.
2. Keep `MOOGOLD_RELAY_SECRET` unchanged.
3. Re-run the admin Test Connection and verify the expected balance.
4. Keep Fly/Fixie running for rollback and observe successful supplier fulfilments before decommissioning either service.

Do not send a test Create Order merely to test connectivity. If an actual Create Order times out, treat it as uncertain and reconcile the Partner Order ID before any retry.

## Cost notes

The e2-micro Always Free allowance applies only to eligible US regions and has usage limits. External IPv6 address allocation is not charged as a standalone IPv4 address would be, but VM disks, non-free regions, internet egress, snapshots, logging, and other resources can still incur charges. Set a GCP budget alert before creating resources; a budget alert is not a hard spending cap.
