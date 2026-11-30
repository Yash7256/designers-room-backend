# Auth API — decisions

This log records the decisions that define the auth-only service.

## Scope

- Keep only the static root, health probes, Google OAuth/refresh/logout,
  cleanup, and `GET`/`PATCH /users/me`.
- Remove product features, their routes, tests, docs, content, database models,
  email delivery, object storage, and seed/import scripts.
- There is no password or email/password registration flow. A Google sign-in
  creates the user account.

## Hosts and redirects

- `https://designersroom.anviklabs.site` is the single canonical host.
- `vercel.json` uses `statusCode: 301` rather than `permanent: true` because
  Vercel emits 308 for the latter.
- The API remains at `https://api.anviklabs.site`; Vercel's CDN handles
  HTTP-to-HTTPS upgrades.

## Cookies and CSRF

- `__Host-refresh` includes `Path=/` because browsers require it for the
  `__Host-` prefix.
- CSRF protection uses an `Origin`/`Referer` allowlist, so the frontend needs no
  custom header.
- The `logged_in=1` hint must be readable by the web origin. It is therefore
  scoped to `COOKIE_DOMAIN` rather than host-only, and contains no credential.

## Rate limiting

- Four named policies replace the former feature-specific policies: `auth`
  (10/min), `refresh` (30/min), `health-ready` (10/min), and `global` (100/min).
- Upstash Redis REST is called with `fetch`; no additional Redis client package
  is needed.
- `/health/live` is intentionally unthrottled and DB-free.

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
