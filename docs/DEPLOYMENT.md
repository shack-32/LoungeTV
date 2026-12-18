# Deploying Lounge TV beside existing sites

The owner's VPS already runs sites and APIs. **Nothing here should modify those.** The deployment adds:

- one new unprivileged systemd service bound to a new loopback port (`127.0.0.1:18080`);
- one new SQLite database in its own state directory;
- one new reverse-proxy site for a new subdomain (e.g. `tv.example.com`);
- optionally one local Windows tester connecting outward to that subdomain.

Do these only after local testing with real providers. The exact reverse-proxy step depends on what terminates TLS today (nginx, Caddy, Apache, Traefik). Use the matching section below. If the existing setup is managed by a panel, create the site through that panel instead of editing files by hand.

## 0. Prerequisites

- A domain or subdomain you control, DNS pointing at the VPS. Example: `tv.example.com`.
- SSH access with sudo. The service runs as its own user.
- Node.js 22+ on the VPS (for built-in `node:sqlite`) and locally to package via `scripts/build-backend.ps1` (writes `dist/node-server`).
- A unique admin password (≥ 8 characters) for the new instance. Do not reuse an existing password from other services on the box.
- Port 80/443 already reachable on the VPS. Do not open port 18080 publicly.

## 1. Inspect first (read-only)

```bash
uname -m                                   # likely x86_64
sudo ss -ltnp | head -40                   # know which ports are free; 18080 is only loopback
systemctl list-units --type=service --state=running | grep -Ei 'nginx|caddy|apache|traefik|haproxy'
ls /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null
ls /etc/caddy 2>/dev/null
```

Record what already exists before touching anything. Do not reload a proxy until its own config test passes.

## 2. Node server files and state directory

The server is plain Node.js (>= 22, for the built-in `node:sqlite`). There is no compile step: copy the `backend/` folder, run `npm ci` (installs the single pure-JS dependency `bcryptjs`), and start `node server.js`.

Package it on the PC (creates `dist/node-server/` with `node_modules` already installed), or copy `backend/` directly:

```powershell
.\scripts\build-backend.ps1
# Package: dist\node-server\  (server.js, tester.js, src/, package.json, node_modules/)
```

```bash
tar -czf lounge-tv-node.tgz -C dist/node-server .
scp lounge-tv-node.tgz deploy@SERVER:/tmp/
ssh deploy@SERVER
sudo useradd --system --home-dir /var/lib/lounge-tv --shell /usr/sbin/nologin lounge
sudo install -d -o lounge -g lounge -m 750 /var/lib/lounge-tv
sudo install -d -o root -g root -m 755 /opt/lounge-tv
sudo tar -xzf /tmp/lounge-tv-node.tgz -C /opt/lounge-tv
sudo rm /tmp/lounge-tv-node.tgz
# If you copied backend/ without node_modules instead: cd /opt/lounge-tv && npm ci --omit=dev
which node && node --version   # must be >= 22 for node:sqlite
```

Environment file (not readable by other users). `LOUNGE_PUBLIC_URL` is what the admin panel shows as the **Remote URL**; set it to your public `https://` origin:

```bash
sudo tee /etc/lounge-tv.env >/dev/null <<'EOF'
LOUNGE_ADDR=127.0.0.1:18080
LOUNGE_DB=/var/lib/lounge-tv/lounge.db
LOUNGE_PUBLIC_URL=https://tv.example.com
LOUNGE_ADMIN_PASSWORD=replace-with-a-long-unique-password
EOF
sudo chown root:root /etc/lounge-tv.env
sudo chmod 600 /etc/lounge-tv.env
```

`LOUNGE_ADMIN_PASSWORD` only seeds the admin account on first boot when none exists. Once you sign in, you can remove the line and restart later; the bcrypt hash stays in SQLite. Keep the env file root-only either way.

## 3. Isolated systemd unit

Write a new unit; this does not touch any existing service:

```bash
sudo tee /etc/systemd/system/lounge-tv.service >/dev/null <<'EOF'
[Unit]
Description=Lounge TV control plane
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=lounge
Group=lounge
EnvironmentFile=/etc/lounge-tv.env
WorkingDirectory=/opt/lounge-tv
ExecStart=/usr/bin/node /opt/lounge-tv/server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ReadWritePaths=/var/lib/lounge-tv
UMask=0077

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now lounge-tv
sudo systemctl status lounge-tv --no-pager
curl -s http://127.0.0.1:18080/healthz
```

Only loopback is listening. Verify: `sudo ss -ltnp | grep 18080` should show `127.0.0.1:18080`.

Logs: `journalctl -u lounge-tv -f` (no provider secrets are logged; errors still deserve care if you share logs).

## 4. Put HTTPS in front (without disturbing existing sites)

Use a new subdomain record (A/AAAA) for the VPS first. The backend is HTTP on loopback; TLS terminates at the existing proxy. Long timeouts matter because `/api/app/play` resolves portal links synchronously and the tester resolve call can take tens of seconds.

### nginx

Create a **new** file, e.g. `/etc/nginx/sites-available/lounge-tv` (or `/etc/nginx/conf.d/lounge-tv.conf` if that is the layout already in use), and enable only it:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name tv.example.com;

    client_max_body_size 4m;

    location / {
        proxy_pass http://127.0.0.1:18080;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 110s;
        proxy_send_timeout 110s;
    }
}
```

Enable it and test **before** reloading:

```bash
sudo ln -s /etc/nginx/sites-available/lounge-tv /etc/nginx/sites-enabled/lounge-tv
sudo nginx -t
# only if the test passed:
sudo systemctl reload nginx
```

TLS: if the server already uses Certbot, add a certificate for the new name without touching others:

```bash
sudo certbot --nginx -d tv.example.com
sudo nginx -t && sudo systemctl reload nginx
```

If Certbot is not how TLS is managed, use the existing certificate workflow to issue a certificate for the new name and add the `listen 443 ssl` server block. Do not edit unrelated server blocks. If `nginx -t` fails, stop and fix your new file before any reload.

### Caddy

Add a new, separate site file (e.g. `/etc/caddy/sites/lounge-tv.caddy` imported by the existing Caddyfile, or a new file if the config is already split). Do not rewrite existing site blocks:

```caddyfile
tv.example.com {
    reverse_proxy 127.0.0.1:18080 {
        transport http {
            read_timeout 110s
            write_timeout 110s
        }
    }
}
```

```bash
caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

