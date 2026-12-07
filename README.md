# AdPlus Backend: rewarded video-ad engine for mobile subscribers

**An Express + MongoDB API that runs a rewarded video-ad platform: marketers fund campaigns, a telco trigger picks eligible subscribers, each gets an SMS watch link, and a completed view earns a reward, with budget pacing, frequency caps and fraud checks in between.**

Package name `video-ads-backend`. The web dashboards and the `/watch` page live in the separate `adlaunch-next` frontend.

## What it does

- **Trigger ingestion**: the operator's charging system (OCS) posts one MSISDN or a batch to `/api/v1/trigger` with a shared `x-ocs-key`; requests are only queued (Redis Streams or in-memory), so morning bursts return fast.
- **Decision engine** (`src/services/`): background workers pick an ad per subscriber using eligibility scoring (unseen, frequency, recency, engagement weights), per-subscriber frequency caps, campaign pacing over a spend window, and an atomic budget reservation that a sweeper reclaims if the view never happens.
- **SMS watch links**: a link with a random, time-limited token is sent through the SMS gateway driver (`http` or `mock`).
- **View tracking and rewards**: start, ping and complete events, click tracking, then reward fulfilment through the reward gateway driver (`http` or `mock`) and a reward catalog.
- **Fraud engine** (`src/fraud/`): velocity limits per IP, device and MSISDN, device fingerprinting, IP/UA rotation and geo-jump signals, reputation scores with decay, and automatic warn-then-permanent blacklisting, plus a background analyzer.
- **Marketers**: registration and login, KYC upload, wallet top-ups and transactions, campaigns (video ads and banner ads), schedules and billing models.
- **Admin**: ad approval, blacklist management, system config and maintenance mode, notifications, fraud dashboard, and reports (revenue, campaigns, marketers, rewards, delivery, engagement, cohorts, geo, devices, risk).
- **Media**: uploads to Supabase storage, and an ffmpeg HLS transcode script with an Nginx video origin in `deploy/`.
- **Hardening**: helmet, Mongo query sanitising, per-route rate limits, a production boot guard that refuses weak `JWT_SECRET` values, and an OCS endpoint that fails closed without its key.

## Endpoints

All paths are under `/api/v1`. Groups marked JWT need `Authorization: Bearer <token>`.

| Group | Auth | Routes |
|---|---|---|
| Health | public | `GET /health` (Redis mode, queue driver and depth, worker stats), `GET /maintenance-status` |
| Auth | public | `POST /auth/admin/login`, `GET /auth/admin/me`, `POST /auth/marketer/register`, `POST /auth/marketer/login` |
| Trigger | `x-ocs-key` | `POST /trigger` (`{ msisdn }` or `{ msisdns: [...] }`), `GET /trigger/stats` |
| Watch links | public | `POST /link/create`, `GET /link/:token` (also mounted at `/video`) |
| Tracking | public | `POST /track/start`, `POST /track/ping`, `POST /track/complete` |
| Ads | mixed | `POST /ad/start`, `/ad/ping`, `/ad/complete`, `/ad/click/:token`, `GET /ad/video/:id/:file?`, `POST /ad/create`, `GET /ad/list`, `GET /ad/marketer/:marketerId`, `POST /ad/approve`, `PUT /ad/:adId` |
| Banners | mixed | `GET /banner/serve`, `POST /banner/:id/impression`, `POST /banner/:id/click`, `POST /banner`, `GET /banner/mine`, `GET /banner/list`, `PUT /banner/:id`, `POST /banner/approve`, `POST /banner/house`, `POST /banner/house/upload`, `DELETE /banner/:id` |
| Reward catalog | mixed | `GET /reward-catalog`, `GET /reward-catalog/admin`, `GET /reward-catalog/:id`, `POST /reward-catalog`, `PUT /reward-catalog/:id`, `POST /reward-catalog/:id/toggle`, `DELETE /reward-catalog/:id` |
| Marketers | JWT | `POST /marketer/create`, `POST /marketer/update-password`, `GET /marketer`, `GET /marketer/:id`, `PUT /marketer/:id`, `POST /marketer/:id/kyc` |
| Wallet and budget | JWT | `GET /wallet/balance`, `GET /wallet/transactions`, `POST /wallet/topup`, `POST /budget/topup`, `POST /budget/deduct`, `GET /budget/:marketerId/transactions` |
| Campaign stats | JWT | `GET /stats/campaign/:adId`, `GET /stats/campaign/:adId/timeseries`, `GET /stats/marketer/:marketerId/overview`, `GET /pacing/alerts`, `GET /pacing/campaign/:adId`, `GET/POST /schedule/:adId` |
| Analytics | JWT | `GET /analytics/...`: audits, watch links, ads, marketers, ad detail and users, user detail, rewards, marketer reports, admin dashboard, analysis, fraud and budget |
| Admin reports | JWT | `GET /admin/reports/{revenue,campaigns,marketers,rewards,delivery,engagement,cohorts,geo,devices,risk}` |
| Fraud | JWT | `GET /fraud/overview`, `GET /fraud/detections`, `GET /fraud/blacklist-auto`, `GET /fraud/live` |
| Blacklist | JWT | `GET /blacklist`, `GET /blacklist/stats`, `POST /blacklist`, `POST /blacklist/bulk`, `PUT /blacklist/:id`, `DELETE /blacklist/:id`, `DELETE /blacklist/:id/permanent` |
| Billing models | JWT | `GET /billing-models/list`, `GET /billing-models/:id`, `POST /billing-models/create`, `PUT /billing-models/:id`, `DELETE /billing-models/:id` |
| System | JWT | `GET /system-config`, `POST /system-config/update`, `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/:id/read`, `POST /notifications/read-all` |

