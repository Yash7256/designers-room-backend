# Deployment

## Vercel backend with Cloudflare DNS

This project exposes a Vercel Node function from `api/index.ts`. The function
initializes Nest once per warm runtime and forwards all requests to the Nest
Express adapter. Local Docker and `npm run start:prod` continue to use the
normal listening server. Because `tsconfig.build.json` keeps `src`, `api` and
`generated` under the build root, the compiled entrypoint is
`dist/src/main.js`, not `dist/main.js`.

### Vercel project settings

Use the repository root as the project root. `vercel.json` supplies the build,
rewrite, no-cache, and cleanup cron configuration. Add these environment
variables in the Vercel project for **Production** and **Preview**:

Before deploying code that changes the Prisma schema, apply the migration with
the direct database URL (`npx prisma migrate deploy --config prisma7.config.ts`)
and then deploy the application. The Vercel build generates the Prisma client
but does not apply database migrations.

- `DATABASE_URL` — pooled PostgreSQL URL (PgBouncer, Neon, or Supabase pooler)
  for request traffic. Keep `DB_POOL_MAX=3` per serverless instance.
- `DIRECT_DATABASE_URL` — direct, non-pooled PostgreSQL URL for Prisma
  migrations only. Required in production; must differ from `DATABASE_URL`.
  `DATABASE_DIRECT_URL` is also accepted as a compatibility alias for existing
  Vercel projects; prefer the canonical name when updating the deployment.
- `JWT_SECRET`, `OAUTH_STATE_SECRET`, `REFRESH_TOKEN_SECRET`, `CRON_SECRET` —
  four independent secrets of at least 32 random characters.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- `GOOGLE_CALLBACK_URL` — for production, exactly
  `https://auth.anviklabs.site/auth/google/callback`. Startup rejects any other
  value, including a trailing slash or a different host.
- `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, `FIGMA_CALLBACK_URL` — optional Figma
  login. Set all three to enable it or leave all three unset to disable it; a
  partial set fails startup. Production requires the callback to be exactly
  `https://auth.anviklabs.site/auth/figma/callback`. Figma cannot authenticate
  ADMIN accounts.
- `ADMIN_EMAIL` — the Google account that bootstraps the ADMIN role. The first
  successful login pins the account to that Google `sub`; later logins must
  present the same subject.
- `WEB_APP_URL` — production must be exactly
  `https://designersroom.anviklabs.site`.
- `CORS_ORIGINS` — exactly `https://designersroom.anviklabs.site` in production.
  Wildcards, localhost, and additional origins are rejected.
- `NODE_ENV=production`.
- `COOKIE_DOMAIN` — optional parent domain for the JS-readable `logged_in`
  hint cookie. Defaults to `.anviklabs.site` in production.
- `DB_POOL_MAX` — pool size per process; use `3` on serverless.
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` — optional. Set both to
  share throttler counters across serverless instances and enable the authz L2
  cache. Leave both unset to start without Redis; throttling then uses
  per-instance memory and is not shared across instances. A partial pair is
  rejected. Authz cache reads fail open if Redis becomes unavailable.
- `AUTHZ_CACHE_TTL_SECONDS` — defaults to `5`; effective cache lifetime is capped at `5` seconds to bound stale authorization after revocation; `0` disables the authz cache.
- `AUDIT_RETENTION_DAYS` — defaults to `365` days; accepts `1`–`3650`.
- `EXPORT_DAILY_QUOTA` — defaults to `50` server-side exports per user per UTC
  day; accepts `1`–`10000`.
- `MCP_TOKEN_TTL_DAYS` — defaults to `90` days; maximum lifetime for scoped MCP
  personal access tokens, accepts `1`–`365`. Clients may request a shorter
  lifetime; the server never issues a longer one.
- `MCP_PUBLIC_URL` — optional canonical public URL for OAuth issuer/resource
  metadata (for production, `https://api.anviklabs.site`). If omitted, production
  uses that API origin and local development uses the request origin.
- `ENABLE_APP_COMPRESSION` — defaults to `false`; Vercel compresses at the edge.
- `TRUST_PROXY` — no change needed on Vercel; use `2` when Cloudflare fronts it.

### Secret hardening

Generate each signing secret independently with `openssl rand -hex 32`. The
application refuses to boot in production when any required variable is missing
or empty, when a secret is shorter than 32 characters, when two secrets have the
same value, or when a secret still resembles an unreplaced template or default.
There is no fallback from `OAUTH_STATE_SECRET` to another secret.

