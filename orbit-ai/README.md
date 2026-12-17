# ORBIT AI test kit

Runs the dashboard plus a small AI service on your computer. The AI key stays on the server and never reaches the browser.

## Run it (5 minutes)
1. Install Node 18+ (https://nodejs.org).
2. Get an NVIDIA key: sign in at https://build.nvidia.com, open any Nemotron model, choose "Get API Key".
3. Copy `.env.example` to `.env` and paste the key after `NVIDIA_API_KEY=`.
4. In this folder run: `node server.mjs`
5. Open http://localhost:8787 > Social > Studio > "Plan my week (AI)".

No key yet? Set `AI_PROVIDER=mock` in `.env` to see the screens with fake output.

## Swap the AI (during the test)
Edit `.env`, restart `node server.mjs`. No code changes.

| To use | Set |
|---|---|
| NVIDIA hosted Nemotron (default) | `AI_PROVIDER=nvidia` `NVIDIA_API_KEY=...` (model: `AI_MODEL=`, default nvidia/nemotron-3-super-120b-a12b) |
| Another NVIDIA model | same, change `AI_MODEL` to any id on build.nvidia.com |
| Claude | `AI_PROVIDER=anthropic` `ANTHROPIC_API_KEY=...` `AI_MODEL=<model id>` |
| OpenAI | `AI_PROVIDER=openai` `OPENAI_API_KEY=...` `AI_MODEL=<model id>` |
| Self-hosted NIM / vLLM / Ollama | `AI_PROVIDER=custom` `AI_BASE_URL=http://host:port/v1` `AI_API_KEY=...` `AI_MODEL=...` |

Add a brand-new provider: add one entry to `ai/registry.mjs` (OpenAI-style APIs need one line).
If a reasoning model is slow or returns only "thinking", try `AI_EXTRA_JSON={"chat_template_kwargs":{"enable_thinking":false}}` (only if that model supports it).

## What it does and does not do
- Writes 7 draft posts (caption, hashtags, visual brief, video script, suggested time) from the business details you type on the card.
- Checks drafts for fit, tone and risky claims. Claim words, length limits, unfilled [ADD: ...] placeholders and Instagram links are checked by code, not only by the AI.
- Everything lands as a Draft. Only a person can send for approval, approve and post. AI output is never auto-approved.
- It does NOT browse the web, research competitors, make images or video, or publish. It only knows what you type in.
- Data: posts, knowledge and team are saved in this browser only (no workspace separation yet). The text on the card goes to the AI provider you chose. Signed in, the AI also receives the workspace's verified Knowledge facts (owner/admin-verified only; unverified and assumption records are never sent), and drafts or checks that state a figure not found in them are flagged.

## Server settings and endpoints
| Setting | Default | Meaning |
|---|---|---|
| `PORT` | 8787 | Port to listen on |
| `HOST` | 127.0.0.1 | Address to bind. Keep it local until sign-in exists. |
| `DATABASE_URL` | none | Postgres connection. Without it the workspace API answers 503. |
| `AUTH_JWT_SECRET` | none | Secret used to verify sign-in tokens (Supabase: project JWT secret). |
| `TRUST_PROXY` | 0 | Number of proxies in front of the server. Only then is X-Forwarded-For used for rate limits. |

| Endpoint | Purpose |
|---|---|
| `GET /api/ai/status` | AI provider status (never shows keys) |
| `GET /api/integrations` | Channel status. A channel is connected only if the server verified a real credential. Today all report not connected. |
| `GET/POST /api/workspaces`, `/api/w/:id/knowledge`, `/api/w/:id/content`, `POST /api/w/:id/content/:cid/status` | Workspace API. Needs `Authorization: Bearer <token>`. See CHANGELOG. |
| `POST /api/ai/week-plan` | 7 draft posts |
| `POST /api/ai/qa` | QA check of drafts |

Errors: 400 bad input, 404 unknown route, 413 body over 100 KB, 429 over 20 AI requests a minute. Every response has an `X-Request-Id` header that matches the server log.

## Tests
`npm test` runs the server tests. With `TEST_DATABASE_URL` set to a throwaway Postgres it also runs the database tests. Set up the database with `DATABASE_URL=... npm run migrate -- --local` (plain Postgres) or without `--local` (Supabase). `node tests/browser/integrations.mjs` runs the browser tests (needs Playwright).

## Sample data
Charts, campaigns, leads and activity show "No data yet" by default. Settings > Mode switches between Live (default) and Demo. Demo shows made-up examples with a banner, for design review only.

## Deploying
See `DEPLOY.md` (runbook for the deploying agent). `npm run check-env` and `BASE_URL=... npm run verify-deploy` check a setup.

## Files
`server.mjs` server and API | `ai/registry.mjs` provider switch | `ai/providers/` adapters | `ai/tasks.mjs` prompts and output checks | `public/index.html` dashboard


## Signed-in mode (Increment 1b)
Set `supabaseUrl` and `anonKey` in `public/index.html` (`window.ORBIT_CONFIG`) to turn on sign-in. Supabase is used only for sign-in; all data goes to this server with the access token.
- `GET /api/w/:id/me` returns `{ role }` (owner, admin, editor, viewer). The dashboard follows this role. Outsiders get 404.
- `PATCH /api/w/:id/content/:cid` with `{ data, platform? }` edits a post. Changing the wording (`caption`, `cap`, `cta`, `tags`, `brief`, `fmt`) or the platform needs the post in `draft` (else 409), so an approval never covers unapproved text. Metrics and notes can change later. Viewers get 403, archived or posted posts 409.
- Dashboard mapping: a post is one `content_items` row (`data` holds the dashboard fields, `data.cid` the dashboard id); `pending` is `pending_approval`. A Knowledge fact is a `knowledge_records` row with `source = "fact:<id>"`; the newest row per fact wins, so edits keep their history. Only an owner or admin can make a fact verified.
- Rate limits: 20 per minute per caller for AI routes, 300 per minute per user for the workspace API.
- Tests: `npm test` (adds 12 database tests with `TEST_DATABASE_URL`), `npm run test:browser` (needs Playwright; the signed-in test also needs `TEST_DATABASE_URL`; set `CDN_DIR` if CDNs are blocked).

## AI tasks (Increment 2, part 1)
- `POST /api/w/:id/ai/week-plan` and `POST /api/w/:id/ai/qa` (owner, admin, editor). Same input and output as the old `/api/ai/*` routes, plus `task_id` and `tokens {in, out, estimated}`. Errors: 401 no sign-in, 403 viewer, 404 outsider, 429 monthly cap reached, 503 AI not configured, 502 provider failure.
- `GET /api/w/:id/ai/usage` returns `{ cap, used, tasks_this_month, recent[] }` for any member.
- Table `ai_tasks` (running, done, failed) is written only by `start_ai_task` and `finish_ai_task`; users cannot insert or update it. A task is `done` only after the provider replied and the reply passed validation. Tasks left running for over 10 minutes are marked failed on the next start.
- With `DATABASE_URL` set, `/api/ai/*` returns 401. Without it (local use) it works as before.
- Migration `002_ai_tasks.sql`; column `workspaces.ai_monthly_token_cap`.

## QA gate (Increment 2, part 2)
- `POST /api/w/:id/ai/qa` accepts `content_ids` (1 to 14 saved posts). The server reads the saved wording itself, runs the check and records one `qa_results` row per post (verdict, score, issues, fingerprint of the checked wording). With `posts` instead of `content_ids` it is a plain text check and records nothing. Response has `recorded: true` when saved.
- `PATCH /api/w/:id/settings {require_qa}` (owner only) turns the rule on or off; `GET /api/w/:id/me` returns `require_qa`.
- When on, the database refuses `pending_approval` (409, "Run the AI check first...") unless the latest check for that post passed for its current wording. The check cannot be forged: `qa_results` is written only by `record_qa`, which needs a running QA task of the caller and a post that has not changed since it was read.
- Members can no longer update `workspaces.ai_monthly_token_cap` (only `name` and `require_qa`).
