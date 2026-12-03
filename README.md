# AdPlus Backend (`video-ads-backend`)

Express + MongoDB JSON API for the AdPlus / AdLaunch rewarded video-ad platform:
marketers create campaigns and ads, subscribers receive an SMS watch link when a
telco trigger fires, watch the ad, and are rewarded. Includes a decision engine
(eligibility, pacing, frequency caps, budget ledger), a fraud engine and
background workers. The web frontend lives in the separate `adlaunch-next` repo.

Status: working MVP, deployed to Render (API) with the frontend on Vercel.

## Tech stack
- Node.js 20.x (see `engines` in `package.json`), Express 4, Mongoose 8 (MongoDB)
- Redis (ioredis) for budget counters, pacing, frequency caps, fraud state and the trigger queue
  (falls back to in-memory state if absent; unsafe when scaled)
- Supabase storage for video / banner / KYC files
- JWT auth, helmet, express-mongo-sanitize, winston logging, ffmpeg (HLS transcoding)

## Prerequisites
- Node.js 20.x and npm
- A MongoDB instance (local `mongo:7` or Atlas)
- Redis 7 (required in production)
- Optional: Docker + Docker Compose (see `deploy/docker-compose.yml`)

## Install
```bash
npm install
cp .env.example .env     # then fill in real values (never commit .env)
```

## Configuration
All settings are environment variables; `.env.example` lists every name with
placeholders. Main groups: `NODE_ENV`, `PORT`; `MONGO_URI`, `REDIS_URL`, `REDIS_PREFIX`;
`JWT_SECRET`, `TOKEN_SECRET`, `TOKEN_EXPIRY_HOURS`, `ADMIN_API_KEY`, `CORS_ORIGINS`;
`API_DOMAIN`, `WATCH_BASE_URL`; `WORKERS_ENABLED`, `WORKER_CONCURRENCY`, `WORKER_BATCH_SIZE`;
`OCS_TRIGGER_KEY`, `QUEUE_DRIVER`; `SMS_*` and `REWARD_*` gateway settings;
`SUPABASE_URL`, `SUPABASE_KEY`; plus engine tuning (`DEFAULT_CPV`, `FREQ_*`, `W_*`,
`PACING_ENABLED`, ...) and fraud tuning (`FR_*`, `FRAUD_ENABLED`). `JWT_SECRET` must be strong in production.

## Run
```bash
npm run dev            # nodemon server.js
npm start              # node server.js (API + workers)
npm run start:api      # API only (WORKERS_ENABLED=false)
npm run start:worker   # workers only (WORKERS_ENABLED=true)
npm run check          # syntax check of all source files
```
Local stack with Mongo, Redis, API and an Nginx HLS video origin:
`docker compose -f deploy/docker-compose.yml up`.

Helper scripts: `node createAdmin.js` (create an admin user), `node scripts/ensure-indexes.js`.

## Tests
There is no automated test suite on `main` yet (`npm run check` only checks syntax).
Test scripts exist on branch `wip/ad-reward-features`.

## Deployment
See `DEPLOYMENT.md` (Render for the API, Vercel for the frontend, env vars, go-live order,
operational commands and security follow-ups). `deploy/` has a Dockerfile, compose file,
Nginx HLS config and `transcode-hls.sh`.

## Folder structure
```
server.js              entry point (starts HTTP server and workers)
src/app.js             Express app wiring
src/routes/v1/         route definitions
src/controllers/       request handlers
src/models/            Mongoose models
src/services/          decision engine, ad selector, eligibility, pacing, budget ledger, trigger queue
src/workers/           decision worker, fraud analyzer, reservation sweeper
src/fraud/             fraud engine, fingerprinting, reputation, auto-blacklist
src/integrations/      SMS and reward gateways (http / mock drivers)
src/utils, src/lib/    helpers, redis client, store
deploy/                Docker / compose / Nginx / HLS transcode
scripts/               maintenance scripts
```

## Known gaps / next steps
- `.env` was committed in early history (JWT / API key findings in commits 8a91a44 and 4f3d4bb):
  those credentials must be rotated.
- Sample uploaded videos are tracked in `src/public/uploaded_videos/`; new uploads are ignored.
- No automated tests on `main`.
- A large feature set (FSM, HATEOAS, telco gateway, OpenRTB/VAST, Kafka design docs, k8s
  manifests) lives on branch `wip/ad-reward-features` and still has to be reconciled with `main`.
- `src/controllers/ad.controller copy.js` looks like a leftover duplicate.
