# ORBIT change log

## v0.12.0: working data and Facebook publishing combined (17 Dec 2026)
- Two builds made in parallel from v0.10.0, each labelled v0.11.0 and each with its own migration 008, were merged. Nothing had been deployed, so the migrations were renumbered: 008_workspace_state.sql, then 009_publishing.sql. Do not apply either old 008 to a database that already has it; use a fresh project (the case today).
- Conflicts resolved by hand in server/api.mjs (route pattern now allows channels and state), public/index.html (the "Loading your workspace" guard plus the publishing controls) and tests/db.test.mjs (migration list, both new tests). Eleven other files merged without conflict.
- Tests after the merge: 63 with Postgres, all passing (56 before either change, +1 workspace state, +6 publishing). The jsdom publishing screen test (9 checks) passes on the merged page.
- NOT run on the merged build: the Playwright suites (tests/browser/signed-in.mjs, integrations.mjs); a real browser cannot be installed in the build sandbox. Run `npm run test:browser` once somewhere with Chromium before relying on the dashboard.
- NOT tested: real Facebook (fake Graph API only), real Supabase, Vercel, Resend, a real AI provider.

## Included in v0.12.0: the rest of the working data moves to the workspace (built as v0.11.0)
- Fixed: the side menu now scrolls on short screens.
- Migration 008. Approvals entries, activity log, settings, mode, social plan settings, channels, interactions, outreach and form fields are saved per workspace. Theme and view choices stay on the device.
- The activity log is editable by writers, so it is not an audit log. Data already in a browser is not copied over.
- Not tested: a browser test for reload or two-person conflicts on this data.

## Included in v0.12.0: first publishing adapter, Facebook Page text posts (built as v0.11.0)
- Migration 009 (numbered 008 before the merge). New table channel_connections: a platform credential per workspace and platform, stored encrypted (AES-256-GCM, key CHANNEL_SECRET_KEY, bound to its workspace and platform). Signed-in users can see who is connected, never the credential, and cannot write the table.
- The database now decides who may publish: only the server's privileged connection can set the statuses publishing, posted or failed, or a platform_post_id. A post is posted if and only if it has an id; the id is unique and can never change; posted is final. Table grants on content_items were made explicit so the column limits hold on any platform default.
- CREATED server/secretbox.mjs, server/publishers/facebook.mjs (adapter contract: compose, verify, publish, exists; every failure is rejected, auth, unknown or unsupported), server/publishing.mjs (claim, finish, resolve). MODIFIED server/db.mjs (asPublisher), server/api.mjs (GET/PUT/DELETE /channels/:platform, POST /channels/:platform/verify, POST /content/:id/publish, POST /content/:id/resolve), server.mjs, server/integrations.mjs.
- Rules kept: only an owner or administrator publishes; a post is claimed (status publishing) before Facebook is called, so a second press cannot post twice; only a Facebook answer containing a post id makes a post posted; a clear refusal makes it failed; no clear answer leaves it publishing and is never retried; resolving as posted needs Facebook to confirm the id.
- MODIFIED public/index.html: Connect form on Integrations (token is a password field, cleared after use, never shown again), Publish now with a confirmation step, "Posted by ORBIT" label with the platform id, Publishing hold with Resolve.
- Tests: +6 server tests (+5 adapter and sealing unit tests, +1 large publishing flow test); new jsdom screen test tests/browser/publishing-ui.mjs (9 checks). Mutation checks: letting editors publish, treating "unknown" as failed, letting the database accept user-set publisher statuses, and skipping the status check on claim each fail a test.
- NOT tested: real Facebook (only a fake Graph API), a real browser (jsdom only; the older Playwright tests were not run), real Supabase, a real AI provider.
- Open: text posts only; no scheduler, so Scheduled does not post; no key rotation; no connection history; hand-typed numbers cannot be saved on ORBIT-published posts until the results feature exists.

## v0.9.0: verified Business profile reaches the AI
- Migration 006. An owner or admin verifies one version of the profile; any edit cancels it. The database enforces both.
- When verified, name, location, industry, website, products, prices and customers are sent with verified Knowledge. Revenue, budget, challenges, growth goal and channels are not.
- Not tested: the Verify button in a browser, and how a real model uses the facts.

## v0.10.0: growth plan written and saved in the workspace
- Migration 007. "Write my plan" uses the verified profile and Knowledge; the draft is saved, and an owner or admin approves it. A new draft replaces the old one (no history).
- Not tested: the new buttons in a browser, or a real AI provider.

