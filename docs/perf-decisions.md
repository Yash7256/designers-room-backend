# Performance decisions

Behaviour trade-offs made during the speed pass for the auth-only API.

## M1 — Server-Timing header

- **Behaviour:** every response includes `Server-Timing: app;dur=<ms>`. The
  duration measures request entry to the moment response headers are written.
- **Trade-off:** one extra response header plus two `hrtime` reads and a
  per-request `writeHead` wrapper. The header is exposed in all environments; it
  contains only a numeric duration.
- **Unchanged:** response bodies, status codes, caching, and authentication.

## C2 — Database pool size

- **Behaviour:** each process caps its PostgreSQL pool at `DB_POOL_MAX`
  (default `3`, maximum `20`) instead of the pg default of `10` connections.
- **Trade-off:** serverless instances use fewer database connections and are less
  likely to exhaust Postgres under scale-out, at the cost of lower per-instance
  query concurrency. Persistent servers can raise the value through configuration.
- **Unchanged:** connection string handling, Prisma client behaviour, and schema.

## S1 — Scope `cookie-session` to `/auth`

- **Behaviour:** `cookie-session` runs only for `/auth` and its subpaths.
  Health, user-profile and static responses no longer parse or emit the OAuth
  state cookie.
- **Trade-off:** `req.session` is unavailable outside `/auth`. Nothing reads it
  there; the access-token and refresh-cookie flow is unchanged.
- **Unchanged:** OAuth cookie options, login flow, route sets, and response bodies.

## S2 — Cache the per-request user lookup

- **Behaviour:** authenticated requests reuse an in-memory user profile for
  `AUTHZ_CACHE_TTL_SECONDS` (default `5`, effective max `5`, `0` disables). With Upstash
  configured, a shared Redis L2 backs warm instances. The JWT revocation
  comparison still runs on every request.
- **Trade-off:** a revoked session or role change can take up to the TTL to apply
  on other serverless instances. Same-instance invalidation after logout, token
  reuse, and profile updates is immediate.
- **Unchanged:** JWT checks, response shapes, database schema, and refresh flow.

## A1 — Defer successful login and refresh audit writes

- **Behaviour:** `LOGIN_SUCCESS` and `TOKEN_REFRESH` audit writes are scheduled
  in the background, using Vercel's `waitUntil` when available. Security and
  failure events remain awaited through `logCritical`.
- **Trade-off:** success logs are durable but no longer block the login or
  refresh response. A deferred write may complete after the response, while
  critical security events retain their awaited handling.
- **Unchanged:** audit payloads, critical-event handling, and authentication
  decisions.

## A2 — Consolidate refresh rotation writes

- **Behaviour:** token consumption and `replacedBy` assignment occur in one
  update, removing one refresh-rotation database round trip.
- **Trade-off:** the successor ID must be generated before the consume update;
  grace, expiry, reuse detection, and family revocation remain unchanged.

## A3 — Return the refreshed user

- **Behaviour:** refresh responses include a compact user profile alongside the
  access token.
- **Trade-off:** refresh performs a cache-backed profile lookup and exposes the
  same profile fields already returned by authenticated user endpoints.
- **Unchanged:** access-token format, refresh-token rotation, and cookie behavior.

## S4 — Switchable application compression

- **Behaviour:** app-level compression defaults to `false`; Vercel edge
  compression handles response encoding. `ENABLE_APP_COMPRESSION=true` is for
  persistent servers without an upstream that already compresses.
- **Trade-off:** enabling it on Vercel would duplicate compression work; keeping
  it off reduces CPU per invocation and bundle weight through a dynamic import.
