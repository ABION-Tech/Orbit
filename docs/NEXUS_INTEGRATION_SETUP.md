# Orbit ↔ Nexus integration: Orbit-side setup

Orbit's optional Nexus integration is deliberately isolated from Orbit's native authentication, workspace operations and direct subscriptions. Orbit remains standalone-first.

## Orbit configuration

Set these server-side Vercel environment variables for the Orbit deployment:

- `NEXUS_INTEGRATION_SECRET`: at least 32 random characters; use the same value only in the corresponding Nexus service configuration. Never expose it to the browser.
- `NEXUS_WEB_ORIGIN`: Nexus web origin.
- `ORBIT_WEB_ORIGIN`: Orbit's canonical web origin. Used to validate the return URL.

Do not put secrets in GitHub, source code, client-side `VITE_*` variables, or logs. Use separate secrets for preview/staging and production. Rotation requires both services to be updated in a coordinated window; a future key-ID registry should replace the single-secret bootstrap.

## Database migration

Apply `db/migrations/011_nexus_optional_linking.sql` through the existing Orbit migration process only after checking the target database and confirming the migration has not already been applied. It creates only Orbit-owned tables and revokes browser-role access. It does not alter existing customer data, workspaces, subscriptions or auth.

## Routes in this change

- `GET /api/integrations/nexus/status` — Orbit-native Supabase bearer token; returns only the caller's own active link status.
- `POST /api/integrations/nexus/link-intents` — Orbit-native Supabase bearer token; any active member of the selected Orbit workspace may initiate a personal identity link. Creates a ten-minute, one-use intent.
- `GET /api/integrations/nexus/link-intents/:id` — Nexus service-authenticated inspection; the one-time request value is supplied in `X-Nexus-Link-Request`.
- `POST /api/integrations/nexus/link-intents/:id/complete` — Nexus service-authenticated completion after the user explicitly approves their identity link in Nexus.
- `POST /api/integrations/nexus/links/:id/revoke` — Nexus service-authenticated revocation.

Service requests use HMAC-SHA256 over timestamp, nonce, method, path and canonical JSON body, joined by newline characters. Completion must also include the original one-time `request` value in its signed JSON body; Orbit verifies its hash before linking. Expired replay nonces are pruned as new signed requests arrive. Headers: `X-Nexus-Timestamp`, `X-Nexus-Nonce`, `X-Nexus-Signature`. Timestamp tolerance is five minutes and a nonce is single-use. The signature function is exported from `server/nexus-integration.mjs` for the Nexus implementation and tests.

## User experience and security

- Orbit Settings → Nexus connection starts the optional link flow and displays the caller's own connection status.
- Nexus presents an explicit approval page. The user must be authenticated to Nexus and approve linking their own identity.
- The one-time proof is carried in the URL fragment, not the HTTP query string. Nexus clears it from browser history and preserves the pending approval through login for a short session window.
- Nexus Account settings lists the user's Orbit connection and provides a disconnect action.
- Identity linking is personal. It does not map organisations/workspaces, merge databases, move customer data, or change billing/subscriptions.
- Any active Orbit workspace member may link their own identity. Organisation/workspace mapping remains a separate action requiring authorised approval on both sides.
- Active identity links are one-to-one on both products. Completion and revocation are idempotent; service requests are authenticated and replay-protected.

## Validation and rollout

Both changes are in draft pull requests and have Vercel preview deployments. Nexus CI has passed. Orbit CI is still running on the latest commit. End-to-end staging validation has not yet been completed.

Before enabling the integration in staging, configure matching high-entropy service secrets and the correct web/API origins in preview/staging environments only. Then verify login return, explicit approval, connection status, disconnect/revocation, expiry, replay rejection, duplicate-link prevention and workspace membership checks.

No production environment variables were changed, no production migration was run, and no production deployment was made in this change.

## Deliberate limitations

Organisation/workspace mapping, room-launch/session exchange, campaign-to-task hand-off, unified billing and production enablement are not implemented in this milestone. Orbit continues to work normally when these routes are unused or the Nexus service is unavailable.