## START HERE (next session)
Source of truth is this folder (orbit-ai). Read this file first, then README.md.
- State: v0.12.0 (working data in the workspace, migration 008, plus Facebook Page publishing, migration 009). Before it: v0.10.0 (growth plan written and saved, migration 007). Increment 3 part 3 done: Business profile saved in the workspace (migration 005). Before it: invite emails through Resend (v0.7.1), Team and invites (v0.7.0), Increment 3 part 2 done: Team list, invites and member management (migration 004). Before it: Knowledge-aware drafting (v0.6.0), QA gate (v0.5.0), recorded, capped AI tasks (part 1) and the dashboard wired for sign-in, role, Knowledge and Social posts (1b). All tested locally (real Postgres 16, real browser, STUBBED Supabase Auth, MOCK AI). Not yet run on real Supabase, Vercel or a real AI provider.
- Deployment kit is ready (see DEPLOY.md; expects migrations 001 to 009). Hand DEPLOY.md to the deploying agent once the owner provides GitHub, Supabase, Vercel access and an AI key with a spend limit.
- Next build step: (1) done in v0.6.0, see below. (2) done in v0.7.0, see below; (3) done in v0.8.0. Profile to AI done in v0.9.0. Growth plan done in v0.10.0. Next:, then (4) the first publishing adapter. (3) DONE in v0.11.0: publisher adapter interface with one real channel (Facebook Page text posts), the only thing allowed to set platform_post_id. Not yet run against real Facebook. Item 5 (browser-only state to the server) is done in v0.12.0 except the Roles and rights table and theme. Still to do: first live deployment, a scheduler, metrics (self-reported first, then pulled from a channel), more adapters.
- Run tests: `npm test` (server), `TEST_DATABASE_URL=postgres://user:pass@host:5432/orbit_test npm test` (adds the database tests; the database name must contain "test" because the test wipes it), `npm run test:browser` (Playwright; the signed-in test needs TEST_DATABASE_URL too; set CDN_DIR if CDNs are blocked).
- Nothing external exists or was used: no Supabase project, no AI key, no hosting, no platform accounts. Do not assume any.
- Rules to keep: never show an integration as connected without server proof; never mark posted without a platform post id; approval and posting stay human-gated; the server decides, the screen follows.

