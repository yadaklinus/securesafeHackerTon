# Backend VPS deployment

This deploys the Express API and the QR-based `whatsapp-web.js` bot as one
single-instance PM2 process. The VPS needs persistent disk storage for the
WhatsApp login, PostgreSQL, and Redis. Do not run multiple copies of this
process: each copy would start its own bot, queue worker, and scheduled jobs.

The examples below assume Ubuntu, a VPS IP or hostname, and the repository's
production branch is `main`.

## 1. Prepare the VPS

Install Git, Node.js 22, and the utilities used by the deploy script:

```bash
sudo apt update
sudo apt install -y ca-certificates curl git build-essential
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install --global pm2
```

Create a dedicated deploy account and app directory:

```bash
sudo adduser --disabled-password --gecos "" secureship
sudo mkdir -p /opt/secureship
sudo chown secureship:secureship /opt/secureship
```

If the repository is private, configure a read-only GitHub deploy key for the
`secureship` account before cloning. As that account, create a key:

```bash
sudo -iu secureship
ssh-keygen -t ed25519 -C secureship-repo-readonly -f ~/.ssh/github-repo-readonly
cat ~/.ssh/github-repo-readonly.pub
```

Add the displayed public key to the GitHub repository under **Settings →
Deploy keys** with read-only access. Configure SSH to use it:

```bash
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/github-repo-readonly
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config ~/.ssh/github-repo-readonly
```

Then clone the repo as that account:

```bash
git clone --branch main <REPOSITORY_SSH_URL> /opt/secureship
cd /opt/secureship/backend
```

For example, `<REPOSITORY_SSH_URL>` is the repository's `git@github.com:...`
clone URL. Keep the GitHub read-only deploy key on the VPS; it is separate from
the SSH key GitHub Actions uses to connect to the VPS.

## 2. Configure production environment

Create the backend environment file on the VPS. Do not commit it:

```bash
cd /opt/secureship/backend
cp .env.example .env
nano .env
```

At minimum, set:

- `NODE_ENV=production`
- `PORT=3140`
- `DATABASE_URL` to the production PostgreSQL connection URL
- `REDIS_URL` to the production Redis URL
- `JWT_SECRET` to a unique random value of at least 32 characters
- `ENCRYPTION_KEY` to exactly 32 bytes
- `ALLOWED_ORIGINS=https://bot.codegit.tech` (add other trusted browser origins as needed)
- `APP_BASE_URL=https://yadakbot.muftipay.com` for the API origin and webhook URLs
- `WEB_APP_URL=https://bot.codegit.tech` for every user-facing link, including
  WhatsApp magic links, PIN setup, and the vendor 1-Tap Order Board (`/v/<token>`)
- `COOKIE_SAMESITE=lax` and no `COOKIE_DOMAIN` value, because the frontend proxy
  sets the cookies on `bot.codegit.tech`
- `ENABLE_WORKERS=true`
- `ENABLE_WHATSAPP_WEB=true`
- `FLW_WEBHOOK_HASH` set to the exact **secret hash** from the Flutterwave
  dashboard webhook settings (not the API secret key). If it is missing or still
  a `your_...` placeholder, Flutterwave webhooks are rejected with HTTP 503
  rather than accepted unsigned. Register the webhook URL as
  `https://yadakbot.muftipay.com/api/v1/webhook/payment`.
- Payment provider credentials and webhook secrets required by your enabled
  payment routes. Collections, vendor transfers, and refunds each stay pending
  until Flutterwave confirms them; a queued transfer is never treated as paid.

The web app on `https://bot.codegit.tech` needs:

```bash
BACKEND_API_URL=https://yadakbot.muftipay.com
```

This is a server-side variable used by the Next.js `/api/backend` and `/api/pin`
proxies. If the web app runs on a different host, configure the variable there
and redeploy. The browser only talks to `bot.codegit.tech`, so the API cookies
stay first-party and `COOKIE_DOMAIN` must not point at `muftipay.com`.

The WhatsApp Web session is stored in
`/opt/secureship/backend/.wwebjs_auth` on the VPS's persistent disk. Back up
this directory securely; never add it to Git or share it. The VPS needs
outbound HTTPS access, and Puppeteer/Chromium may need additional system
libraries on minimal VPS images.

If logs show a Puppeteer `TimeoutError` in `Client.inject` / `WaitTask` after
30 seconds, WhatsApp Web did not finish loading in the browser. The API now
logs this initialization error without crashing the API process, but the bot
will remain offline until the browser can load WhatsApp Web. Check outbound
HTTPS/DNS access from the VPS, browser/Puppeteer dependencies, and try the
supported Node.js 22 LTS runtime. If the panel uses its own Node selector,
select Node 22 there and ensure PM2 runs under that same Node installation.
After changing Node, reinstall and rebuild from the backend directory:

