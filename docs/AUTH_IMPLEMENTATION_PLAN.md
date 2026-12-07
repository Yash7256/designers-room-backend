# Auth API — final implementation record

Google OAuth is the primary login/signup mechanism. Figma OAuth is an optional
secondary provider (`current_user:read` scope only) that can create and link
non-admin accounts. Former product modules, content, seed/import scripts, email
delivery, and object storage remain removed. Authenticated design-system
persistence and public sharing were added later as a separate, strictly scoped
API surface.

## Kept routes

| Method | Path | Purpose |
| ------ | ---- | ------- |
| GET | `/` | Static HTML service descriptor (`X-Robots-Tag: noindex`) |
| GET | `/health/live` | DB-free liveness check |
| GET | `/health/ready` | Database readiness check |
| GET | `/auth/google` | Start Google OAuth |
| GET | `/auth/google/callback` | Complete Google OAuth |
| GET | `/auth/figma` | Start Figma OAuth (when configured) |
| GET | `/auth/figma/callback` | Complete Figma OAuth |
| POST | `/auth/refresh` | Rotate the refresh cookie and issue an access token |
| POST | `/auth/logout` | Revoke the current refresh session |
| POST | `/auth/logout-all` | Revoke all refresh sessions |
| GET | `/internal/cleanup` | Scheduled cleanup (bearer `CRON_SECRET`) |
| GET | `/users/me` | Read own profile |
| PATCH | `/users/me` | Update own display name |
| GET/POST | `/design-systems` | List/create own design systems |
| GET/PATCH/DELETE | `/design-systems/:id` | Manage own design system |
| POST | `/design-systems/:id/fork` | Fork an own or public system |
| GET | `/design-systems/:id/export` | Generate a server-side export |
| GET | `/presets` | Curated color presets |
| GET | `/s/:slug` | Public design system view |

There is no email/password register endpoint, no MFA/TOTP, and no waitlist.

## Security decisions

### Transport and hosts

- Canonical frontend origin: `https://designersroom.anviklabs.site`.
- API origin: `https://auth.anviklabs.site`.
- `vercel.json` issues 301 redirects from `designersroom.vercel.app` and
  `www.designersroom.anviklabs.site` to the no-www canonical host. Vercel's CDN
  performs the HTTP-to-HTTPS upgrade.
- Production CORS is locked to exactly the canonical frontend origin.
  Wildcards, localhost, and extra origins fail validation.

### Cookies and CSRF

- The refresh cookie is `__Host-refresh`: `HttpOnly`, `Secure`, `SameSite=Lax`,
  host-only, `Path=/`. `SameSite=None` is never used.
- `POST /auth/refresh` and `POST /auth/logout` check `Origin`/`Referer` against
  the same production allowlist. Missing or disallowed origins receive `403`.
- A non-sensitive, JavaScript-readable `logged_in=1` hint cookie is scoped to
  the parent domain so the web origin can skip refresh calls for anonymous
  visitors. It contains no token and is cleared on logout.

### OAuth

- State is signed with `OAUTH_STATE_SECRET` and stored in a short-lived
  `oauth-state` cookie; the callback value must match that cookie.
- PKCE uses S256 (`code_challenge_method=S256`) with the verifier bound to the
  same OAuth state cookie.
- Login requires Google to report `email_verified: true`.
- Production requires `GOOGLE_CALLBACK_URL` to equal
  `https://auth.anviklabs.site/auth/google/callback` exactly.
- Figma is optional. When `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, and
  `FIGMA_CALLBACK_URL` are all set, login works through the same signed state
  cookie with S256 PKCE. Production requires the callback to equal
  `https://auth.anviklabs.site/auth/figma/callback` exactly; setting only some of
  the three variables fails startup.
- Figma accounts are matched by the stable Figma user id and, for first-time
  logins, linked to an existing account with the same email. Figma has no
  `email_verified` claim, so the only email-based linking is to an existing
  account; Figma accounts are never ADMIN-eligible.

### Tokens and authorization

- Access tokens are HS256 JWTs, expire after 15 minutes, and are returned only
  in the JSON body. Clients keep them in memory and send `Authorization: Bearer`.
- Refresh tokens are stored as SHA-256 digests. An encrypted successor value
  allows safe refresh retries only during the configured grace window; it is
  never replayed after revocation or outside that window. The ciphertext stays
  at rest with its parent row until that expired token row is cleaned up.
  Out-of-window reuse detection, family revocation, absolute expiry, and
  `logoutAll` are kept.
- `JWT_SECRET`, `OAUTH_STATE_SECRET`, `REFRESH_TOKEN_SECRET`, and `CRON_SECRET`
  are distinct, at least 32 characters, and required in production. Placeholder
  values and repeated-character fillers are rejected.
- The ADMIN role is stored in the database. On the first successful admin login,
  the Google `sub` is pinned in `adminGoogleId`; later logins must present the
  same subject. Mismatches are rejected and audited. A Figma login is rejected
  for any ADMIN account, so the Google pin remains authoritative.
- The global `RolesGuard` audits admin route decisions. The global
  `ValidationPipe` uses `whitelist`, `forbidNonWhitelisted`, and `transform`.
  `/users/me` returns `UserProfileDto`, never the raw Prisma record.

### Rate limits and caching

- Optional Upstash Redis shares throttler counters across instances. Without it,
  throttling falls back to per-instance memory and is not globally coordinated.
- `/auth/*` is limited to 10/min, `/auth/refresh` to 30/min,
  `/health/ready` to 10/min, and everything else to 100/min.
- `/health/live` is exempt from throttling so liveness never depends on Redis or
  PostgreSQL.
- All responses default to `Cache-Control: no-store`; `/auth/*` and `/users/*`
  receive stronger private no-store headers.
- The static root carries `X-Robots-Tag: noindex`. Swagger is registered only
  outside production. Compression is off by default and dynamically imported.
- Authz profiles use a short in-process cache with an optional shared Redis L2;
  Redis failures fail open.

### Data and cleanup

- The Prisma schema keeps only `Role`, `User`, `RefreshToken`, and `AuditLog`.
- A forward migration drops legacy product tables and enums with `IF EXISTS`.
- Existing migration history is preserved; migration files are never rewritten.
- `GET /internal/cleanup` deletes expired refresh tokens and audit entries older
  than `AUDIT_RETENTION_DAYS` (365 by default). Vercel Cron invokes it daily;
  persistent servers use the in-process Nest scheduler.

## Verification gates

Run before merging or deploying:

```bash
npm run prisma:generate
npm test
npm run build
npm run lint
```

End-to-end tests additionally require a reachable PostgreSQL database and a
fully populated validated environment.
