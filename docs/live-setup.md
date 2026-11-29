# Live, demo, and physical G2 setup

## Live API + worker

1. Copy `.env.example` to `.env` and choose the provider keys for the features you want. Compose supplies the database URL to both backend containers.
2. Start the stack: `docker compose up -d --build`.
3. Check the API at `http://localhost:8787/health`. Postgres must report healthy before API/worker start.

For a hosted deployment, set `HOST=0.0.0.0`, use a managed Postgres URL, and set `CORS_ORIGINS` to the exact browser origins. Never put provider keys in `VITE_*` variables.

With local PostgreSQL, create a development database, put its connection URL in `.env`, and run `npm run api` and `npm run worker` in separate terminals. Both processes run idempotent migrations at startup. Run `npm run dev` in a third terminal and `npm run sim` to open the glasses simulator. Compose starts PostgreSQL and the two backend processes. Vite runs on the host.

A public Luma event URL works without paid provider keys. OpenAI powers voice transcription, intent parsing, additional program extraction and evidence-based reranking. Exa resolves new event names and searches public announcements and profiles. X is optional. Set `X_FULL_ARCHIVE=true` only with archive access. Historical events outside the recent-search window otherwise use the other sources. Without OpenAI, typed requests use local facet extraction and deterministic ranking. Name searches without Exa can reuse previously imported events by title.

Event imports are shared for six hours. The next search rechecks known public profiles last verified 24 hours ago or earlier. After an unsuccessful profile check, the previous evidence remains available and a new search can retry after an hour. Event search uses only public organizer listings and attributed public announcements. The HUD shows a published session time when available. Results are capped at ten. Goals, saved cards and notes belong to the installation that created them.

### Profile sources, refresh, and consent

Public profile imports are optional. GitHub, LinkedIn, and website reads are limited to public pages; LinkedIn archive imports accept professional sections only (experience, projects, education, honors, publications, certifications, volunteering, skills, languages, and patents). Contacts, recommendations, email addresses, phone numbers, and private messages are excluded. Public sources refresh periodically (GitHub about daily; other public sources about weekly), retaining the last successful evidence if a refresh fails.

To enable private projects, configure a GitHub App with read-only Contents and Metadata permissions. Use `/api/v1/profile/github-private/callback` for the user authorization callback and `/api/v1/profile/github-private/webhook` for signed installation and authorization events. Set `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_REDIRECT_URI`, `GITHUB_APP_WEBHOOK_SECRET` and the existing `DATA_ENCRYPTION_KEY` on the API and worker. Users install the app, connect their account, then select which repositories can provide README excerpts to the AI provider. The existing public GitHub OAuth app works independently.

For a pilot, set `BEFOREHI_MEMORY_ACCOUNTS` to comma-separated test account UUIDs on the API and worker before starting them. Use `*` to enable all accounts. With no allowlist, `NODE_ENV=production` keeps the basic profile and activity signals. Development enables the expanded context. Settings → Profile memory shows the evidence behind recommendations and supports edits and removal. The agent distinguishes direct statements, connected sources, saved items and inferred interests. An archive is a snapshot and can be replaced by uploading a new export.

## Mini App research

Personal Luma sync uses the public HTTPS origin in `BEFOREHI_ORIGIN` for its OAuth client metadata and callback. Serve `/api/v1/connections/luma/client.json` and `/api/v1/connections/luma/callback` on that origin. The API and calendar worker must share `DATA_ENCRYPTION_KEY`. The worker calls Luma’s read-only `list_events` tool after consent and every 15 minutes. To check a release on a phone, open the staging Telegram Mini App, connect an account with a known registration, and compare its title and date in Upcoming with Luma.

Set `BEFOREHI_ORIGIN` to the public HTTPS origin and configure the Telegram bot token, webhook secret and Mini App menu. Build with the public `VITE_API_BASE_URL` and `VITE_TELEGRAM_BOT_USERNAME`. With PostgreSQL migrated, the worker can research free-form messages for authenticated Telegram users and G2 installations when `BEFOREHI_PAID=1`. Configure `OPENAI_API_KEY` for Terra 6.1 and hosted Web Search, `EXA_API_KEY` for public searches and source excerpts, and `GETXAPI_API_KEY` for public X. The licensed People Data Labs lookup also requires `PDL_API_KEY` and the contracted cost per match in `BEFOREHI_PDL_MICRO_USD`.

`BEFOREHI_RESEARCH_RUNTIME=responses` defaults to the direct Responses loop. For Codex, set it to `codex` and set `BEFOREHI_CODEX_SOCKET=/run/beforehi-agent/runner.sock`. Both use the application tool registry, the same validation and one spend ledger. The Mini App setting overrides the deployment default. Codex may hand the turn to Responses when its runner fails. The chat shows the runtime that answered.

### Isolated Codex runner on Linux

The [installer](../scripts/install-codex-runner-linux.sh) targets systemd on Linux x86-64, with the application running as `beforehi`. Set up a staging directory with these files:

- `runtime/codex-pkg/openai-codex-0.172.0-linux-x64.tgz` from the official `@openai/codex@0.172.0-linux-x64` npm release. The installer validates its SHA‑512.
- A trusted Node.js 24 binary at `runtime/node/bin/node`.
- [The BeforeHi runner](../server/runtime/codex-runner.mjs) copied as `run/codex-agent.mjs`.
- `run/codex-models.json` containing the `gpt-6.1-terra` record only, with `tool_mode` set to `direct`. The [tagged upstream catalog](https://raw.githubusercontent.com/openai/codex/rust-v0.172.0/codex-rs/models-manager/models.json) has SHA‑256 `d50b6749506d97e5f334dbabcb666eb1689f423cf3e88cfabdcf3c536b873068`. Verify it before extracting the record.

Run the installer as an administrator with the SHA‑256 of the staged runner, the SHA‑256 of the staged catalog, and the absolute staging directory, in that order. The installer creates a dedicated unprivileged socket service and runs a self-test for filesystem and network isolation. The worker account needs write access to the gateway directory created by the installer. Keep provider credentials in the worker's environment. Use a real tool-call smoke test before upgrading the pinned Codex build because the App Server dynamic tool interface is experimental. [Codex App Server](https://learn.chatgpt.com/docs/app-server)

## Local demo

Run the API and worker, then `npm run dev`. Open `/index.html` for the standalone plugin or launch `/mini.html` from Telegram. Both use the same BeforeHi screens. Vite forwards `/api` to port 8787 unless you configure a different `VITE_API_BASE_URL`. Set `VITE_BEFOREHI_OFFLINE=1` for the separate fictional conference demo.

## Build and package

Use Node.js 24 and run `npm ci`, then `npm run pack:g2`. Set `VITE_API_BASE_URL` to an absolute URL ending in `/api` (for example `https://demo.example.com/api`). The pack step runs Vite, generates a temporary `app.json` with the API origin in the network whitelist, always requests the G2 microphone permission, and invokes the locally installed `@evenrealities/evenhub-cli@0.2.0`. The resulting `.ehpk` artifact is written under `artifacts/`; the source `app.json` is never mutated.

## Physical G2

Use a publicly reachable HTTPS `VITE_API_BASE_URL` ending in `/api`, run `npm run pack:g2`, and sideload the generated `.ehpk` package with the Even Hub tooling. Confirm the microphone permission on first launch. The API must allow the glasses/browser origin in `CORS_ORIGINS`; keep API keys server-side.