```bash
cd /opt/secureship/backend
npm ci --include=dev
npm run build
pm2 restart secureship-backend --update-env
pm2 logs secureship-backend --lines 100
```

## 3. Initialize the database and start with PM2

There are no Prisma migration files in this repository yet. For a new empty
production database, apply the current schema once:

```bash
cd /opt/secureship/backend
npm ci --include=dev
npm run db:push
npm run build
pm2 start ecosystem.config.cjs
pm2 save
```

Only run `db:push` against the intended database after taking a backup if it
already contains data. For future production schema changes, add and review
Prisma migration files, then use `npx prisma migrate deploy` during deployment
instead of running `db:push` on every release.

Configure PM2 to restore the saved process list after a reboot:

```bash
pm2 startup systemd -u secureship --hp /home/secureship
# Run the sudo command printed by PM2, then:
pm2 save
```

Scan the QR code shown in the backend logs to link the WhatsApp account:

```bash
pm2 logs secureship-backend
```

The QR is a login credential: scan it only from a trusted device and do not
publish or paste it into tickets or chat. Once the client is ready, use
`Ctrl+C` to leave the log viewer; it does not stop the PM2 process.

## 4. Put HTTPS in front of the API

Point `yadakbot.muftipay.com` DNS at the VPS and configure Nginx or another
reverse proxy to forward HTTPS requests to `http://127.0.0.1:3140`. Obtain a TLS
certificate for that hostname with your preferred certificate manager. Allow
inbound ports 22, 80, and 443 in the VPS firewall; do not expose port 3140
publicly.

The frontend at `https://bot.codegit.tech` reaches this API server-side through
its proxy, so the API hostname must have a valid public certificate and be
reachable from the web app host. Set payment and Meta webhook URLs to
`https://yadakbot.muftipay.com/api/v1/webhook/...` and the routes implemented by
the backend. The API health check is `GET https://yadakbot.muftipay.com/health`.

## 5. Turn on automatic deployments

The workflow at `.github/workflows/deploy-backend.yml` runs for pushes to
`main` that change `backend/**`, and can also be started manually from the
GitHub Actions tab. It connects over SSH, runs `backend/deploy.sh`, fast-forwards
the checkout, installs locked dependencies, builds, reloads PM2, and checks
`/health`.

In the GitHub repository, add these Actions secrets:

- `VPS_HOST`: VPS IP address or SSH hostname
- `VPS_USER`: VPS SSH account (for example, `muftipay-yadakbot`)
- `VPS_PORT`: SSH port (optional; defaults to `22`)
- `VPS_BACKEND_DIR`: absolute path to the backend folder, for example
  `/home/muftipay-yadakbot/htdocs/yadakbot.muftipay.com/backend`
- `VPS_SSH_KEY`: private SSH key authorized for the VPS account
- `VPS_KNOWN_HOSTS`: verified `known_hosts` entry for the VPS

Create a separate SSH key pair for GitHub Actions and append its **public** key
to the configured VPS user's `~/.ssh/authorized_keys`. Protect the private key as the
`VPS_SSH_KEY` secret. Obtain the host key on a trusted network and verify its
fingerprint before storing the resulting entry as `VPS_KNOWN_HOSTS`; do not
trust an unchecked `ssh-keyscan` result.

On Windows, generate the Actions key locally with `ssh-keygen` and leave the
passphrase empty (press Enter when prompted). Add the `.pub` contents to the
VPS account's `authorized_keys`; store the private-key contents in GitHub as
`VPS_SSH_KEY`. Do not commit either key file.

The configured VPS account must own the repository folder, be able to run PM2,
and have GitHub read access to the repository. The workflow and PM2 process
must use this same account so reloads update the right process. Keep the VPS
`.env` and WhatsApp auth directory outside version control.
If Node.js is installed through a hosting-panel selector or `nvm`, make sure
the selected Node version is available to non-interactive SSH sessions too;
the GitHub deployment command runs without an interactive shell.

## 6. PM2 operations

Run these commands as the `secureship` user:

```bash
pm2 status
pm2 logs secureship-backend
pm2 logs secureship-backend --lines 200
pm2 restart secureship-backend
pm2 reload ecosystem.config.cjs --update-env
pm2 stop secureship-backend
pm2 delete secureship-backend
pm2 monit
```

Manual pull/build/redeploy from the VPS:

```bash
cd /opt/secureship/backend
bash ./deploy.sh
```

`deploy.sh` refuses overlapping deployments and non-`main` checkouts. It does
not modify the database schema automatically.
