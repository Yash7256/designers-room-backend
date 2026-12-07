# Designer's Room — Auth API

NestJS 12 + Prisma 7 + PostgreSQL 17 REST API. This service is intentionally
provides Google OAuth login/signup (plus optional Figma OAuth), refresh/logout,
user profiles, color-system APIs and exports, a scoped read/write MCP endpoint,
health checks, and scheduled audit/token cleanup. See [MCP setup](docs/mcp.md) for
AI client configuration.

## Prerequisites

- Node.js ≥ 22
- Docker + Docker Compose v2

## Quick start (Docker)

```bash
# 1. Copy env file and fill in values
cp .env.example .env.docker
# Set POSTGRES_PASSWORD, DATABASE_URL (host = postgres), and the four secrets.

# 2. Build and start all services (runs migrations automatically)
docker compose up --build
```

The API is available at `http://localhost:3000`.
Swagger UI (development only): `http://localhost:3000/api/docs`.

To grant ADMIN, set `ADMIN_EMAIL` and update the role directly in the database
before that account logs in. There is no seed script and no default password.

## Local development (without Docker)

```bash
npm ci
cp .env.example .env
# Set DATABASE_URL, DIRECT_DATABASE_URL, Google credentials and all four secrets.
# Optionally set the three FIGMA_* values to enable Figma login.
npx prisma migrate deploy --config prisma7.config.ts
npm run prisma:generate
npm run start:dev
```

## Environment variables

| Variable | Required | Description |
| -------- | -------- | ----------- |
| `DATABASE_URL` | ✅ | Pooled PostgreSQL URL used for request traffic (host = `postgres` in Docker) |
| `DIRECT_DATABASE_URL` | ✅ prod | Direct PostgreSQL URL used only by Prisma migrations; must differ from `DATABASE_URL` |
| `DB_POOL_MAX` | – | Pool size per process (default `3`; ~`10` on a persistent server) |
| `AUTHZ_CACHE_TTL_SECONDS` | – | Authenticated user profile cache TTL in seconds (default `30`; `0` disables) |
| `ENABLE_APP_COMPRESSION` | – | App-level response compression (default `false`; Vercel edge compresses) |
| `POSTGRES_PASSWORD` | ✅ | Password for the `postgres` user used by Docker Compose |
| `JWT_SECRET` | ✅ | ≥ 32-char random secret for signing access JWTs |
| `OAUTH_STATE_SECRET` | ✅ | ≥ 32-char random secret for signing OAuth state cookies |
| `REFRESH_TOKEN_SECRET` | ✅ | ≥ 32-char random secret for refresh tokens |
| `CRON_SECRET` | ✅ prod | ≥ 32-char random bearer token for `/internal/cleanup` |
| `GOOGLE_CLIENT_ID` | ✅ | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | ✅ | Google OAuth client secret |
| `GOOGLE_CALLBACK_URL` | ✅ | Production must be `https://auth.anviklabs.site/auth/google/callback` |
| `FIGMA_CLIENT_ID` | – | Figma OAuth client ID (set all three Figma values to enable Figma login) |
| `FIGMA_CLIENT_SECRET` | – | Figma OAuth client secret |
| `FIGMA_CALLBACK_URL` | – | Production must be `https://auth.anviklabs.site/auth/figma/callback` |
| `ADMIN_EMAIL` | ✅ | Google account email to grant ADMIN role; the Google `sub` is pinned on first login |
| `AUDIT_RETENTION_DAYS` | – | Audit log retention for scheduled cleanup (default `365` days) |
| `PORT` | – | HTTP port (default `3000`) |
| `NODE_ENV` | – | `development` / `production` / `test` |
| `CORS_ORIGINS` | – | Allowed origins and Origin/Referer allowlist for cookie routes. Production must be exactly `https://designersroom.anviklabs.site` |
| `WEB_APP_URL` | – | Frontend URL used after OAuth redirects; production must be `https://designersroom.anviklabs.site` |
| `COOKIE_DOMAIN` | – | Parent domain for the JS-readable `logged_in` hint (default `.anviklabs.site` in production) |
| `TRUST_PROXY` | – | Proxy hops for client IP/HTTPS detection (default `0`, minimum `1` on Vercel) |
| `UPSTASH_REDIS_REST_URL` | ✅ prod | Upstash Redis REST URL for shared rate limits and the authz L2 cache |
| `UPSTASH_REDIS_REST_TOKEN` | ✅ prod | Upstash Redis REST token |

### Google OAuth

`GET /auth/google` uses a signed, short-lived `oauth-state` cookie (`state: true`)
and S256 PKCE. The callback is rejected when the returned state does not match
that cookie, and the code is exchanged with the PKCE verifier from the same
cookie. Login is refused unless Google reports `email_verified: true`. In
production, `GOOGLE_CALLBACK_URL` must be exactly
`https://auth.anviklabs.site/auth/google/callback`, matching the URI registered
in Google Cloud Console.

### Admin account pinning

The ADMIN role is assigned in the database, not chosen by an email string alone.
On the first successful login, the admin account is pinned to the Google `sub`
(subject) in the `adminGoogleId` column. Later logins must present that exact
subject; a different Google account claiming `ADMIN_EMAIL` is rejected and
writes an `ADMIN_LOGIN_REJECTED` audit event. Every admin-route decision writes
`ADMIN_ACCESS_GRANTED` or `ADMIN_ACCESS_DENIED` through the global `RolesGuard`.

### Request validation and responses

