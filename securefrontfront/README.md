# SecureShip Web

The SecureShip web app. Buyers and sellers sign in from a one-time WhatsApp link, then use the
dashboard to track escrow deals, check sellers, and manage their account. The WhatsApp bot remains
the primary flow; this app is another client for the same Express API and database.

## Pages

| Route | Purpose |
| --- | --- |
| `/` | Public landing page with calls to action for `/login`. |
| `/login` | Passwordless login. Reads `#token=...` from the URL fragment, asks the user to confirm, then exchanges it for an HttpOnly cookie session. Also requests a fresh link by phone. |
| `/dashboard` | Session-gated app: deals (buy/sell filters, inspector, funding details, dispatch/release/dispute), seller check against the scam ledger, and profile. |
| `/pin/setup` | Reads `#token=...` and lets the user set or change their 4-digit release PIN. |

## Environments

| Service | URL |
| --- | --- |
| Web app | `https://bot.codegit.tech` |
| API | `https://yadakbot.muftipay.com` |

Set the web app server environment variable (`.env.local` locally, or the hosting provider's
environment settings in production):

```bash
BACKEND_API_URL=https://yadakbot.muftipay.com
```

`BACKEND_API_URL` is server-only and is used by the `/api/backend` and `/api/pin` proxies. The
browser never calls the API domain directly, so no client-side or CORS URL is needed.

The backend must be configured with matching URLs:

```bash
NODE_ENV=production
ALLOWED_ORIGINS=https://bot.codegit.tech
APP_BASE_URL=https://yadakbot.muftipay.com
WEB_APP_URL=https://bot.codegit.tech
COOKIE_SAMESITE=lax
# Leave COOKIE_DOMAIN unset: cookies must bind to bot.codegit.tech via this app's proxy.
```

`APP_BASE_URL` is the API origin used for webhooks. Every user-facing link — WhatsApp magic
links, PIN setup, and the vendor 1-Tap Order Board — uses `WEB_APP_URL`, so vendors open
`https://bot.codegit.tech/v/<token>` on this app. The API redirects legacy `/v/<token>` requests
to the same frontend page.

## Local development

```bash
cd securefrontfront
npm install
cp .env.example .env.local
npm run dev -- -p 3001
```

For local development, set `BACKEND_API_URL=http://localhost:3000`, run the API on port 3000, and
update `backend/.env` so bot links and cookies match local development:

```bash
NODE_ENV=development
ALLOWED_ORIGINS=http://localhost:3001
APP_BASE_URL=http://localhost:3000
WEB_APP_URL=http://localhost:3001
```

All browser requests in this app go through the same-origin proxy, so cookie handling stays simple.
Keep `ALLOWED_ORIGINS` in sync if you call the API directly.

## How the API is wired

- `app/api/backend/[...path]/route.ts` proxies `/api/backend/*` to `${BACKEND_API_URL}/api/v1/*`,
  forwards cookies and `Set-Cookie`, and never caches responses.
- `lib/api.ts` is the typed client. It retries once after a `401` using one shared silent
  `/auth/refresh` call, which avoids racing a rotating refresh token from concurrent requests.
- `lib/deal-adapter.ts` converts backend `EscrowDeal` records into the UI `Deal` model: resolves the
  signed-in user's role, formats the timeline, and derives the action flags from the backend status.
- `components/dashboard/dashboard-shell.tsx` owns dashboard state and calls the API for every
  mutation. There is no mock data or local deal state machine.

## Money and session rules

- Funding is webhook-driven. The dashboard shows the single-use virtual account (`bank`, `account
  number`, `amount`, `order reference`, expiry) and never fakes a "pay" button.
- The backend calculates the platform fee: ₦100 under ₦5,000, otherwise 2% capped at ₦2,500. The
  dashboard displays the values returned by the API.
- A seller can mark a funded deal as shipped. The API returns the rider delivery code to show once.
- A buyer can release funds only after dispatch, using the 4-digit release PIN from WhatsApp or
  their personal PIN. Releasing is final.
- Both parties can open a dispute on a funded/shipped deal and add written evidence while it is
  disputed. Dispute resolution stays admin-only.
- Login cookies are `HttpOnly` and never exposed to client JavaScript. Logging out revokes every
  refresh token and invalidates outstanding access tokens.

## Checks

```bash
npm run lint
npx tsc --noEmit
npm run build
```
