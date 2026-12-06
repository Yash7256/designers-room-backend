# Auth API — decisions

This log records the decisions that define the hardened auth API and the
design-system feature added on top of it.

## Scope

- Keep the static root, health probes, Google OAuth/refresh/logout, cleanup, and
  `GET`/`PATCH /users/me`.
- Add `design-systems`, `presets`, `share`, and `exports` routes for the color
  system builder. No guidebook, challenge, grading, leaderboard, or admin
  feature routes were restored.
- Remove former product features, their routes, tests, docs, content, email
  delivery, object storage, and seed/import scripts.
- There is no password or email/password registration flow. A Google sign-in
  creates the user account.

## Hosts and redirects

- `https://designersroom.anviklabs.site` is the single canonical host.
- `vercel.json` uses `statusCode: 301` rather than `permanent: true` because
  Vercel emits 308 for the latter.
- The API remains at `https://auth.anviklabs.site`; Vercel's CDN handles
  HTTP-to-HTTPS upgrades.

## Cookies and CSRF

- `__Host-refresh` includes `Path=/` because browsers require it for the
  `__Host-` prefix.
- CSRF protection uses an `Origin`/`Referer` allowlist, so the frontend needs no
  custom header.
- The `logged_in=1` hint must be readable by the web origin. It is therefore
  scoped to `COOKIE_DOMAIN` rather than host-only, and contains no credential.

## Rate limiting

- Auth policies are `auth` (10/min), `refresh` (30/min), `health-ready`
  (10/min), and `global` (100/min). Design-system writes, forks, and exports
  have dedicated 60/min, 10/min, and 20/min policies keyed by both user and IP.
- Upstash Redis REST is called with `fetch`; no additional Redis client package
  is needed.
- `/health/live` is intentionally unthrottled and DB-free.
- Server exports additionally enforce a per-user UTC daily quota
  (`EXPORT_DAILY_QUOTA`, default 50) recorded in `ExportLog`.

## Secrets and admin

- Four separate signing secrets are enforced and checked pairwise for
  equality in every environment. Production also checks length, placeholders,
  and the canonical `WEB_APP_URL`.
- Anything previously committed or shared in chat must be rotated.
- ADMIN is pinned by Google `sub` in `adminGoogleId` after the first successful
  login. Email alone can bootstrap the role but cannot claim later sessions.
- Every admin-route decision writes an audit event; the global `RolesGuard`
  performs the check.

## OAuth

- `oauth-state` is a signed cookie carrying state and the PKCE verifier.
- PKCE uses S256 and the production callback URL must match Google Cloud
  Console exactly.
- Unverified Google emails are rejected.

## Performance and data

- Pooled `DATABASE_URL` serves requests. `DIRECT_DATABASE_URL` is required in
  production for migrations and must be different. `DB_POOL_MAX=3` bounds each
  serverless instance.
- Shared Redis caching is retained only for authz profile lookups; caches for
  removed product features were deleted.
- App-level compression defaults to `false`; compression and Swagger are
  dynamically imported.
- The existing migration history is immutable. Removal is implemented as a new
  forward migration using `DROP ... IF EXISTS` so older databases converge
  safely.