## Tech stack

Node.js 20, Express 4, Mongoose 8 (MongoDB), Redis via ioredis (budget counters, pacing, frequency sets, fraud state, trigger queue), Supabase storage, JWT, helmet, express-mongo-sanitize, winston, ffmpeg (HLS), Docker Compose.

## Run it locally

You need Node.js 20 and MongoDB. Redis is optional locally (the engine falls back to per-process memory) but required in production.

```bash
npm install
cp .env.example .env     # fill in the values; never commit .env
npm run dev              # nodemon server.js, API + workers on PORT (3001 in the example)
```

Other scripts:

```bash
npm start                # node server.js (API + workers)
npm run start:api        # API only (WORKERS_ENABLED=false)
npm run start:worker     # workers only (WORKERS_ENABLED=true)
npm run check            # syntax check of every source file
node createAdmin.js      # create the first admin user
node scripts/ensure-indexes.js   # build MongoDB indexes (production boots with autoIndex off)
node autoTesteer.js      # traffic simulator against a local API
```

Full local stack (MongoDB, Redis, API and an Nginx HLS origin):

```bash
docker compose -f deploy/docker-compose.yml up
```

## Configuration

Every setting is an environment variable; [`.env.example`](.env.example) lists them with placeholder or default values.

| Variable | Example | Description |
|---|---|---|
| `NODE_ENV` | `development` | `production` turns on the boot guard and fail-closed checks |
| `PORT` | `3001` | HTTP port |
| `MONGO_URI` | `mongodb://localhost:27017/video_ads` | MongoDB connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis; `rediss://` (or `REDIS_TLS=true`) for TLS |
| `REDIS_PREFIX` | `adplus:` | Redis key namespace |
| `JWT_SECRET` | (generate: `openssl rand -base64 32`) | Signs API tokens; must be strong in production |
| `CORS_ORIGINS` | `http://localhost:3000` | Comma-separated browser origins |
| `API_DOMAIN` | `https://api.example.com` | Public API URL |
| `WATCH_BASE_URL` | `https://app.example.com` | Base of the SMS watch link (frontend `/watch` page) |
| `OCS_TRIGGER_KEY` | (random) | Shared secret expected in `x-ocs-key` |
| `WORKERS_ENABLED`, `WORKER_CONCURRENCY`, `WORKER_BATCH_SIZE` | `true`, `4`, `20` | Background workers in this process |
| `QUEUE_DRIVER`, `QUEUE_MAX_LEN` | `auto`, `2000000` | Trigger queue backend (`auto`, `redis`, `memory`) |
| `SMS_DRIVER`, `SMS_HTTP_URL`, `SMS_API_KEY`, `SMS_SENDER_ID`, `SMS_TIMEOUT_MS`, `SMS_TEMPLATE` | `mock`, … | SMS gateway; `mock` only logs |
| `REWARD_DRIVER`, `REWARD_HTTP_URL`, `REWARD_API_KEY`, `REWARD_TIMEOUT_MS` | `mock`, … | Reward fulfilment gateway |
| `SUPABASE_URL`, `SUPABASE_KEY` | | Storage for videos, banners and KYC files |
| `MAINTENANCE_MODE` | `false` | Fallback when no maintenance setting is stored |
| `FRAUD_ENABLED`, `FRAUD_FAIL_OPEN` | `true`, `true` | Fraud engine switch and behaviour on internal errors |
| Engine tuning | | `DEFAULT_CPV`, `CLICK_COST_RATIO`, `RESERVATION_TTL_MINUTES`, `WATCH_VALIDITY_MINUTES`, `WATCH_PURGE_DAYS`, `FREQ_*`, `SEEN_WINDOW_DAYS`, `ELIGIBILITY_MIN_SCORE`, `W_*`, `ENGAGEMENT_MIN_SAMPLES`, `PACING_ENABLED`, `SMS_GATEWAY_MAX_PER_SEC`, `SMS_GATEWAY_BURST`, `SPEND_WINDOW_HOURS`, `CANDIDATE_STALE_MINUTES` |
| Fraud tuning | | `FR_*` thresholds; defaults are in `src/config/engine.js` |

Deployment notes (hosting layout, go-live order, operational commands) are in [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Project layout

```
server.js              entry point: HTTP server and workers
src/app.js             Express app: helmet, CORS, sanitising, /api/v1
src/routes/v1/         route definitions, mounted in index.js
src/controllers/       request handlers
src/models/            Mongoose models (ads, marketers, watch links, rewards, audits, ...)
src/services/          decision engine, ad selector, eligibility, frequency, pacing, budget ledger, trigger queue
src/workers/           decision worker, fraud analyzer, reservation sweeper
src/fraud/             fraud engine, signals, fingerprinting, reputation, auto-blacklist, policy
src/integrations/      SMS and reward gateways (http and mock drivers)
src/config/engine.js   engine and fraud tuning defaults
src/lib/, src/utils/   Redis client, store, logger, rate limiter, tokens, MSISDN helpers
deploy/                Dockerfile, docker-compose, Nginx HLS config, transcode-hls.sh
scripts/               ensure-indexes.js
```

## Status and known gaps

- Working MVP. There is no automated test suite on `main` yet (`npm run check` only checks syntax).
- A larger feature set (FSM, telco gateway, OpenRTB/VAST, Kafka designs, Kubernetes manifests) lives on the `wip/ad-reward-features` branch and still has to be merged into `main`.
- A few sample videos are tracked in `src/public/uploaded_videos/`; new uploads are ignored.
- `src/controllers/ad.controller copy.js` is a leftover duplicate.
