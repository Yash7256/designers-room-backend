# Designers Room MCP

Designer's Room exposes a remote [Model Context Protocol](https://modelcontextprotocol.io)
server at `POST /mcp`. MCP clients can connect with OAuth or a scoped personal
access token to inspect palettes, generate design tokens, and create or update
palettes in the signed-in user's account.

The server is stateless and uses JSON-RPC over Streamable HTTP. It does not open
an SSE stream. OAuth uses authorization code with PKCE S256, short-lived access
tokens, and rotating refresh tokens.

## Authentication

MCP clients must **never** use the web app's session access token. OAuth-capable
clients should sign in through the Designer’s Room consent screen. For clients
that only support static bearer headers, create a dedicated MCP token in
**Integrations → MCP** or through the token API below.

- Raw tokens start with `drm_` and are shown exactly once.
- Only a SHA-256 hash is stored. Losing a token means revoking it and creating a
  new one.
- Tokens can be read-only or read-write and can be revoked at any time.
- Tokens expire. The default maximum lifetime is 90 days and is controlled by
  `MCP_TOKEN_TTL_DAYS` (1–365). A shorter lifetime can be requested when the
  token is created; the server never issues a longer one.
- Each user can have up to 20 active tokens.

Send the token on every MCP request:

```http
Authorization: Bearer drm_...
Content-Type: application/json
```

Invalid, expired, revoked, or app-session tokens receive `401 Unauthorized` with
`WWW-Authenticate: Bearer realm="designers-room-mcp"`.

### Token management API

These endpoints require the normal web session JWT, not an MCP token.

| Method   | Path              | Purpose                                              |
| -------- | ----------------- | ---------------------------------------------------- |
| `GET`    | `/mcp/tokens`     | List tokens (prefix, scopes, last use, expiry only)  |
| `POST`   | `/mcp/tokens`     | Create a token; the raw value is returned once       |
| `DELETE` | `/mcp/tokens/:id` | Revoke a token (idempotent `204 No Content`)         |

Create request:

```json
{
  "name": "Claude Desktop",
  "scopes": ["read", "write"],
  "expiresInDays": 30
}
```

`scopes` defaults to `["read", "write"]`. Valid scopes are `read` and `write`.
The response contains the `drm_...` token plus `warning`; store it immediately.
Listing tokens never returns the raw value or hash.

## Transport

OAuth metadata is published at `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-authorization-server`. Dynamic client registration is
available at `POST /oauth/register`; authorization redirects to the Designer’s
Room consent screen. Token and revocation endpoints are `POST /oauth/token` and
`POST /oauth/revoke`. OAuth clients must use PKCE with S256. Access tokens last
15 minutes and rotated refresh tokens last 30 days.

- `POST /mcp` — one JSON-RPC request per call. Responses are JSON.
- `GET /mcp` — `405 Method Not Allowed` with `Allow: POST, DELETE`; this server
  has no SSE stream.
- `DELETE /mcp` — `204 No Content`; there is no server-side session to close.

The server accepts clients that request `2025-06-18`, `2025-03-26`, or
`2024-11-05` and replies with the requested version, falling back to
`2025-03-26` for anything else. Successful `initialize` responses include the
negotiated version in the `MCP-Protocol-Version` response header.

Supported JSON-RPC methods:

- `initialize`
- `notifications/*` (acknowledged with `202 Accepted`)
- `ping`
- `tools/list`
- `tools/call`

`tools/list` only returns tools allowed by the token's scopes. Calling a tool
outside the token's scopes returns an MCP tool error and performs no write.

MCP requests are rate limited to 120 requests per minute per token. Requests
without a valid MCP token are limited per IP address.

## Client setup

Use the deployed API origin followed by `/mcp`:

```text
https://api.anviklabs.site/mcp
```

For local development, use the local backend origin, for example
`http://localhost:3000/mcp`.

### Clients with native remote MCP and bearer headers

```json
{
  "mcpServers": {
    "designers-room": {
      "url": "https://api.anviklabs.site/mcp",
      "headers": {
        "Authorization": "Bearer drm_REPLACE_WITH_YOUR_TOKEN"
      }
    }
  }
}
```

Some clients call this a "remote", "HTTP", or "streamable HTTP" server. Use the
same URL and authorization header in their configuration UI.

### Clients that only launch stdio servers

