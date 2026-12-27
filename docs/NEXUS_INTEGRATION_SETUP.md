# Orbit ↔ Nexus integration: Orbit-side setup

Orbit's optional Nexus integration is deliberately isolated from Orbit's native authentication and workspace operations.

## Orbit configuration

Set these server-side Vercel environment variables for the Orbit deployment:

- `NEXUS_INTEGRATION_SECRET`: at least 32 random characters; use the same value only in the corresponding Nexus service configuration. Never expose it to the browser.
- `NEXUS_WEB_ORIGIN`: Nexus web origin, normally `https://app.nexusabion.com`.
- `ORBIT_WEB_ORIGIN`: Orbit's canonical web origin. Used to validate the return URL.

Do not put secrets in GitHub, source code, client-side `VITE_*` variables, or logs. Use separate secrets for preview/staging and production. Rotation requires both services to be updated in a coordinated window; a future key-ID registry should replace the single-secret bootstrap.

## Database migration

Apply `db/migrations/011_nexus_optional_linking.sql` through the existing Orbit migration process only after checking the target database and confirming the migration has not already been applied. It creates only Orbit-owned tables and revokes browser-role access. It does not alter existing customer data, workspaces, subscriptions or auth.

## Routes in this change

- `GET /api/integrations/nexus/status` — Orbit-native Supabase bearer token; returns only the caller's own active link status.
- `POST /api/integrations/nexus/link-intents` — Orbit-native Supabase bearer token; caller must be workspace owner/admin. Creates a ten-minute, one-use intent.
- `GET /api/integrations/nexus/link-intents/:id` — Nexus service-authenticated inspection; the one-time request value is supplied in `X-Nexus-Link-Request`.
- `POST /api/integrations/nexus/link-intents/:id/complete` — Nexus service-authenticated completion.
- `POST /api/integrations/nexus/links/:id/revoke` — Nexus service-authenticated revocation.

Service requests use HMAC-SHA256 over timestamp, nonce, method, path and canonical JSON body, joined by newline characters. Completion must also include the original one-time `request` value in its signed JSON body; Orbit verifies its hash before linking. Expired replay nonces are pruned as new signed requests arrive. Headers: `X-Nexus-Timestamp`, `X-Nexus-Nonce`, `X-Nexus-Signature`. Timestamp tolerance is five minutes and a nonce is single-use. The signature function is exported from `server/nexus-integration.mjs` for the Nexus implementation and tests.

## Deliberate limitations

This is the Orbit-side foundation, not the complete product integration. Nexus approval UI and service client are not yet implemented. Workspace mapping, launch grants, task hand-off, UI controls and end-to-end staging tests remain subsequent steps. Orbit continues to work normally when these routes are unused or the Nexus service is unavailable.
