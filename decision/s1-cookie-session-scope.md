# S1 — Scope `cookie-session` to `/auth`

## Context

`cookie-session` stores the signed OAuth state and PKCE verifier during
`GET /auth/google`, and the callback reads them from the same cookie. No other
route uses the session.

## Decision

Mount the existing middleware only on `/auth`:

```ts
app.use('/auth', cookieSession({ /* unchanged options */ }));
```

The cookie name, signing secret, security flags, and max age are unchanged.

## Alternatives considered

- Keeping the middleware global adds cookie parsing and signing work to health,
  static, and user-profile requests that never read the session.
- Replacing `cookie-session` with a custom state store would change the OAuth
  flow and increase risk for little benefit.

## Trade-offs

- `req.session` is unavailable outside `/auth`; no retained route reads it there.
- Non-auth responses cannot receive the OAuth state `Set-Cookie`.
- OAuth and refresh cookie behaviour is unchanged.

## Verification

- `GET /health/live` and `GET /` return no `Set-Cookie`.
- `GET /auth/google` still sets the signed `oauth-state` cookie and starts the
  flow with state and S256 PKCE.
- `npm test`, `npm run build`, and `npm run lint` pass.