A global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`
rejects unknown request-body fields instead of passing them to services.
`GET /users/me` and `PATCH /users/me` return an explicit `UserProfileDto`
(`id`, `email`, `name`, `role`, `createdAt`). Internal columns such as
`googleId`, `adminGoogleId`, and `sessionsRevokedAt` are never serialized.

### Scheduled cleanup

Expired refresh tokens and audit logs older than `AUDIT_RETENTION_DAYS`
(default 365) are deleted by `GET /internal/cleanup`, protected by the
`CRON_SECRET` bearer token. Vercel Cron invokes it daily at 02:00 UTC; local
and persistent-server deployments use the in-process Nest scheduler.

### Secret handling

Generate a separate value for `JWT_SECRET`, `OAUTH_STATE_SECRET`,
`REFRESH_TOKEN_SECRET`, and `CRON_SECRET`. Never reuse one value for two keys:

```bash
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
```

Production startup fails if any required variable is missing, if any secret is
shorter than 32 characters, if two secrets match, or if a value still looks like
a placeholder. Legacy password variables such as `SEED_USER_PASSWORD`,
`DEFAULT_PASSWORD`, and `ADMIN_PASSWORD` are rejected in production. Rotate all
four secrets if any was ever committed to git, pasted into chat, or shared.

## API endpoints

Authentication is Google OAuth 2.0 only.

| Method | Path | Auth | Description |
| ------ | ---- | ---- | ----------- |
| GET | `/` | – | Static HTML landing page (`X-Robots-Tag: noindex`) |
| GET | `/auth/google` | – | Initiate Google OAuth login |
| GET | `/auth/google/callback` | – | Google OAuth callback (sets cookies, redirects) |
| POST | `/auth/refresh` | – | Rotate refresh token (reads `__Host-refresh`/`refresh` cookie) |
| POST | `/auth/logout` | – | Logout (revokes refresh token, clears cookies) |
| POST | `/auth/logout-all` | Bearer | Logout from all sessions |
| GET | `/users/me` | Bearer | Get own profile |
| PATCH | `/users/me` | Bearer | Update name |
| GET | `/design-systems` | Bearer | List own design systems |
| POST | `/design-systems` | Bearer | Create a design system |
| GET | `/design-systems/:id` | Bearer | Read own design system |
| PATCH | `/design-systems/:id` | Bearer | Update config/name/visibility (optional version snapshot) |
| DELETE | `/design-systems/:id` | Bearer | Delete own design system |
| POST | `/design-systems/:id/fork` | Bearer | Fork an own or public design system |
| GET | `/design-systems/:id/export?format=…` | Bearer | Server-side export (see formats below) |
| GET | `/presets` | – | Curated color presets (public, cacheable) |
| GET | `/s/:slug` | – | Public design system view (cacheable) |
| GET | `/health/live` | – | Liveness probe (no DB call, not rate-limited) |
| GET | `/health/ready` | – | Readiness probe (DB check, 10 requests/min per IP) |

Swagger UI is registered only when `NODE_ENV` is not `production`; `/api/docs`
does not exist in production. The API root is static HTML, served with
`X-Robots-Tag: noindex`.

Access tokens expire after **15 minutes**. The API returns `access_token` in the
JSON response body only; it is never set as a cookie. Clients must keep it in
memory and send it as `Authorization: Bearer <token>`. Never persist it to
`localStorage`, `sessionStorage`, or a long-lived cookie. Call `POST /auth/refresh`
to rotate the `__Host-` refresh cookie and receive a fresh in-memory access
token.

### Design system color engine

`src/color-engine/` is a pure TypeScript module used by the server for
validation, palette generation, contrast checks, and every export format. It
uses OKLCH via `colorjs.io`, supports config schema v1, and is the single source
of truth for client previews and server exports. Exports are available as CSS
variables, Tailwind v4 `@theme`, Tailwind v3 config, W3C design tokens, Figma
tokens, PNG, and PDF. Only configuration is stored in PostgreSQL; computed
colors are derived on demand.

## Performance and caching

- The API root is static HTML with no scripts or `fetch` calls, so it paints
  without any API request.
- Anonymous visitors skip `POST /auth/refresh`. Sign-in and refresh set a
  non-sensitive, JavaScript-readable `logged_in=1` hint cookie scoped to the
  parent domain, so the frontend origin can read it. It contains no token and
  is cleared on logout.
- Authz profiles use a 30-second in-process L1 cache and, when Upstash
  credentials are configured, a shared Redis L2. Redis failures fail open.
- App-level compression is off by default; Vercel's edge compresses responses.
  Swagger and the compression module are dynamically imported only when needed.
- Rate limits use shared Upstash counters: `/auth/*` 10/min, `/auth/refresh`
  30/min, `/health/ready` 10/min, design-system saves 60/min per user and IP,
  forks 10/min, exports 20/min, global 100/min. Server-side exports are also
  capped at `EXPORT_DAILY_QUOTA` per user per UTC day (default 50).
- `GET /presets` and `GET /s/:slug` send short CDN cache headers; all
  authenticated design-system responses are `no-store`.

## Scripts

```bash
npm run build          # Compile TypeScript to dist/src/main.js
npm run start:dev      # Watch mode
npm run start:prod     # Run compiled server (node dist/src/main.js)
npm run lint           # oxlint
npm test               # Unit tests (vitest)
npm run test:e2e       # End-to-end tests
npm run prisma:generate # Regenerate Prisma client
npm run prisma:migrate  # Create + run migration (dev)
```
