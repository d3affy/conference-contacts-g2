# Live, demo, and physical G2 setup

## Live API + worker

1. Copy `.env.example` to `.env` and choose the provider keys for the features you want. Compose supplies the database URL to both backend containers.
2. Start the stack: `docker compose up -d --build`.
3. Check the API at `http://localhost:8787/health`. Postgres must report healthy before API/worker start.

For a hosted deployment, set `HOST=0.0.0.0`, use a managed Postgres URL, and set `CORS_ORIGINS` to the exact browser origins. Never put provider keys in `VITE_*` variables.

With local PostgreSQL, create a development database, put its connection URL in `.env`, and run `npm run api` and `npm run worker` in separate terminals. Both processes run idempotent migrations at startup. Run `npm run dev` in a third terminal and `npm run sim` to open the glasses simulator. Compose starts PostgreSQL and the two backend processes. Vite runs on the host.

A public Luma event URL works without paid provider keys. OpenAI powers voice transcription, intent parsing, additional program extraction and evidence-based reranking. Exa resolves new event names and searches public announcements and profiles. X is optional. Set `X_FULL_ARCHIVE=true` only with archive access. Historical events outside the recent-search window otherwise use the other sources. Without OpenAI, typed requests use local facet extraction and deterministic ranking. Name searches without Exa can reuse previously imported events by title.

Event imports are shared for six hours. The next search rechecks known public profiles last verified 24 hours ago or earlier. After an unsuccessful profile check, the previous evidence remains available and a new search can retry after an hour. Event search uses only public organizer listings and attributed public announcements. The HUD shows a published session time when available. Results are capped at ten. Goals, saved cards and notes belong to the installation that created them.

## Local demo

Run `npm install`, then `npm run dev`. With no `VITE_API_BASE_URL`, the app uses its deterministic local demo repository. To exercise the live API locally, set `VITE_API_BASE_URL=http://localhost:8787/api` and run the API/worker first.

## Build and package

Use Node.js 24 and run `npm ci`, then `npm run pack:g2`. Set `VITE_API_BASE_URL` to an absolute URL ending in `/api` (for example `https://demo.example.com/api`). The pack step runs Vite, generates a temporary `app.json` with the API origin in the network whitelist, always requests the G2 microphone permission, and invokes the locally installed `@evenrealities/evenhub-cli@0.2.0`. The resulting `.ehpk` artifact is written under `artifacts/`; the source `app.json` is never mutated.

## Physical G2

Use a publicly reachable HTTPS `VITE_API_BASE_URL` ending in `/api`, run `npm run pack:g2`, and sideload the generated `.ehpk` package with the Even Hub tooling. Confirm the microphone permission on first launch. The API must allow the glasses/browser origin in `CORS_ORIGINS`; keep API keys server-side.