Bridge the remote endpoint with a stdio-to-HTTP proxy such as `mcp-remote`:

```json
{
  "mcpServers": {
    "designers-room": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://api.anviklabs.site/mcp",
        "--header",
        "Authorization: Bearer drm_REPLACE_WITH_YOUR_TOKEN"
      ]
    }
  }
}
```

Keep the token out of committed configuration files. Prefer the client's secret
store or an environment variable where it supports one.

## Tools

Read tools require the `read` scope. Write tools require the `write` scope.

| Tool                        | Scope | Description                                                        |
| --------------------------- | ----- | ------------------------------------------------------------------ |
| `list_color_systems`        | read  | List the user's palettes with pagination.                          |
| `get_color_system`          | read  | Get a palette, its validated config, and its app URL.              |
| `get_color_tokens`          | read  | Generate scale and semantic tokens for light or dark mode.         |
| `list_color_system_versions`| read  | List saved versions and review status, newest first.               |
| `get_palette_schema`        | read  | Explain config v1, allowed values, overrides, and a valid example. |
| `check_color_contrast`      | read  | Check WCAG contrast for two HEX colors and suggest a fix.           |
| `suggest_palette_changes`   | read  | Suggest a foreground color that reaches WCAG AA.                   |
| `export_color_system`       | read  | Export CSS, Tailwind, DTCG, or Figma interchange text.             |
| `create_color_system`       | write | Create a palette from brand colors or a complete config.            |
| `update_color_system`       | write | Update name, visibility, or config; optionally save a version.      |
| `delete_color_system`       | write | Permanently delete one of the user's palettes.                      |
| `fork_color_system`         | write | Copy an accessible public palette into the user's account.          |

Writes are attributed to the token's owner and use the same audit log,
validation, quota, and cache invalidation as the web app.

### Create from brand colors

```json
{
  "name": "Sunset",
  "brandColors": {
    "primary": "#f97316",
    "secondary": "#fb7185",
    "accent": "#facc15",
    "harmonyMode": "analogous",
    "neutralTint": "warm",
    "lightTheme": true,
    "darkTheme": true,
    "engineVersion": 2
  }
}
```

`name` and `brandColors.primary` are required. `visibility` is `private`
(default), `unlisted`, or `public`. `harmonyMode` and `neutralTint` must be one
of the values returned by `get_palette_schema`. At least one theme mode must be
enabled.

### Create or update from a complete config

Prefer `brandColors` for a new palette. When editing, call `get_color_system`,
change the returned `config`, and pass the complete object to
`update_color_system`; config replacement is not a partial merge.

```json
{
  "name": "Sunset",
  "config": {
    "schemaVersion": 1,
    "baseColors": {
      "primary": "#f97316",
      "secondary": null,
      "accent": null
    },
    "harmonyMode": "analogous",
    "overrides": { "primary.600": "#c2410c" },
    "locks": [],
    "themeModes": { "light": true, "dark": true },
    "neutralTint": "warm"
  }
}
```

`update_color_system` requires at least one of `name`, `visibility`, or
`config`. Set `"snapshot": true` with a `config` to write an immutable version.

### Read and export

`get_color_tokens` returns the full scale for the requested theme and returns an
error if that theme is disabled. `export_color_system` supports `css`,
`tailwind-v4`, `dtcg`, `figma`, and the API aliases `tailwind`, `json`,
`css-variables`, `tailwind-v3`, and `design-tokens`.

Figma export is an interchange document containing enabled light and dark themes
and editable variables. It does not write directly into a Figma file. Direct
Figma Variables API access would require file-level Figma scopes, which this
integration does not request.

For V2 palettes, each exported Figma variable's `value` remains an sRGB hex
fallback. The optional `sourceColor` field carries supplementary Display P3
components for importers that understand this extension. This metadata does not
make the variable value a native Display P3 Figma variable; existing importers
that read only `value` continue to receive the sRGB fallback.

## Safety notes

- Tool inputs are validated with the same config validator used by the API.
- Palette reads are limited to the token owner's data, except that public
  palettes can be forked and their versions can be listed.
- Tool errors do not mutate data. An invalid config or out-of-scope tool call
  returns an MCP tool error and no write occurs.
- Never paste a web session token into an AI client. Revoke any MCP token that
  may have been exposed.
- `get_palette_schema` is the source of truth for allowed roles, shades, and
  override keys; a client should not invent token values.