If the existing Caddyfile is a single file, append this one site block at the end and validate before reload. Caddy will request its own certificate for `tv.example.com`.

### Other proxies

Any reverse proxy works: forward the whole host to `http://127.0.0.1:18080`, preserve `Host`, set `X-Forwarded-Proto https`, allow ~110 s read timeout and 4 MB request bodies.

## 5. Android build pointing at the domain

```powershell
.\scripts\build-android.ps1 -ServerUrl "https://tv.example.com" -OutputName "lounge-tv.apk"
```

Sideload the resulting debug APK on the Mi Box and phone. First launch shows the pairing code (no server field because the URL is baked in). Approve in admin at `https://tv.example.com/admin` under **Devices**, choose the profile, and wait a couple of seconds.

For a public release later, configure your own release keystore in `android/app/build.gradle.kts` before distributing. Debug signing is fine for your own household sideload.

## 6. Local tester against the VPS

On the Windows PC (same network as the TV):

```powershell
cd backend
node tester.js --server https://tv.example.com --token <TESTER_TOKEN>
```

Create the token in admin → **Tests** → **Add tester**. Keep the window open while you want tests available; closing it is safe, queued jobs wait. The tester resolves streams through `https://tv.example.com` and probes the returned direct URLs from your network — no video traverses the VPS.

If the admin page was opened via `localhost`/LAN IP, the copied tester command contains that address. For a remote tester, regenerate/copy the command with the public HTTPS server address or type `--server https://tv.example.com` manually.

## 7. Verify after deployment

1. `curl -I https://tv.example.com/healthz` → 200.
2. `curl -I https://tv.example.com/admin` → 200 HTML.
3. Sign in; existing devices should be re-paired if you deployed with a fresh database (local and VPS databases are separate).
4. Re-add providers in the VPS admin (or copy the SQLite database from local using `sqlite3 .backup`, see below).
5. Import one provider. Watch `journalctl -u lounge-tv -f` for errors.
6. On the TV, pair, load Home, play a live channel and one movie/series episode from South Africa.
7. Queue **Quick live test** and **Quick sample test** with the Windows tester. Check results in admin.
8. For MAG portals specifically: confirm the handshake/list calls work from the VPS. If a portal refuses the German IP/region, keep streams direct but plan a local resolver agent on the PC (not part of this MVP).

## 8. Backups and upgrades

The SQLite DB is a single file including provider credentials, curated shelves, profiles, tokens and test history. Protect it.

```bash
sudo apt-get install -y sqlite3      # if not already available
sudo -u lounge sqlite3 /var/lib/lounge-tv/lounge.db ".backup '/var/lib/lounge-tv/backup-$(date +%F).db'"
```

Use `.backup` (or `VACUUM INTO`), not a plain `cp`, while the service is running. Add a nightly cron/systemd timer of your choice and copy backups off the VPS. Restrict backup permissions (`750` directory owned by `lounge`). The DB includes secrets; do not put it in a public bucket.

Upgrade flow:

```bash
sudo systemctl stop lounge-tv
sudo tar -xzf /tmp/lounge-tv-node-new.tgz -C /opt/lounge-tv   # new server.js/src/package.json
cd /opt/lounge-tv && sudo npm ci --omit=dev                  # refresh dependencies if package.json changed
sudo systemctl start lounge-tv
curl -s http://127.0.0.1:18080/healthz
```

Schema migrations are additive (`CREATE TABLE IF NOT EXISTS`). Back up first; rollback is restoring the previous `server.js`/`src` folder (and DB backup if a future migration changes one).

## 9. Rollback / cleanup (removes only Lounge TV)

1. Remove the new proxy site file and reload the proxy after its config test (or run `certbot delete --cert-name tv.example.com` only for this name).
2. `sudo systemctl disable --now lounge-tv`
3. `sudo rm /etc/systemd/system/lounge-tv.service /etc/lounge-tv.env; sudo systemctl daemon-reload`
4. `sudo rm -rf /opt/lounge-tv /var/lib/lounge-tv` and `sudo userdel lounge`.
5. Remove the DNS record if no longer needed.

None of these steps touch other sites or APIs, provided you only remove the files you added and never reload a proxy whose config test failed.

## 10. Going-live checklist

- [ ] Local test with at least one real M3U, one Xtream and one MAG portal passes import + play + tester checks.
- [ ] Real Mi Box test on Wi-Fi: live zap Up/Down, last channel, movie resume, series auto-next, favorites, Back behavior, app relaunch.
- [ ] Phone test on mobile data against HTTPS.
- [ ] Fresh subdomain, own systemd unit, own DB, unique admin password.
- [ ] Reverse proxy config test passed before any reload.
- [ ] Port 18080 not reachable from the internet.
- [ ] Tester tokens created per PC; old tokens revoked if a PC is retired.
- [ ] Backups scheduled and restore tried at least once.
- [ ] Optional: remove `LOUNGE_ADMIN_PASSWORD` from the env file after first successful sign-in (password changes are not yet in the admin UI).
