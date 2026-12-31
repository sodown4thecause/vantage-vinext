# Google Search Console integration

Read-only Search Console access for a Vantage workspace, used by the SEO lane
and the agent MCP tools. It never writes to Search Console.

## Google Cloud setup

In the Google Cloud project that owns the OAuth client:

- **Google Search Console API** (`searchconsole.googleapis.com`) is enabled.
- **OAuth client** `Vantage Web` (Web application), authorised redirect URIs:
  - `http://localhost:3000/api/integrations/google-search-console/callback`
  - `https://contextfor.dev/api/integrations/google-search-console/callback`
- Scopes requested at connect time: `https://www.googleapis.com/auth/webmasters.readonly`
  (plus `access_type=offline` and `prompt=consent` so Google returns a refresh token).
- Consent screen is External + Testing. Google accounts
  need to be added as test users, or the app published/verified. Add any new
  staging callback URI to the OAuth client before deploying it.

The OAuth client ID and secret are configured locally in `.env.local`
(gitignored). They are **not** set as Cloudflare Worker secrets yet.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `GOOGLE_OAUTH_CLIENT_ID` | Google OAuth web client ID |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Google OAuth web client secret |
| `GSC_TOKEN_ENCRYPTION_KEY` | Base64 32-byte key for AES-256-GCM token encryption |
| `GSC_OAUTH_REDIRECT_URI` | Optional override for the callback URL (defaults to request origin + callback path) |

Generate a key with:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Rotating `GSC_TOKEN_ENCRYPTION_KEY` makes existing stored refresh tokens
unreadable; those workspaces must reconnect Search Console.

## Storage

Table `google_search_console_connections` (migration `0018_google_search_console_connections.sql`)
is keyed by `(workspace_id, user_id)` and stores:

- `encrypted_refresh_token` — AES-256-GCM ciphertext (`v1.<iv>.<ciphertext>`),
  AAD `vantage:gsc:refresh-token:v1`
- `selected_site_url` — the property selected by the user (nullable until chosen)
- `scopes` — scopes granted by Google (`text[]`)
- `connected_at`, `updated_at`

## Routes

- `GET /api/integrations/google-search-console/connect?workspaceId=...` —
  requires a signed-in workspace member; redirects to Google OAuth with PKCE S256
  and an encrypted HttpOnly state cookie bound to the user/workspace. Optional
  `returnTo` is `seo` (default) or `onboarding`, anything else is rejected. It is
  sealed inside the state cookie and is never a URL.
- `GET /api/integrations/google-search-console/callback` — verifies the state
  cookie and session, exchanges the code, encrypts the refresh token, upserts
  the connection, and redirects to the property picker, or to the onboarding
  chat at `/workspace` when the flow started there. Errors go back the same way.
- `GET /api/integrations/google-search-console/sites?workspaceId=...` — refreshes
  the access token and calls `GET https://www.googleapis.com/webmasters/v3/sites`;
  returns `{ connected, selectedSiteUrl, properties }`.
- `POST /api/integrations/google-search-console/sites` — body
  `{ workspaceId, siteUrl }`; verifies the property is still returned by Google
  for the connected account (and not `siteUnverifiedUser`) before storing it,
  then runs a first sync. A failed sync leaves the selection in place.
- `GET /workspace/seo/google-search-console?workspaceId=...` — property picker UI.

## Sync

`syncSearchConsole(workspaceId, userId)` in
`lib/integrations/google-search-console/sync.ts` uses that user's own connection
and selected property. It runs when a property is selected; nothing schedules it
yet.

- Current window: 28 days ending three days ago (UTC), because Search Console
  takes a few days to finish a day. Previous window: the 28 days before it.
- Both are fetched by `query` and `page`, at most 1,000 rows each, and upserted
  into `gsc_query_snapshots`, which `functions/gscopportunities.ts` reads. That
  table is in the unapplied migration `drizzle/pending/0020_gsc_snapshots.sql`;
  until it is applied only the summary below is saved.
- A short text summary is saved as workspace evidence (source `search_console`).
  It replaces the previous one and expires after 8 days.

## Agent tools

Both require the `vantage.search_console` MCP scope and are scoped to the credential's
workspace and user:

- `list_gsc_properties()` — connected status, selected property and available
  Search Console properties.
- `gsc_performance(siteUrl, startDate, endDate, dimensions)` — calls
  `POST /webmasters/v3/sites/{siteUrl}/searchanalytics/query`. `siteUrl` defaults
  to the selected property; dates are `YYYY-MM-DD`; dimensions default to
  `["query"]` and allow `query`, `page`, `country`, `device`, `date`,
  `searchAppearance` (max 4).

No access token or refresh token is returned by any route or tool. Google
`invalid_grant` responses surface as `reauth_required` so the user can reconnect.