## v0.8.0: Business profile saved in the workspace (16 Dec 2026)
- CREATED db/migrations/005_business_profile.sql: one row per workspace (data, version, updated_by, updated_at). Members read it; owner, admin and editor write it (row-level security). Authors cannot be forged and the row cannot move workspaces.
- MODIFIED server/api.mjs: GET /api/w/:id/profile and PUT /api/w/:id/profile. PUT keeps only known fields (trimmed, length-limited, channels from the known list; anything else is dropped), refuses a viewer (403), and refuses a save made from an out-of-date copy (409, version check under a row lock). First save is version 0 to 1.
- MODIFIED public/index.html: signed in, the profile is loaded from the server and saved on "Save profile"; nothing about it (or the growth plan) is read from or written to the browser's storage, so one device can't leak a profile into another workspace. Viewers see the profile without an Edit button. A conflict shows "changed by someone else" and reloads the server's copy. Overview's "Tell ORBIT about your business" banner now follows the real profile.
- Tests: 52 with Postgres (+3: save/version/clean, roles and isolation, database-level refusals); browser signed-in 17 (+3: save and reload, conflict, viewer read-only). Mutation checks: removing the version check, the viewer check, or the write policy each fails tests.
- Open: the profile is not sent to the AI yet (deliberately: a profile is unverified text, so it needs a rule like Knowledge's verified-only). No edit history. Growth plan still local only. A person who is typing a long edit loses it if the page reloads (drafts are not kept).

## v0.7.1: automatic invite email through Resend (16 Dec 2026)
- CREATED server/mailer.mjs: one HTTPS call to Resend; configured only when RESEND_API_KEY, MAIL_FROM and an http(s) APP_URL are all set. The link is built from APP_URL, never from the request's Host header. Errors never include the key or the provider's reply. Names in the email are HTML-escaped.
- MODIFIED server/api.mjs, server.mjs: creating an invite emails it after the invite is committed. When the email went out the token is NOT returned. When mail is off or fails, the invite exists and the token is returned as a fallback (the dashboard then shows the link). New POST /api/w/:id/invites/:id/resend replaces a pending invite with a new one for the same email and role (old link dies; same role rules). /api/health reports mail configured or not.
- MODIFIED public/index.html: "Invite emailed to ..." message, Resend button on pending invites, fallback link text says why (not set up, or the send failed).
- MODIFIED .env.example, scripts/check-env.mjs (reports the three mail settings, optional), DEPLOY.md.
- Tests: 49 with Postgres (+2: emailed flow with a fake mailer, mailer unit test); browser signed-in 14 (+1: emailed invite, resend, and the emailed link joins). The real Resend service was not called.
- Open: first real send is untested; no bounce or delivery tracking; Resend needs a verified sending domain.

## Increment 3 part 2: Team list, invites, member management (16 Dec 2026)
### CREATED  db/migrations/004_team_invites.sql
- members.email (recorded from the sign-in token at workspace creation or on joining). jwt_email() reads it from the caller's token claims inside the database, so a caller cannot pass someone else's email.
- Table invites (email, role admin/editor/viewer, token stored only as a sha256 hash, 7-day expiry, accepted/revoked stamps). Members with the right role can read it, but not the token_hash column.
- create_invite(ws, email, role): owner or admin only; an admin cannot invite an admin; refuses an existing member, a duplicate pending invite and more than 20 pending invites. Returns the secret token once.
- accept_invite(token): signed-in caller; the token must match, be unused, unrevoked and unexpired, and the email in the caller's sign-in token must equal the invited email. Every failure raises the same error (ORB07), so a token cannot be probed.
- members_guard trigger: one owner per workspace; the owner role cannot be granted, changed or removed (a workspace delete still cascades). Policy mem_leave lets any non-owner remove themselves.
### MODIFIED  server/auth.mjs, server/db.mjs, server.mjs, server/api.mjs
- verifyJwt returns the email claim; asUser passes it to the database; routes: GET /team, PATCH /team/:user (owner, role to admin/editor/viewer), DELETE /team/:user (owner removes others, anyone but the owner leaves), GET/POST /invites, POST /invites/:id/revoke, POST /api/invites/accept. New error codes ORB06 (owner fixed, 403), ORB07 (invite not valid, 400), ORB08 (too many pending, 409).
### MODIFIED  public/index.html
- Signed in, Team > Members shows the real team and invites (no sample people): create an invite (the one-time link is shown once, with Copy), pending invites with Revoke, role changes and Remove for the owner, Leave for the owner's team. An invite link (/#invite=token) is kept through sign-in, taken out of the address bar, accepted after sign-in and the person lands in that workspace; a failed accept shows "Invite not accepted: ..." (also on the workspace screen). The Roles and rights and Access log tabs are unchanged and still device-only.
### MODIFIED  tests, package.json (0.7.0), DEPLOY.md
- tests/db.test.mjs: +8 database tests (47 with Postgres). Wrong account, empty email, made-up and empty tokens fail alike; single use; expiry; revoke rules; admin and editor limits; owner fixed; removal ends access at once; raw SQL cannot read token_hash, add a second owner or add oneself.
- tests/browser/signed-in.mjs: +5 browser tests (13 total): invite, join through the link, wrong account, role change and remove, editor has no Team page.
- Mutation checks: removing the email match, the owner guard or the admin-cannot-invite-admin rule each makes tests fail.
### Not done / open
- No email is sent: the link is passed on by hand. With email confirmation OFF in Supabase, the email check is only as strong as the link's secrecy (see DEPLOY.md).
- Ownership transfer, deleting a workspace, and suspending a member (as opposed to removing) do not exist. Editors and viewers have no Team page, so leaving is API-only for them.
- The Roles and rights matrix is still a local preview; the server uses four fixed roles.
- Members' names are not stored, only emails.
- Still next: Business profile, then the first publishing adapter.

## Increment 3 part 1: Knowledge-aware drafting (16 Dec 2026)
### CREATED  ai/knowledge.mjs
- verifiedFacts (only `verified` records, newest first, max 40 facts / 6000 chars), normalizeFacts (null = not checked), figuresIn / unsupportedFigures. Figures = prices (₦ N NGN $ £ € and others), percentages, numbers with a unit (hours, days, customers, ...), comma-grouped numbers, "500+". Ignored: hashtags, links, years, clock times, phone-like digits, small bare numbers ("5 tips", "Day 3"). Support = the same number appears in verified Knowledge or the form fields, whatever the formatting (5000 = 5,000 = 5k).
### MODIFIED  ai/tasks.mjs
- Week plan and QA prompts carry a `<knowledge>` block (JSON, `<` escaped so a fact cannot close the block) and the system prompt now says: use only <business> and <knowledge>, never state a fact in neither.
- Week plan: a figure outside verified Knowledge and the form adds the warning "Figure not in verified Knowledge: X" to that draft.
- QA: the same check runs in the deterministic part, so it forces "revise" whatever the model says. This also holds the approval gate for such a post.
- When knowledge is not provided at all (local mode, no workspace) nothing is checked against it. An empty list (workspace with no verified facts) supports nothing.
### MODIFIED  server/ai-run.mjs, server.mjs
- The server loads the workspace's verified records itself (row-level security applies) and overwrites any `knowledge` field the browser sends. The open /api/ai/* route deletes it. Responses carry `knowledge_used` (number of facts sent).
### MODIFIED  public/index.html
- Signed in, the confirmation after "Plan my week" says how many verified facts were used, or that there were none. (Found by the browser test: the existing "AI task recorded" toast was overwritten at once by the drafts toast, so that note was never visible for week plans. It is now part of the drafts message.)
### CREATED  tests/knowledge.test.mjs (9 tests, no database)
### MODIFIED  tests/db.test.mjs (+1, 15 database tests), tests/browser/signed-in.mjs (assertion added), package.json (0.6.0), README.md, DEPLOY.md
- The database test uses a capturing provider and checks what the AI really receives: the verified fact is present; an unverified fact, an assumption, another workspace's verified fact, an editor's unverified fact and a forged browser `knowledge` field are all absent. Then: a saved post with an unlisted price is revised and the gate refuses it; after the owner verifies the price the same wording passes and can be sent. Mutation checks (verified filter removed; browser field trusted) make this test fail.
### Test results
- npm test with Postgres 16: 39 pass (9 new Knowledge tests, 15 database tests, 15 other server tests). Without a database: 24 pass, 15 skipped. Browser: integrations 12/12, signed-in 8/8 (stubbed Supabase Auth, mock AI).
### Not done / open
- The figure check matches numbers only: "48 days" passes if Knowledge says "48 hours". Numbers written as words ("twenty percent") are not seen. Non-numeric claims ("free delivery", "best quality") are left to the CLAIM word list and the model.
- A figure that comes only from the form fields is accepted at drafting time but flagged by QA (QA receives product and goal, not the offer or description). The fix is to verify it in Knowledge, which is the intent.
- Whether a real model follows the Knowledge rules is untested; the mock ignores Knowledge.
- Knowledge that is long is cut at 40 facts / 6000 characters, newest first. No relevance ranking yet.
- Still next: real Team list and invites, Business profile, then the first publishing adapter.

## Increment 2 part 2: QA gate (16 Dec 2026)
### CREATED  db/migrations/003_qa_gate.sql
- workspaces.require_qa (default off). Table qa_results (post, task, fingerprint of the checked wording, verdict, score, issues), readable by members, written only by record_qa (caller must own a running QA task, post must be unchanged since it was read). content_guard now refuses pending_approval when the rule is on and the latest check is missing, failed, or for different wording (409).
- Members can now update only workspaces.name and require_qa (the AI cap is no longer member-editable).
### MODIFIED  server/ai-run.mjs, server/api.mjs, server/db.mjs
- QA with content_ids: the server reads the saved posts and records results. PATCH /api/w/:id/settings (owner). /me returns require_qa. Error codes ORB04 (post changed while checked) and ORB05 (gate) map to 409.
### MODIFIED  public/index.html
- Settings > Mode > Approval rule checkbox (owner only). "AI check" button on every draft post (before this, only AI-written drafts could be checked). A manual post's check result is shown without an "AI-written" label. Signed in, checks go through saved posts, after waiting for pending saves.
### MODIFIED  tests/db.test.mjs (+1, 14 database tests), tests/browser/signed-in.mjs (+1, 8 tests), package.json (0.5.0), README.md, DEPLOY.md
### Test results
- npm test with Postgres 16: 29 pass. Without a database: 15 pass, 14 skipped. Browser: integrations 12/12, signed-in 8/8.
### Not done / open
- The gate is enforced when entering pending_approval only. The approver still sees the check result as advice and decides.
- Mock QA is rule-based (needs a call to action and 20+ characters). Real provider behaviour is untested.
- Knowledge-aware drafting not started: the AI still gets only the form fields, not the workspace Knowledge.

## Increment 2 part 1: recorded, capped AI tasks (16 Dec 2026)
Found first: POST /api/ai/* had no sign-in. Anyone who knew the URL could spend the AI budget (only a per-IP rate limit). Closed whenever a database is configured.
### CREATED  db/migrations/002_ai_tasks.sql
- Table ai_tasks (workspace, who, kind week_plan or qa, status running/done/failed, provider, model, tokens in/out, estimated flag, error, small summary). Row-level security, members can read. Users cannot insert or update it; only start_ai_task (owner/admin/editor, outsiders get not found, refuses at the monthly cap including a reserve for tasks still running, fails tasks stuck over 10 minutes) and finish_ai_task (once, only by the starter).
- workspaces.ai_monthly_token_cap, default 200000.
### CREATED  server/ai-run.mjs
- runAiTask: start, call provider, finish. Token use from the provider's own numbers, else about 4 characters per token, flagged estimated. Failures are recorded as failed with the message. aiUsage for the usage endpoint.
### MODIFIED  server.mjs, server/db.mjs
- New routes POST /api/w/:id/ai/week-plan and /qa, GET /api/w/:id/ai/usage. Errors: 401, 403 viewer, 404 outsider, 429 cap, 503 AI not configured (checked before a task is created), 502 provider failure.
- /api/ai/* POST returns 401 when DATABASE_URL is set. Unchanged without a database (local use).
### MODIFIED  ai/providers/openai-compat.mjs, anthropic.mjs
- Report token usage through an optional onUsage callback. No other change.
### MODIFIED  public/index.html
- Signed in, AI plan and AI check go to the workspace routes and show "AI task recorded - N tokens". Fix found by the browser test: the call was in a component without access to the workspace, so it was passed in as a prop.
### MODIFIED  tests/db.test.mjs (+1, now 13 database tests), tests/browser/signed-in.mjs (+1, now 7), package.json (0.4.0), README.md, DEPLOY.md
- Tests cover: open route closed, task recorded done and failed, roles, usage, cap refusal creates no row, forging a task row or tokens by SQL refused, plan drafts reach the server, no browser errors.
### Test results
- npm test with Postgres 16: 28 pass. Without a database: 15 pass, 13 skipped. Browser: integrations 12/12, signed-in 7/7.
### Not done / open
- QA gate (a post can still be approved without QA) and Knowledge-aware drafting: next.
- No money cost, only tokens. The cap is a guard against accidents: a member who calls finish_ai_task directly with their own token can report fewer tokens than were used. The provider's own spend limit is the hard limit.
- QA is still sent the post text by the browser, not read from the server copy, so the result is not yet tied to a saved post.
- A request that fails validation (for example no platform chosen) still leaves a failed task row.
- Not verified on a real provider: token fields, and the 120 s provider timeout against Vercel's 60 s function limit (a slow week plan may be cut off by Vercel; the task is then marked failed after 10 minutes).

## Increment 1b: dashboard wired to the workspace API (15 Dec 2026)
Inspected first: the dashboard already had a sign-in screen and a workspace picker, but they called Supabase tables and edge functions (business_profiles, growth_plans, leads, consents, functions/growth-plan) that this database does not have. With the anon key set (DEPLOY.md step 4) those calls would have failed. Replaced with calls to this server.
### MODIFIED  public/index.html
- New srv() client: sends the access token to /api/..., refreshes it once on 401. Supabase is now used only for sign-in.
- Signed in: workspace list and creation go through /api/workspaces. Role comes from GET /api/w/:id/me (owner=Owner, admin=Administrator, editor=Team Member, viewer=Viewer); the "preview as a role" switch is disabled and the Previewing banner is hidden. Role starts as Viewer until the server answers.
- Knowledge: facts are read from and saved to the workspace. Confirm by an owner/admin saves as verified; by anyone else it saves but shows "Needs confirming" and says an owner or administrator must verify. "Wrong" saves a cleared record.
- Knowledge fix: Live mode no longer shows pre-filled facts as "Confirmed by you" (Online retail, Lagos, 500 leads, "WhatsApp 43% (94 of 218)"). They appear only in Demo mode.
- Social posts: load from the server. Every create, edit, status change, schedule, metric and AI QA result is saved by a diff-based sync, in order. The screen updates first; if the server refuses (409, 403), a message is shown and the screen reloads what the server holds. Edit after approval moves the post back to draft on the server (through approved first when it was scheduled). Posts waiting for approval rebuild the Approvals list after reload. Reloads when the tab becomes visible.
- "I posted it" stays a manual confirmation stored in the post data; the server status is not set to posted.
- Removed: the old Leads screen that read tables this database lacks (the standard Leads screen is used), the profile/plan loading, plan generation and plan approval calls. Business profile and plan are saved in this browser only.
- Sign out reloads the page so one user's data never shows for the next.
- Settings > Mode > Live readiness now says what is saved where.
### MODIFIED  server/api.mjs
- GET /api/w/:id/me. PATCH /api/w/:id/content/:cid (wording or platform changes only in draft; viewers 403; archived or posted 409).
### MODIFIED  server.mjs
- Bug fix: the workspace API shared the 20-per-minute AI limit, so a normal dashboard session returned 429. It now has its own limit of 300 per minute per user. AI routes stay at 20.
### MODIFIED  tests/db.test.mjs
- +2 tests (me; editing rules). Totals: 15 server + 12 database = 27.
### CREATED  tests/browser/signed-in.mjs  (6 tests, real Postgres, stubbed Supabase Auth)
- Sign-in and workspace; Knowledge saved, verified and survives reload; Social draft > approval > approve with status trail; edit after approval returns to draft; editor cannot approve (screen and server); a server refusal reverts the screen.
- Checked the tests can fail: with the sync switched off, 4 of 6 failed.
### MODIFIED  package.json, README.md, DEPLOY.md
- Version 0.3.0, script test:browser. Endpoints and mapping documented. DEPLOY step 4 and 8 and known limits updated.
### Test results
- npm test with Postgres 16: 27 pass. Without a database: 15 pass, 12 skipped.
- Browser: integrations 12/12, signed-in 6/6.
### Not verified (needs the real services)
- Real Supabase Auth responses and token format (the browser test stubs the sign-in call). Refresh-token flow is untested.
- Vercel path routing; Supabase pause rule; pooler behaviour (unchanged from 0.2.0).
### Open issues found
- The Team page still lists made-up people (Adaeze O., Tunde A. and others) in Live mode. They are not real members. Needs the member list from the server and an invite endpoint.
- The Knowledge "Ad spend caps" fact shows "₦0,000 approved across campaigns" when there are no campaigns.
- Only the newest 200 knowledge records and 200 posts are loaded; no paging yet.
- The post history list in the dashboard is stored with the post and written by the browser. The real audit trail is content_events (server, append-only).
- A person who is also signed in on two devices sees changes after a reload or when the tab regains focus, not live.
- Concurrent edits of the same post: last save wins on wording (no version check on PATCH yet); status moves are protected (409).

## Deployment kit (15 Dec 2026)
No credentials were available, so nothing was deployed and nothing external was contacted. Everything below is tested locally only.
### CREATED  DEPLOY.md
- Step-by-step runbook for the deploying agent: GitHub, Supabase, Vercel, keep-alive, first user, with a check for each step, the access needed, known limits, and a do-not list.
### CREATED  api/index.mjs, vercel.json
- Vercel entry point using the same server code. Routes everything to it, includes public/, 60s function limit, and a Vercel cron on /api/health?deep=1 (Mon and Thu 06:00 UTC).
### CREATED  .github/workflows/ci.yml, keepalive.yml
- CI runs all 25 tests with a Postgres 16 service. Keep-alive pings /api/health?deep=1 Monday and Thursday (twice a week because a weekly ping can land on the 7-day pause edge). Needs repository variable APP_URL.
### CREATED  scripts/check-env.mjs, scripts/verify-deploy.mjs
- check-env lists missing settings without printing values. verify-deploy is a smoke test of a live URL: page, health with database ok, real (non-mock) AI, no false "connected", sign-in required, forged token refused.
### MODIFIED  server.mjs, server/db.mjs
- New public GET /api/health (?deep=1 pings the database). Reports configured or not, never secrets. Rate limited.
### MODIFIED  package.json, .gitignore
- Version 0.2.0, scripts check-env and verify-deploy. .gitignore adds .env.* and .vercel.
### MODIFIED  tests/server.test.mjs
- Tests for health, 503 without a database, and the Vercel entry point. Totals now: 15 server + 10 database = 25 pass.
### Not verified (needs the real services)
- That Vercel keeps the original path through the rewrite (DEPLOY.md step 6 covers the fix).
- That Supabase accepts HS256 tokens for this project (new projects may use asymmetric keys; DEPLOY.md step 2).
- That a database query counts as activity for Supabase's pause rule.
- Pooler (transaction mode) behaviour with `set local role`; designed for it but untested.

## Live / Demo switch (15 Dec 2026)
### MODIFIED  public/index.html
- Settings > Mode: a Live / Demo switch (Live is the default). Demo shows made-up examples with a banner on every page and a "Switch to Live" button. Live shows only real data and "No data yet". Switching reloads the page and keeps your own drafts and settings.
- Settings > Mode also shows a "Live readiness" list from the server: server reachable, AI provider (marks the mock provider as fake), number of verified channels, and that accounts and saved data are not wired to the dashboard yet.
- Replaces the earlier Settings > Data toggle. Banner wording changed from "Sample data is on" to "Demo mode".
### MODIFIED  tests/browser/integrations.mjs
- Updated for the new wording and the Mode tab. 12/12 pass.

## Increment 1 (backend, 15 Dec 2026)
Workspaces, roles, knowledge records and content with a status trail, all isolated per workspace by database row-level security.
### CREATED  db/migrations/001_foundation.sql
- Tables: workspaces, members (owner/admin/editor/viewer), knowledge_records (source, date, verification), content_items (status, version, platform_post_id), content_events (append-only trail).
- Row-level security on every table (forced). Helpers is_member, has_role. create_workspace() makes the caller owner.
- Guard trigger: only owner/admin can move content to approved or scheduled; posted needs a platform post id; users cannot write platform_post_id at all (column grants), so only a future publisher on a privileged connection can. Workspace cannot be changed. Events cannot be updated or deleted.
- People cannot create knowledge as verified. Only owner/admin can verify.
### CREATED  db/local/bootstrap.sql
- Local/test only: creates the `authenticated` role and auth.uid() that Supabase already provides. Do not run on Supabase.
### CREATED  server/auth.mjs
- Verifies HS256 sign-in tokens with node:crypto. Rejects missing, malformed, wrong-secret, expired, wrong-role and alg:none tokens. Secret stays on the server.
### CREATED  server/db.mjs
- One transaction per request as role `authenticated` with the user id set, so row-level security applies to every query. Maps database errors to safe messages (no SQL leaked).
### CREATED  server/migrate.mjs
- Applies migrations once each, in order. `npm run migrate` (add `-- --local` on plain Postgres).
### CREATED  server/api.mjs
- GET/POST /api/workspaces
- GET/POST /api/w/:id/knowledge, PATCH /api/w/:id/knowledge/:rid (verification, owner/admin)
- GET/POST /api/w/:id/content, GET /api/w/:id/content/:cid (with history), POST /api/w/:id/content/:cid/status
- Status moves are checked in code and in the database. People cannot set publishing, posted or failed. Concurrent changes return 409. Outsiders get 404, not 403.
### MODIFIED  server.mjs
- Mounts the workspace API behind sign-in, with a per-user rate limit and 503 when DATABASE_URL is not set. Database errors are mapped to safe messages.
- New env vars: DATABASE_URL, AUTH_JWT_SECRET (Supabase: the project JWT secret).
### MODIFIED  package.json
- Added dependency pg, script migrate.
### CREATED  tests/db.test.mjs  (10 tests, real Postgres 16)
- Migrations idempotent; bad tokens refused; workspace creation and ownership; user B cannot read or write workspace A (API and raw SQL); roles; no self-verification; approval needs owner/admin; invalid moves and posted refused; database refuses posted without a platform id; events append-only; no SQL leaks.
- Checked the tests can fail: with isolation deliberately broken, 2 tests failed.
### Test results
- Database tests 10/10, server tests 12/12 (re-run at the end), browser tests 12/12 (last run before Increment 1; dashboard unchanged since).
### Incomplete / blockers
- Dashboard not wired: no sign-in screen, Social, Knowledge and Team still in browser storage.
- Not tested on real Supabase (token format, auth.uid(), pooling). Needs a project.
- No invite flow for adding members (only the owner can add rows; no endpoint yet).
- No audit of reads, no usage or cost records yet (Increment 2).

## Increment 0: Stabilise (15 Dec 2026)
No new features. Fixes defects 1 and 2 and removes simulated behaviour that broke the directive.
Base: orbit-ai (2).zip. Nothing deployed. No real AI provider, platform or database was used or tested.

## File by file

### MODIFIED  server.mjs
- Oversized request now returns a real 413 reply. Before, the socket was destroyed and the caller got nothing. Checked by declared length and by streamed bytes.
- Body size counted in bytes, not characters.
- Rate-limit table is pruned (30s sweep plus a hard cap of 5000 clients). It no longer grows forever.
- Rate limit keys on the caller address. X-Forwarded-For is ignored unless TRUST_PROXY=<number of proxies> is set. 429 now sends Retry-After.
- Every response has an X-Request-Id header, and the log line carries the same id.
- New route GET /api/integrations (status from server evidence only).
- Server now exports createApp() so tests can start it on any port. It listens only when run directly.
- New optional env vars: HOST (default 127.0.0.1), TRUST_PROXY (default 0).

### CREATED  server/integrations.mjs
- Lists the 11 channels. A channel is connected:true only when an adapter has verified a real credential. No adapters exist, so all report connected:false with a note.

### MODIFIED  ai/providers/mock.mjs
- Mock QA now approves or revises based on the posts it receives (short caption or missing call to action means revise). Before, it always said revise.

### CREATED  package.json
- type module, scripts: start, test.

### CREATED  tests/server.test.mjs  (12 tests, run with npm test)
- Dashboard and status, request id in log, week plan, validation errors (400/404), 413 by declared length, 413 when streamed, QA (approve, revise, code checks override), 429 rate limit, table stays bounded over 10,000 clients, pruning, proxy header handling, integrations never connected.

### CREATED  tests/browser/integrations.mjs  (12 tests)
- Needs Playwright. Set CDN_DIR if public CDNs are blocked. Run: node tests/browser/integrations.mjs
- Covers: no Connected pill, old saved demo flags ignored, server down shows Status unknown, a server-verified channel shows Connected, inbox has no sample threads, no invented figures on Overview, simulated pages show no data, leads and agents honest, asking for an objective claims nothing was queued, sample mode on/off, all 18 routes render with no console errors.

### MODIFIED  public/index.html
- Integrations: removed Connect and Disconnect. Status comes from /api/integrations. Removed the pre-connected WhatsApp, Instagram and Gmail seeds and the "(demo)" log lines. Old saved flags in the browser are deleted. Server unreachable shows "Status unknown".
- Social: removed the "demo flag" note.
- Inbox: sample threads are never shown as real messages (empty state until a sync adapter exists).
- Overview: invented KPIs, "Measured" labels, objective progress, charts, leads by channel and "Opportunities spotted" now show "No data yet". Approvals, campaigns and activity log no longer start with sample entries.
- Reports, Campaigns, Content calendar, Outreach, Orchestrator: show a "no data yet" page with the reason.
- Asking ORBIT for an objective no longer says "queued". It sends you to the Business profile.
- Leads: sample people with "Consent: Recorded" removed. Empty state added.
- Agents: "Live" shown as "Not running". Intro text now says what is real.
- Settings: new Data tab with "Show sample data" (off by default). When on, a banner is shown on every page and the old example data returns for design review.

### MODIFIED  README.md
- Documents HOST, TRUST_PROXY, the endpoints, error codes, tests and sample data.

### NOT CHANGED
ai/registry.mjs, ai/tasks.mjs, ai/providers/anthropic.mjs, ai/providers/openai-compat.mjs, .env.example, .gitignore
(Social seed content was checked and is already empty.)

## Test results
- npm test: 12 pass, 0 fail.
- Browser tests: 12 pass, 0 fail (mock AI provider, local copies of React).

## Still incomplete (not done in this increment)
- Knowledge, Team and roles, Social content and all other data still live in browser storage. No workspace separation. (Increment 1)
- No authentication on the API. Safe on localhost only. (Increment 1)
- No task engine, agents or skills registry. (Increment 2)
- No real AI output tested (no key). No real publishing, inbox sync or metrics.

## Needed for the next steps
Supabase project (or any Postgres plus the same token secret), AI provider key with a spend limit, hosting for the Node server.