Do not commit `.env`, `.env.docker`, or any generated secret to git. If a secret
was ever committed, pasted into chat, or shared outside the secret manager,
treat it as compromised and rotate it everywhere before deploying. No default
or seed password is supported: `SEED_USER_PASSWORD`, `DEFAULT_PASSWORD`, and
`ADMIN_PASSWORD` are rejected in production.

With Upstash configured, rate limits use shared one-minute windows: `10/min` for `/auth/*`,
`30/min` for `/auth/refresh`, `10/min` for `/health/ready`, `60/min` for design
system saves, `10/min` for forks, `20/min` for exports, and `100/min` for all
other routes. Design-system write/fork/export counters include both the user ID
and client IP. `/health/live` is exempt so liveness never depends on Redis or
PostgreSQL. `GET /presets` and `GET /s/:slug` are public and cacheable; all
authenticated design-system routes are `no-store`.

The API root serves a static HTML landing page with `X-Robots-Tag: noindex`.
Swagger is only registered outside production, so `/api/docs` returns 404 in
production. App-level compression and Swagger are dynamic imports, so neither is
on the production request path.

The Vercel build command runs `npm run prisma:generate && npm run build`.
`vercel.json` pins the function to the `sin1` region and sets `maxDuration: 60`.
Change the region if the database moves.

### Canonical hostname

`https://designersroom.anviklabs.site` is the single canonical host.
`vercel.json` sends `designersroom.vercel.app` and
`www.designersroom.anviklabs.site` to it with `301` redirects. Vercel's CDN
upgrades HTTP to HTTPS with a platform `308`; that cannot be changed from
`vercel.json`.

Add both hostnames to the Vercel project so the non-canonical host can resolve
and redirect.

The API is served from `https://auth.anviklabs.site`. The production refresh
cookie is `__Host-refresh`, with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`,
and no `Domain` attribute. `SameSite=None` is not used.

Access tokens expire after 15 minutes and are returned in the JSON body only.
Clients must keep them in memory and send them as `Authorization: Bearer`;
never write them to `localStorage`, `sessionStorage`, or a cookie.

`POST /auth/refresh` and `POST /auth/logout` require an `Origin` or `Referer`
matching `CORS_ORIGINS`. Requests without a valid allowed origin receive `403`.

Sign-in and refresh set a non-sensitive `logged_in=1` hint cookie. It is
`Secure`, `SameSite=Lax`, `Path=/`, and scoped to `COOKIE_DOMAIN`
(`.anviklabs.site` by default in production) so JavaScript on the web origin can
read it. The SPA checks it before calling `POST /auth/refresh`, so anonymous
visitors avoid a cold start and a 401 on every visit. It carries no token and is
cleared on logout.

Run Prisma migrations from CI or a trusted machine with a direct database URL:

```bash
npx prisma migrate deploy --config prisma7.config.ts
```

Do not run migrations from a request handler.

### Cloudflare custom API domain

Create a DNS record for `api` pointing to the Vercel project domain, enable the
Cloudflare proxy, and use **Full (strict)** TLS. Do not enable caching for API
or authentication paths. The Vercel function already sends `Cache-Control:
no-store` for every response.

With the Cloudflare proxy enabled, set `TRUST_PROXY=2` so rate limiting keys on
the real client IP instead of the Cloudflare edge IP. Register these exact OAuth
redirect URIs:

```text
https://auth.anviklabs.site/auth/google/callback
https://auth.anviklabs.site/auth/figma/callback   (only if Figma login is enabled)
```

The OAuth flow generates an anti-forgery `state` value and an S256 PKCE
verifier, stores both in the signed `oauth-state` cookie, and validates the state
before exchanging the code. Google sign-in is rejected unless Google's
`email_verified` claim is `true`. Figma login is rejected for ADMIN accounts.

Admin access is role-gated and pinned to a Google subject. The role is stored in
the database; the first successful login saves the Google `sub` in
`adminGoogleId`. A later login with a different `sub` is rejected and audited as
`ADMIN_LOGIN_REJECTED`. The global `ValidationPipe` uses `whitelist: true`,
`forbidNonWhitelisted: true`, and `transform: true`. `/users/me` returns a
whitelisted DTO and never internal columns such as `googleId`.

Vercel Cron calls `GET /internal/cleanup` with the `CRON_SECRET` bearer token.
The in-process Nest scheduler is disabled on Vercel. The job deletes expired
refresh tokens and audit logs older than `AUDIT_RETENTION_DAYS` (365 days by
default).
