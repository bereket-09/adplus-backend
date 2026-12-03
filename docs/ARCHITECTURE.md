# AdRewards — Platform Architecture & Technical Reference

> **Document class:** Engineering reference · **Status:** Confidential
> **Scope:** The AdRewards rewarded-advertising platform — backend services,
> data model, event/data flow, integration surface, frontend applications,
> security, and deployment.
>
> This is the authoritative technical description of the platform. It is written
> for engineers building, operating, or integrating with AdRewards. Where a topic
> has its own dedicated document (the Kafka event-streaming design, the partner
> Platform Overview), this reference summarises it and points to the detail.

---

## 1. About this document

### 1.1 Purpose

AdRewards is a platform that rewards mobile subscribers for engaging with
advertising and bills advertisers only for verified engagement. The system spans
an API backend, an ad-delivery and charging engine, a fraud pipeline, a reward
subsystem, and two web front-ends (an Admin Console and a Marketer Hub). This
document describes **how all of that fits together** at a level of detail
sufficient to onboard a new engineer, brief an integrator, or plan an operational
deployment.

### 1.2 Intended audience

| Reader | What to read first |
|---|---|
| New backend engineer | §3 System Context → §6 Architecture → §8 Module Deep-Dives |
| Integration partner engineer | §3 System Context → §12 Data & Event Flow → §13 Integration Specifications |
| Frontend engineer | §6 Architecture → §11 Frontend Architecture |
| SRE / DevOps | §14 Deployment → §15 Observability → §16 Configuration Reference |
| Security reviewer | §10 Security Architecture → §9 Fraud & Abuse Controls |
| Product / technical stakeholder | §2 Executive Summary → §5 Capability Map |

### 1.3 Conventions

- **Code identifiers** (files, functions, collections, fields) are written in
  `monospace`. Paths are relative to each application's repository root
  (`adplus-backend/` for the backend, `adlaunch-next/` for the frontend).
- **Endpoints** are written as `METHOD /api/v1/...`.
- Diagrams use Mermaid; sequence diagrams read top-to-bottom in time order.
- "Subscriber" = the end user who watches ads. "Marketer" = the advertiser.
  "Admin" = an AdRewards operator. "Partner" = an external system integrating
  with AdRewards.
- Where the platform has a **planned but optional** capability (notably the Kafka
  event pipeline), it is called out explicitly as optional.

### 1.4 Related documents

| Document | Covers |
|---|---|
| `docs/PLATFORM_OVERVIEW.md` | Non-technical partner/stakeholder overview. |
| `docs/KAFKA_DESIGN.md` | The optional event-streaming architecture in depth. |
| `deploy/k8s/` | Kubernetes manifests (Strimzi Kafka, app, autoscaling). |
| `docker-compose.yml` | Local / single-VM stack with optional Kafka profile. |

---

## 2. Executive summary

AdRewards connects three parties. **Advertisers (marketers)** fund campaigns and
pay per verified engagement. **Subscribers** watch short video ads or click
offers and receive tangible rewards — mobile data, airtime, vouchers, or loyalty
"gold." **AdRewards** sits in the middle and owns delivery, verification,
charging, rewarding, and reporting.

The platform is a **Node.js/Express backend** backed by **MongoDB**, with media
stored in **Supabase storage**, and two **Next.js** web applications (an Admin
Console and a Marketer Hub). A subscriber-facing **watch flow** delivers the ad
and drives the tracking events that ultimately charge the advertiser and reward
the subscriber.

The heart of the system is the **engagement → charge → reward** path. When a
subscriber completes a video (or clicks, for click-billed campaigns), the backend
runs fraud checks, deducts the marketer's budget according to the campaign's
billing model, grants the subscriber's reward, and writes an immutable audit
record. Today this path is fully synchronous; an **optional Kafka pipeline**
(feature-flagged, off by default) can move charging, rewarding, fraud scoring,
auditing, and conversion tracking onto durable asynchronous workers for scale and
resilience without changing business behavior.

Key architectural characteristics:

- **Layered monolith** — clear separation of routes → controllers → engines →
  models, deployable as a single service and horizontally scalable behind a load
  balancer.
- **Verification-first billing** — every chargeable engagement is fraud-screened;
  suspicious traffic is flagged and excluded from billing.
- **Idempotent money operations** — rewards and charges are keyed to a watch
  session so retries never double-charge or double-reward.
- **Configurable at runtime** — a `SystemConfig` collection drives the delivery
  engine and maintenance mode without redeploying.
- **Deployment-flexible** — runs on a single VM, a small multi-VM cluster, Docker,
  or Kubernetes; can be managed-cloud or deployed into a partner environment.

---

## 3. System context

### 3.1 Context diagram

```mermaid
flowchart TB
    subgraph Actors["People"]
      SUB["Subscriber<br/>(mobile device)"]
      MKT["Marketer<br/>(advertiser)"]
      ADM["Admin<br/>(AdRewards operator)"]
    end

    subgraph Platform["AdRewards Platform"]
      API["Backend API<br/>(Express / Node.js)"]
      ADMINUI["Admin Console<br/>(Next.js)"]
      MKTUI["Marketer Hub<br/>(Next.js)"]
      WATCH["Watch Flow<br/>(subscriber web)"]
    end

    subgraph External["External systems"]
      MDB[("MongoDB")]
      SUPA[("Supabase<br/>media storage")]
      CH["Delivery channel<br/>(SMS / partner app)"]
      PART["Partner / postback<br/>systems"]
    end

    MKT --> MKTUI --> API
    ADM --> ADMINUI --> API
    SUB --> CH --> WATCH --> API
    API --> MDB
    API --> SUPA
    PART -- conversion postbacks --> API
    API -- delivery links --> CH
```

### 3.2 Actors and responsibilities

| Actor | Interacts via | Responsibilities |
|---|---|---|
| **Subscriber** | Watch flow (web), delivery channel | Receives an ad link, watches/clicks, receives a reward. |
| **Marketer** | Marketer Hub | Creates campaigns, funds budgets, chooses billing model, views performance. |
| **Admin** | Admin Console | Approves marketers/campaigns, manages rewards, monitors fraud, tunes the engine. |
| **Partner** | Backend API | Requests delivery links, receives engagement callbacks, sends conversion postbacks. |

### 3.3 External dependencies

| Dependency | Role | Notes |
|---|---|---|
| **MongoDB** | Primary datastore | All operational collections (ads, marketers, watch links, rewards, audit, config). |
| **Supabase** | Media/object storage | Stores and serves campaign video/banner assets. |
| **Delivery channel** | Reach subscribers | The channel that delivers the single-use watch link (e.g. SMS or a partner app). |
| **Node runtime** | Execution | Node.js ≥ 20. |

---

## 4. Architecture principles

The design follows a small set of principles that recur throughout this document.

1. **Verify before you bill.** No advertiser is charged for engagement that has
   not passed fraud screening. Fraud flags travel with the watch session and the
   audit record.
2. **Make money operations idempotent.** Charging and rewarding are keyed to a
   unique watch session (`token`). Re-processing the same event is a no-op, which
   is what makes both retry logic and the optional Kafka pipeline safe.
3. **Keep business logic in engines, not controllers.** Controllers orchestrate;
   the `adEngine`, `rewardEngine`, pacing, and blacklist utilities hold the
   domain rules, so the same logic runs whether invoked inline or from a worker.
4. **Configure at runtime, not at deploy time.** Delivery-engine tuning and
   maintenance mode live in `SystemConfig` and are cached in-process with
   explicit invalidation.
5. **Everything chargeable is auditable.** An immutable `AuditLog` entry backs
   every significant event, so billing and rewards can be reconciled end to end.
6. **Optionality over rewrites.** Scale features (event streaming) are introduced
   behind flags that preserve identical behavior when disabled.
7. **Separation of personas.** Admin and Marketer capabilities are separate
   applications and separate authorization scopes over one API.

---

## 5. Capability map

A functional view of what the platform does, independent of implementation.

```mermaid
flowchart LR
    subgraph Advertise["Advertiser-facing"]
      C1[Campaign management]
      C2[Budget & wallet]
      C3[Billing models]
      C4[Scheduling]
      C5[Performance analytics]
      C6[KYC & onboarding]
    end
    subgraph Deliver["Delivery & engagement"]
      D1[Ad selection engine]
      D2[Secure watch links]
      D3[Watch/click tracking]
      D4[Conversion tracking]
    end
    subgraph Value["Value & integrity"]
      V1[Reward engine]
      V2[Reward catalog]
      V3[Fraud screening]
      V4[Blacklist controls]
      V5[Budget pacing & alerts]
      V6[Audit trail]
    end
    subgraph Operate["Operations"]
      O1[Admin console]
      O2[System config]
      O3[Notifications]
      O4[Reporting]
      O5[Maintenance mode]
    end
```

| Capability | Primary module(s) | Chapter |
|---|---|---|
| Campaign management | `ad.controller`, `Ad` model | §8.4 |
| Ad selection / delivery | `adEngine`, `link.controller` | §8.5 |
| Watch/click tracking | `track.controller` | §8.6 |
| Reward engine & catalog | `rewardEngine`, `rewardCatalog` | §8.7 |
| Budget / wallet / billing | `budget`, `wallet`, `billingModel` | §8.8 |
| Fraud & blacklist | `blacklistCheck`, `blacklist.controller` | §9 |
| Conversion tracking | `conversion.controller` | §8.9 |
| Pacing & alerts | `budgetPacing`, `pacing.controller` | §8.10 |
| Analytics & stats | `analytics`, `campaignStats` | §8.11 |
| Notifications | `notify`, `notification.controller` | §8.12 |
| Scheduling | `scheduler` | §8.13 |
| System config & maintenance | `systemConfig`, `maintenance.middleware` | §8.14 |

---

## 6. Architecture overview

### 6.1 Style

AdRewards is a **layered modular monolith**. A single Express application exposes
the entire API; within it, responsibilities are cleanly separated so the system
can later be split or scaled without a rewrite:

```mermaid
flowchart TB
    subgraph Client["Clients"]
      AUI[Admin Console]
      MUI[Marketer Hub]
      WF[Watch Flow]
      PN[Partners]
    end

    subgraph App["Express application (adplus-backend)"]
      direction TB
      MW["Middleware<br/>auth · maintenance · rate-limit · CORS"]
      RT["Routes (/api/v1/*)"]
      CT["Controllers<br/>(orchestration)"]
      EN["Engines & utilities<br/>adEngine · rewardEngine · pacing · blacklist · scheduler"]
      MD["Models (Mongoose)"]
    end

    DB[("MongoDB")]
    ST[("Supabase storage")]

    AUI & MUI & WF & PN --> MW --> RT --> CT
    CT --> EN
    CT --> MD
    EN --> MD
    MD --> DB
    CT --> ST
```

### 6.2 Layer responsibilities

| Layer | Location | Responsibility |
|---|---|---|
| **Middleware** | `src/middleware/`, `src/app.js` | Authentication, role checks, maintenance gate, rate limiting, CORS, body parsing, centralized error handling. |
| **Routes** | `src/routes/v1/` | Declare the HTTP surface and attach per-route middleware; mounted under `/api/v1`. |
| **Controllers** | `src/controllers/` | Orchestrate a request: validate input, call engines/models, shape the response. No cross-cutting domain rules. |
| **Engines / utilities** | `src/utils/` | The domain brain — ad selection, reward/charging, pacing, blacklist screening, scheduling, tokens, caching. Reusable and side-effect-bearing. |
| **Models** | `src/models/` | Mongoose schemas and the only sanctioned access to persistence. |

### 6.3 Backend module inventory

The backend comprises **14 data models**, **~19 controllers**, **12 engine/utility
modules**, **2 middleware**, and **20 route groups**. The functional grouping:

| Domain | Route group | Controller | Key engine(s) | Model(s) |
|---|---|---|---|---|
| Admin auth | `auth.admin` | `auth` | `token` | `User` |
| Marketer auth | `auth.marketer` | `auth` | `token` | `Marketer` |
| Marketers & KYC | `marketer` | `marketer` | — | `Marketer` |
| Campaigns/Ads | `ad` | `ad` | `adEngine` | `Ad` |
| Ad delivery | `link` | `link` | `adEngine`, `token`, `blacklistCheck` | `WatchLink`, `Ad` |
| Tracking | `track` | `track` | `rewardEngine`, `blacklistCheck` | `WatchLink`, `AuditLog`, `Reward` |
| Conversions | `conversion` | `conversion` | — | `Conversion`, `AuditLog` |
| Rewards catalog | `rewardCatalog`, `rewardCatalogPublic` | `rewardCatalog` | — | `RewardCatalog` |
| Budget | `budget` | `budget` | — | `Marketer`, `MarketerTransaction` |
| Wallet | `wallet` | `wallet` | — | `Marketer`, `MarketerTransaction` |
| Billing models | `billingModel` | `billingModel` | — | `BillingModel` |
| Blacklist | `blacklist` | `blacklist` | `blacklistCheck` | `Blacklist` |
| Pacing | `pacing` | `pacing` | `budgetPacing` | `Ad`, `AuditLog` |
| Campaign stats | `campaignStats` | `campaignStats` | — | `AuditLog`, `Reward`, `Ad` |
| Analytics | `analytics` | `analytics`, `adminAnalytics` | — | multiple |
| Reports | `report` | `report` | — | multiple |
| Notifications | `notification` | `notification` | `notify` | `Notification` |
| Schedule | `schedule` | `schedule` | `adEngine` | `Ad` |
| System config | `systemConfig` | `systemConfig` | `internalCache` | `SystemConfig`, `SystemChangeAudit` |

### 6.4 Request lifecycle

Every request flows through the same pipeline before it reaches a controller:

```mermaid
sequenceDiagram
    participant C as Client
    participant EX as Express
    participant MG as Maintenance gate
    participant AU as Auth middleware
    participant RL as Rate limiter
    participant CT as Controller
    participant MO as Model/Engine
    participant DB as MongoDB

    C->>EX: HTTP request (Bearer token?)
    EX->>MG: maintenance mode?
    alt maintenance on (non-exempt route)
        MG-->>C: 503 maintenance
    else
        MG->>AU: verify JWT / role (protected routes)
        AU->>RL: within rate budget?
        RL->>CT: dispatch
        CT->>MO: domain call
        MO->>DB: read / write
        DB-->>MO: result
        MO-->>CT: data
        CT-->>C: JSON { status, ... }
    end
```

Notable pipeline properties:

- **Uniform response envelope.** Successful responses carry `status: true` plus
  payload fields; failures return `status: false` with an `error`/`message` and an
  appropriate HTTP code. The centralized error handler in `src/app.js` is the
  final catch.
- **Body limits.** JSON and URL-encoded bodies are accepted up to a large limit
  (100 MB) to accommodate media metadata and uploads.
- **Public vs protected.** Subscriber-facing tracking/watch/conversion routes are
  public (secured by opaque tokens, not JWT); admin/marketer routes require a
  valid JWT with the correct role.

---

## 7. Technology stack

### 7.1 Backend

| Concern | Technology | Notes |
|---|---|---|
| Runtime | Node.js ≥ 20 | |
| Web framework | Express | Single app, `/api/v1` surface. |
| Data store | MongoDB via Mongoose | 14 collections; TTL indexes for watch-link/blacklist expiry. |
| Media storage | Supabase storage | Campaign video/banner assets. |
| Auth | JWT (bearer) + bcrypt | Admin and marketer scopes. |
| Media processing | fluent-ffmpeg / ffmpeg-static | Video handling. |
| Logging | Winston | Structured application logs. |
| Uploads | Multer | Multipart handling for media/KYC docs. |
| Optional streaming | Kafka (KRaft) | Feature-flagged; see `docs/KAFKA_DESIGN.md`. |

### 7.2 Frontend

| Concern | Technology |
|---|---|
| Framework | Next.js (App Router) + React |
| Styling | Tailwind CSS v4 (`@theme`), custom design system |
| UI primitives | Radix UI / shadcn component library |
| Data fetching | TanStack React Query + a typed `fetchAPI` service layer |
| Charts | Recharts |
| Media playback | hls.js, custom video player |

### 7.3 Cross-cutting

| Concern | Approach |
|---|---|
| Configuration | Environment variables + runtime `SystemConfig` collection |
| Caching | In-process cache (`internalCache`) for engine/config with explicit invalidation |
| Rate limiting | Per-route-group limiter (`rateLimiter`) |
| Scheduling | In-process interval scheduler (`scheduler`) |
| Auditing | `AuditLog` (engagement), `SystemChangeAudit` (admin changes) |

---

## 8. Module deep-dives

This chapter documents each backend module: its responsibility, key functions,
the data it reads and writes, and how it connects to the rest of the system.

> **A foundational rule that recurs below.** The `WatchLink` record is
> **ephemeral** — it carries a 3-hour TTL index (`expires_at`, MongoDB
> `expireAfterSeconds: 0`) and is pruned automatically. `AuditLog`, `Reward`, and
> `MarketerTransaction` are **permanent**. Therefore every module that needs
> history — frequency capping, stats, pacing, conversions — sources from the
> permanent collections, never from `WatchLink`. This split is intentional and
> explains many design choices in this chapter.

### 8.1 Identity & authentication

**Responsibility:** Authenticate the two operator personas (admin, marketer) and
issue the bearer tokens that gate the protected API.

- **Scheme:** stateless JWT bearer. No sessions, no refresh tokens; a single
  24-hour access token. `Authorization: Bearer <token>` is verified by
  `verifyToken` (`src/middleware/auth.middleware.js`) against `JWT_SECRET`.
- **Roles:** derived purely from the JWT `role` claim by `isAdmin` / `isMarketer`
  — there is no per-request database re-check of the user's role.
- **Admin login** (`auth.controller.adminLogin`): looks up `User` by email with
  `role: 'admin'`, compares the password with `bcrypt.compare`, and signs
  `{ id, role: 'admin', email, name }`. There is no admin self-registration;
  admins are provisioned out-of-band via a seed script.
- **Marketer login/registration** live in `marketer.controller`: `login` signs
  `{ user_id, role: 'marketer', email, name, status }`; `register` is
  self-service, hashes the password with bcrypt (cost 10), creates a `Marketer`
  with `status: 'pending'` and zero budget, and **does not** return a token
  (the account awaits admin approval).

| Property | Admin token | Marketer token |
|---|---|---|
| User id claim | `id` | `user_id` |
| `role` | `admin` | `marketer` |
| Extra claims | `email`, `name` | `email`, `name`, `status` |
| Expiry | 24h | 24h |

> **Known inconsistencies (documented, not blocking):** the id claim is named
> `id` for admins but `user_id` for marketers; `verifyToken` returns `403` for a
> missing token but `401` for an invalid one. Integrators and future refactors
> should be aware of both.

### 8.2 Marketer management & KYC

**Responsibility:** Manage advertiser accounts, their business/KYC profile, and
their lifecycle from application to active spender.

- **Model:** `Marketer` holds identity (`name`, `email` unique, hashed
  `password`), budgets (`total_budget`, `remaining_budget`), a business profile
  (`company_name`, `business_reg_number`, `business_address`,
  `business_category`, `contact_person{}`), an array of `kyc_documents[]`
  subdocuments, and two lifecycle fields.
- **Account status** (`status`): `pending` → `active` / `deactivated` /
  `rejected`, plus `pendingPassChange` (admin-created accounts awaiting first
  password set) and `inactive`.
- **KYC status** (`kyc_status`): `unverified` → `pending` / `pending_review` →
  `verified` / `rejected`.
- **KYC upload** (`uploadKYCDoc`): accepts a multipart `document`, uploads it to
  the Supabase `kyc` storage bucket, and appends a `kyc_documents` entry with the
  public URL and a per-document `status` (`pending`/`approved`/`rejected`).
- **Endpoints:** create (admin), list, get, update (profile/budget/KYC/status),
  update-password (flips `pendingPassChange` → `active`), KYC upload.

```mermaid
stateDiagram-v2
    [*] --> pending: self-register
    [*] --> pendingPassChange: admin creates
    pendingPassChange --> active: set password
    pending --> active: admin approve (kyc verified)
    pending --> rejected: admin reject
    active --> deactivated: admin suspend
    deactivated --> active: admin reinstate
```

### 8.3 Media storage & processing

**Responsibility:** Store and serve campaign creatives and KYC documents.

- **Supabase storage** is used purely as an object store (no Supabase Auth/DB).
  Three buckets: `videos` (video creatives + HLS `.m3u8`/segment outputs),
  `banners` (banner images), and `kyc` (compliance documents).
- **Video processing:** on ad creation the backend transcodes the uploaded video
  to HLS using `fluent-ffmpeg` / `ffmpeg-static`, with a fallback to the raw file
  if transcoding fails. Binary uploads go to the Supabase Storage REST API via a
  dedicated `axios` instance; the JS client is retained for `getPublicUrl`.
- **Serving:** `GET /api/v1/ad/video/:id/:file?` resolves to the stored media URL
  (302 redirect). The frontend watch flow plays HLS via `hls.js`.

> **Operational note:** the Supabase upload path disables TLS verification
> (`rejectUnauthorized: false`) as a workaround for Node binary-upload behavior.
> This is called out in §10 Security as a hardening item.

### 8.4 Campaign / ad management

**Responsibility:** The advertiser's campaign object — its creative, pricing,
schedule, targeting, reward, and approval lifecycle.

- **Model:** `Ad` (see §17.1 for the full field reference). Highlights:
  `billing_model` (default `cpv`), `cost_per_view`, `cost_per_click`,
  `budget_allocation` + `remaining_budget`, `rate_tier` (`normal`/`premium`),
  `priority` (1–10, default 5), `campaign_type`
  (`video_ads`/`banner_ads`/`interstitial`), a `targeting{}` sub-object
  (device_types, platforms, countries, hours), an optional `reward_catalog_id`,
  and `is_house` for fallback house ads.
- **Status lifecycle:** `pending_approval` → (admin approves) `active`, or via
  scheduling `scheduled` → `active` → `expired`, plus `paused` (manual or
  automatic when budget is exhausted).
- **Creation** (`ad.controller.createWithUpload`): multipart upload of `video`
  (+ optional `banner`), transcode to HLS, persist the `Ad` as
  `pending_approval`. **Approval** (`approve`) flips status to `active` and writes
  a `SystemChangeAudit` record.
- **Cache coupling:** any create/update/approve/pause invalidates the ad-engine
  inventory cache (§8.5) so selection reflects the change within its short TTL.

```mermaid
stateDiagram-v2
    [*] --> pending_approval: create + upload
    pending_approval --> active: admin approve
    pending_approval --> scheduled: set future start
    scheduled --> active: scheduler (start_date reached)
    active --> paused: manual pause / budget exhausted
    paused --> active: resume / wallet top-up
    active --> expired: scheduler (end_date passed)
```

### 8.5 Ad delivery engine

**Responsibility:** Choose the best ad to serve a given subscriber, honoring
funding, frequency capping, targeting, and a premium-traffic bias — always
guaranteeing a fill via house ads.

`adEngine` (`src/utils/adEngine.js`) is the most sophisticated engine in the
system. Its tunable configuration is layered: **hard-coded defaults → DB
overrides loaded at boot (`loadConfigFromDB`) → live admin updates
(`setConfig` via the engine settings endpoint)**.

| Config key | Default | Meaning |
|---|---|---|
| `PREMIUM_TRAFFIC_SHARE` | 0.6 | Fraction of traffic biased toward `premium` rate-tier ads. |
| `FREQ_WINDOW_DAYS` | 7 | Frequency-cap window. |
| `MAX_PER_AD_PER_WINDOW` | 5 | Max exposures of one ad to one subscriber per window. |
| `COOLDOWN_HOURS` | 24 | Minimum spacing before re-serving the same ad. |
| `EXPOSURE_CACHE_TTL` | 60s | Per-subscriber exposure-map cache. |

**Inventory caching.** `getActiveAds()` queries funded, active, non-house ads
(sorted by `priority desc`) and caches the result for **15 seconds**;
`getHouseAds()` similarly caches house ads. `getExposureMap(msisdn)` counts
per-ad exposures in the frequency window by reading **`AuditLog` `link_created`
events** (not `WatchLink`, which would have expired), cached 60s per subscriber.

**Selection pipeline — `selectAd(msisdn, options)`:**

```mermaid
flowchart TB
    S["selectAd(msisdn)"] --> A[Active funded ads<br/>15s cache]
    A --> T1{tag targeting?}
    T1 -->|filter, else keep all| T2{audience targeting?<br/>device/platform/country/hour}
    T2 -->|filter, else keep all| FC[Frequency cap<br/>eligible vs cooled]
    FC --> W[Weighted pick<br/>premium vs normal · priority · freshness]
    W --> R{picked?}
    R -->|eligible| OUT[Serve ad]
    R -->|none eligible| CD[Serve cooled ad]
    CD --> R2{available?}
    R2 -->|no| HA[Serve house ad]
    HA --> R3{available?}
    R3 -->|no| LR[Last resort: first active ad]
    LR --> R4{inventory empty?}
    R4 -->|yes| NULL[Return null → 503]
```

- **Weighting** (`pickWeighted`): the candidate pool is split into `premium` and
  `normal`; a coin flip weighted by `PREMIUM_TRAFFIC_SHARE` picks the pool. Within
  it, each ad's weight is `max(1, priority) × freshnessBoost` (unseen ads get a
  2× boost), then a uniform pick over the expanded weighted array.
- **Graceful fallbacks:** targeting that empties the pool falls back to the full
  pool; no eligible ad falls back to a cooled ad, then a house ad, then the first
  active ad, and only returns `null` when inventory is truly empty.
- **Invalidation:** `invalidateCache()` (inventory) fires on every money
  movement, status change, and scheduler pass; `invalidateExposure(msisdn)` fires
  after a completed watch.

### 8.6 Watch & tracking lifecycle

**Responsibility:** Drive a single ad view from link creation through completion,
producing the events that charge the advertiser and reward the subscriber.

This is the platform's core transaction. It spans `link.controller` (link + video
resolution) and `track.controller` (start/complete/ping/click), coordinated by a
per-session `secure_key` and the `WatchLink` record.

```mermaid
sequenceDiagram
    participant CH as Delivery channel
    participant SUB as Subscriber (watch flow)
    participant API as Backend
    participant ENG as adEngine
    participant DB as MongoDB

    Note over API: link creation
    CH->>API: POST /link/create { msisdn }
    API->>API: blacklistCheck.checkAll(msisdn, ip)
    alt blocked
        API->>DB: AuditLog(blacklist_blocked)
        API-->>CH: 403
    else allowed
        API->>ENG: selectAd(msisdn)
        API->>DB: WatchLink(pending) + AuditLog(link_created, sms_sent)
        API-->>CH: { token, watch_url, secure_key }
    end

    Note over SUB: engagement
    SUB->>API: GET /link/:token (meta_base64)
    API->>DB: WatchLink → opened + AuditLog(opened)
    API-->>SUB: { video_url, secure_key }
    SUB->>API: POST /track/start { token, meta, secure_key }
    API->>DB: fraud check, started + AuditLog(started), rotate key
    SUB->>API: POST /track/ping { token, position, secure_key }
    API->>DB: last_position / max_position / drop_off
    SUB->>API: POST /track/complete { token, meta, secure_key }
    API->>DB: completed + AuditLog(completed)
    API->>API: charge (CPV) + grant reward (idempotent)
    API->>ENG: invalidateExposure(msisdn)
    API-->>SUB: { reward: granted, secure_key }
```

**Security & anti-fraud properties of the lifecycle:**

- **`secure_key` gating.** `start`, `complete`, and `ping` require the current
  per-session `secure_key`, which is **rotated on each transition** — a replayed
  or stale key is rejected (403).
- **Ordering enforcement.** `complete` requires the session to be in `started`
  state; otherwise it writes a `fraud_attempt_completion_without_start` audit
  record and returns 403. This blocks "skip to complete" abuse.
- **Expiry.** Sessions past `expires_at` (3h) return 410.
- **Meta validation.** Each transition validates a base64 client-context blob
  (`meta.js`): required `msisdn` (must match `^251\d{9}$`, Ethiopia), `ip`,
  `userAgent`, `device{}`, `location{}`; the real client IP is derived from
  `x-forwarded-for`.
- **Drop-off analytics.** `ping` records `last_position`, `max_position_reached`
  (monotonic), and `drop_off_point` for retention charts.
- **Dedupe.** `link/create` returns an existing same-day session for a msisdn
  rather than minting duplicates (logged as an SMS "resend").

**The charge + reward step (on `complete`):** load the ad, normalize its billing
model, charge the marketer if the model bills on view (`cpv`/`cpv_cpc`), grant
the reward unless the model is pure `cpc`, then invalidate the subscriber's
exposure cache. See §8.7 and §8.8 for the money mechanics.

### 8.7 Reward engine & catalog

**Responsibility:** Determine what a subscriber earns and grant it exactly once
per watch session; maintain the catalog of reward types.

- **Reward grant** (`rewardEngine.grantReward(msisdn, token)`): **idempotent by
  `token`** — if a `Reward` already exists for the session it returns the existing
  grant (`duplicate: true`) without creating another. Otherwise it creates a
  `Reward { msisdn, token, ad_id, offer_id, status: 'granted' }`. This idempotency
  is what makes retries and the optional Kafka pipeline safe.
- **When rewards are granted:** on `complete` for view-billed models
  (`cpv`, `cpv_cpc`); on first `click` for pure `cpc`.
- **Reward catalog** (`RewardCatalog`): admin-managed entries with a `type`
  (`gold`/`data`/`airtime`/`voucher`), `value`, `unit`, `display_label`, `icon`,
  and `active` flag. A public endpoint lists active rewards (seeding defaults if
  the collection is empty); admin CRUD manages them. An `Ad` may reference a
  specific catalog entry via `reward_catalog_id`.

### 8.8 Budget, wallet & billing

**Responsibility:** Track advertiser money — allocation, spend, top-ups — and
charge campaigns according to their billing model.

**Billing models** (`rewardEngine` normalization): three canonical models, with
legacy aliases mapped in:

| Canonical | Aliases | Charges on view? | Charges on click? |
|---|---|---|---|
| `cpv` | `view_only`, `standard` | yes (`cost_per_view`) | no |
| `cpv_cpc` | `view_and_click` | yes | yes (`cost_per_click`) |
| `cpc` | `click_only` | no | yes |

The `BillingModel` collection additionally stores named rate templates
(`slug`, `cpv_rate`, `cpc_rate`, `features{}`) used by the admin UI.

**The money mover** (`rewardEngine.deduct`, shared by view and click charges):

```mermaid
flowchart TB
    D["deduct(marketer, ad, cost)"] --> H{ad.is_house?}
    H -->|yes| NOOP[No charge]
    H -->|no| Z{cost <= 0?}
    Z -->|yes| NOOP
    Z -->|no| M[marketer.remaining_budget -= cost<br/>floored at 0]
    M --> AB{ad has remaining_budget?}
    AB -->|yes| AD[ad.remaining_budget -= cost]
    AD --> PA{ad budget <= 0?}
    PA -->|yes| PAUSE[ad.status = paused]
    M --> WAL{wallet <= 0?}
    WAL -->|yes| PALL[pause ALL marketer ads]
    M --> INV[adEngine.invalidateCache]
    INV --> TX[write MarketerTransaction<br/>type: deduction]
```

- Budget is decremented on **both** `Ad.remaining_budget` and
  `Marketer.remaining_budget` together, so the "funded" filter in ad selection
  stays truthful. An ad whose per-campaign budget hits zero is auto-paused; a
  marketer whose wallet empties has **all** their ads paused.
- Every charge writes a `MarketerTransaction` (`deduction`) — the **source of
  truth for total spend** used by pacing and reports.
- **Admin budget** endpoints (`/budget/topup`, `/budget/deduct`) let operators
  adjust balances (with a reason), writing matching transactions.
- **Self-service wallet** endpoints (`/wallet/*`, owner-scoped) let a marketer
  view balance, list paginated transactions, and top up — a top-up reactivates
  ads paused for lack of funds.

### 8.9 Conversion tracking

**Responsibility:** Attribute downstream advertiser-side conversions (sign-ups,
purchases) back to the ad that drove them — even after the watch session has
expired.

- **Context resolution** (`resolveContext`): a three-tier fallback — live
  `WatchLink` → most recent `AuditLog` for the token (survives the 3h TTL) →
  `Ad` lookup by a supplied `ad_id`. This is why conversions can be recorded long
  after the view.
- **Postback** (`POST /conversion/:token`): server-to-server; records a
  `Conversion { source: 'postback', type, value, meta }`.
- **Pixel** (`GET /conversion/:token/pixel.gif`): an `<img>` beacon; records a
  `Conversion { source: 'pixel' }` and **always** returns a 1×1 transparent GIF
  (even on error) so advertiser pages never break.
- **Stats** (`GET /conversion/stats/:adId`, owner-scoped): conversions vs views vs
  clicks, with `conversion_rate` and `click_conversion_rate`, plus a per-type
  value breakdown.

### 8.10 Budget pacing & alerts

**Responsibility:** Tell advertisers whether campaigns are spending on plan and
surface budget/expiry risks — pure computation, no writes.

- **Pacing** (`computePacing`): `spentToday` (from today's `completed` audit
  count × CPV), `dailyTarget` (remaining budget ÷ days left), a `pace`
  classification (`under` < 0.8, `on`, `over` > 1.2 of target), `usagePct`, and
  the exact `totalSpent` (sum of `MarketerTransaction` deductions). Note the
  deliberate split: `spentToday` is a CPV estimate from view counts, `totalSpent`
  is exact from the transaction ledger.
- **Alerts** (`computeAlerts`): wallet-low (≤15% critical, ≤30% warning),
  per-campaign budget-low (≤10%/≤25%), and ending-soon (≤1 day/≤3 days), returned
  with `total`/`critical`/`warning` counts.

### 8.11 Analytics, stats & reporting

**Responsibility:** Turn the permanent event log into dashboards and reports.

Three cooperating surfaces, all sourcing from `AuditLog` + `Reward` +
`MarketerTransaction` (never `WatchLink`):

- **`analytics` / `adminAnalytics`** — broad rollups: per-ad and per-marketer
  analytics, audit and watch-link queries, per-user (msisdn) history, rewards
  analytics, and the admin dashboards (global KPIs, fraud, budget).
- **`campaignStats`** — granular per-campaign drill-down: aggregate totals
  (impressions/opens/starts/completions/clicks/rewards, completion-rate, CTR), a
  daily **timeseries** (1–90 days, zero-filled for continuity), and a
  per-marketer overview rolled up across campaigns.
- **`report`** — structured, paginated campaign-performance rows and a rolled-up
  summary (impressions, completions, rewards, spend, active campaigns, remaining
  budget) over a date window.

The event-type vocabulary in `AuditLog` is the backbone of all of this:
`link_created`, `sms_sent`, `opened`, `started`, `completed`, `click`/`clicked`,
plus fraud markers (`blacklist_blocked`, `fraud_attempt_completion_without_start`).

### 8.12 Notifications

**Responsibility:** In-app notifications for marketers and admins.

- **Model:** `Notification` is polymorphic — `recipient_type`
  (`marketer`/`admin`) + `recipient_id` resolve the target; fields are `type`,
  `title`, `message`, `read`, `link`.
- **Helper:** `notify()` creates a notification and is **non-fatal by design** —
  wrapped in try/catch so a notification failure never disrupts the flow that
  triggered it (e.g. a budget alert).
- **Endpoints:** list (newest-first, cap 100), unread-count, mark-one-read,
  mark-all-read.

### 8.13 Scheduler

**Responsibility:** Move campaigns through their scheduled lifecycle without
operator intervention.

- **`scheduler`** runs one lifecycle pass immediately at boot (correcting stale
  states), then every **60 seconds**. Each pass (a) activates `scheduled` ads whose
  `start_date` has arrived and (b) expires `active` ads past their `end_date`.
- Every DB operation is independently guarded, so a transient failure only logs.
  If anything changed, it invalidates the ad-engine cache so fresh inventory is
  served immediately.
- It is an **in-process interval** on the single app process — see §14 for how
  this behaves under horizontal scaling and how the optional Kafka topology
  separates it.

### 8.14 System config & maintenance

**Responsibility:** Change platform behavior at runtime without a redeploy.

- **`SystemConfig`** is a generic `key`/`value` collection. Known keys drive the
  ad engine (`engine.premium_share`, `engine.freq_window_days`,
  `engine.max_per_ad`, `engine.cooldown_hours`) and maintenance mode
  (`maintenance_mode`).
- **Engine settings** endpoints read the merged DB + live config and, on update,
  **persist to DB and apply to the running engine** (`adEngine.setConfig`) so
  tuning takes effect immediately.
- **Maintenance mode** is enforced by `maintenance.middleware`: a global env
  kill-switch (`MAINTENANCE_MODE=true`) blocks everyone with 503; otherwise the
  DB `maintenance_mode` flag blocks non-admins while letting authenticated admins
  through. Admin changes are recorded in `SystemChangeAudit`.

---

## 9. Fraud & abuse controls

Integrity is a first-class concern because the platform pays real value for
engagement. Controls are layered across the request lifecycle.

### 9.1 Control layers

```mermaid
flowchart LR
    A[Link creation] --> B[Blacklist screen<br/>msisdn / ip / device / ua]
    B --> C[Session secure_key<br/>rotated per transition]
    C --> D[Order enforcement<br/>complete requires started]
    D --> E[Meta validation<br/>msisdn/ip/device/location]
    E --> F[Change detection<br/>ip / user-agent / device]
    F --> G[Fraud flags on audit<br/>fraud_detected]
    G --> H[Exclude from billing<br/>+ admin fraud dashboard]
```

| Control | Where | Effect |
|---|---|---|
| **Blacklist screening** | `blacklistCheck.checkAll` at link creation | Blocks known-bad `msisdn`/`ip`/`device`/`user_agent`; writes `blacklist_blocked` audit; 403. |
| **Secure-key rotation** | `track.controller` start/complete/ping | A fresh per-session key each transition; stale/replayed keys rejected. |
| **Order enforcement** | `complete` handler | Completion without a prior `started` is logged as fraud and blocked. |
| **Meta validation** | `meta.js` | Rejects malformed client context; pins the real IP from `x-forwarded-for`. |
| **Change detection** | `WatchLink.detectChange`, `updateWatchSession` | Flags IP / user-agent / device changes mid-session (`IP_MISMATCH`, `USER_AGENT_CHANGE`, `DEVICE_CHANGE`). |
| **Session expiry** | `WatchLink` TTL (3h) | Bounds the window in which a token is usable. |
| **Rate limiting** | `rateLimiter` per route group | Caps abusive request volume per IP. |

### 9.2 Blacklist subsystem

- **Model:** `Blacklist` keyed by (`type`, `value`) — `type ∈ {msisdn, ip,
  device, user_agent}` — with `severity ∈ {warn, block, permanent}`, an
  `is_active` flag, an optional `expires_at` (TTL auto-expiry), and `hit_count` /
  `last_hit_at` telemetry.
- **Screening:** `blacklistCheck` loads active, non-expired entries into indexed
  `Set`s (cached 30s) and evaluates a request against all fields; a match at
  `block`/`permanent` severity blocks the request and increments the entry's hit
  counter (fire-and-forget).
- **Management:** admin endpoints add, bulk-add (≤500), list/filter, update,
  soft-deactivate, and permanently delete entries. The admin UI additionally
  surfaces restore of soft-deleted entries.

### 9.3 Audit trail

Two independent audit streams provide traceability:

- **`AuditLog`** — the engagement event stream (`link_created`, `opened`,
  `started`, `completed`, `click`, `sms_sent`, fraud markers), each carrying
  msisdn/token/ad/marketer, device/location, and a `fraud_detected` flag. This is
  the substrate for analytics, pacing, frequency capping, and conversion context
  resolution.
- **`SystemChangeAudit`** — administrative changes (e.g. ad approval) with
  before/after field values and the acting operator.

### 9.4 Known gaps (documented for hardening)

The following are accurate observations about the current implementation, listed
so integrators and maintainers can plan around them:

- **DEVICE_CHANGE flag is ineffective.** The completion fraud check reads
  `payload.deviceInfo?.model`, but `meta.js` emits `payload.device` — so the
  device-change comparison is against `undefined`. IP and user-agent checks work.
- **Click audit rows.** The `click` handler bills and rewards but does not itself
  write a `click` audit event, while stats/CTR count `type: click`/`clicked`;
  click metrics depend on that row being written elsewhere and may undercount.
- **Owner-scoping is uneven.** Some marketer-facing endpoints enforce that a
  marketer may only touch their own resources (`wallet.*`, `schedule.*`,
  `pacing.*`, `conversion.getStats`); others trust any authenticated caller
  (`marketer.*`, `budget.getTransactions`, `analytics.*`, `stats.*`,
  `reports.*`). See §10.4.

---

## 10. Security architecture

### 10.1 Authentication & authorization

- **Stateless JWT bearer**, `JWT_SECRET`-signed, 24-hour expiry, verified on every
  protected route. Roles come from the token claim; there is no server-side
  session store.
- **Two scopes:** `admin` (operators) and `marketer` (advertisers). Subscriber and
  partner traffic is unauthenticated but secured by **opaque tokens** and the
  per-session `secure_key`, not JWT.
- **Password storage:** bcrypt (cost 10) for both admin (`User`) and marketer
  accounts.

### 10.2 Trust boundaries

```mermaid
flowchart TB
    subgraph Public["Public / untrusted"]
      SUB[Subscribers]
      PART[Partners]
    end
    subgraph AuthZ["Authenticated"]
      ADM[Admins]
      MKT[Marketers]
    end
    subgraph Edge["Edge"]
      PROXY["Next.js proxy<br/>(same-origin, forwards Bearer)"]
    end
    API["Backend API<br/>JWT + role gates + rate limit + maintenance"]
    DB[("MongoDB")]
    SUB -->|opaque token + secure_key| API
    PART -->|postback token| API
    ADM & MKT --> PROXY --> API
    API --> DB
```

### 10.3 Middleware pipeline (security-relevant)

1. **CORS** — currently permissive (all origins).
2. **Maintenance gate** — applied twice (before and after auth) so the admin
   bypass can see `req.user`.
3. **JWT verification** — draws the auth boundary; everything mounted after it
   requires a valid token.
4. **Role gates** — `isAdmin` / `isMarketer` on specific routes.
5. **Rate limiting** — per route group (see §13.2).

### 10.4 Authorization matrix (representative)

| Resource | Admin | Marketer | Public |
|---|---|---|---|
| Marketer CRUD | full | any authenticated (not owner-scoped) | — |
| Campaign approve / list-all | yes | — | — |
| Wallet balance / top-up | — | own only | — |
| Schedule / pacing / conversion-stats | yes | own only | — |
| Budget top-up / deduct | yes | — | — |
| Blacklist / billing-models / system-config | yes | — | — |
| Tracking / watch / conversion postback | — | — | token-secured |

> **Hardening backlog (documented):** tighten CORS to known origins; make
> owner-scoping uniform across all marketer-facing reads; re-enable TLS
> verification on the Supabase upload path and the frontend proxy
> (`NODE_TLS_REJECT_UNAUTHORIZED=0` is currently set); consider moving the
> frontend JWT out of `localStorage` (XSS exposure) to a `HttpOnly` cookie;
> normalize the `id` vs `user_id` claim and the 401/403 responses.

### 10.5 Data protection

- Subscriber identifiers (`msisdn`) are treated as sensitive; access is behind
  authentication and, for marketers, scoped where enforced.
- Media and KYC documents live in dedicated Supabase buckets.
- The ephemeral `WatchLink` TTL limits how long a live session (and its device /
  location context) is retained; permanent records keep only what analytics and
  reconciliation require.

---

## 11. Frontend architecture

The `adlaunch-next` application (Next.js App Router, React 19, Tailwind v4) serves
three audiences from one codebase: **Admin Console**, **Marketer Hub**, and the
subscriber **Watch Flow**.

### 11.1 Stack

| Concern | Choice |
|---|---|
| Framework | Next.js (App Router) + React 19, React Compiler enabled |
| Styling | Tailwind CSS v4 via `@theme` in `globals.css` (no `tailwind.config.js`) |
| UI library | Radix primitives wrapped as a local shadcn library (~60 components in `src/components/ui/`) |
| Server state | TanStack React Query 5 |
| Charts | Recharts 3 |
| Forms | react-hook-form + zod |
| Toasts | sonner + shadcn toaster |
| Media | hls.js |
| Exports | xlsx, jspdf (+ autotable) |
| Theming | next-themes (dark mode) |

### 11.2 Application structure

```mermaid
flowchart TB
    subgraph Next["adlaunch-next (Next.js)"]
      ROOT["Root layout + Providers<br/>(React Query · Tooltip · Toasters · MaintenanceGuard)"]
      subgraph Personas
        ADM["/admin/* — Admin Console<br/>(AdminLayout)"]
        MKT["/marketer/* — Marketer Hub<br/>(MarketerLayout)"]
        WATCH["/watch — Subscriber flow<br/>(server actions)"]
        PUB["/, /contact, /privacy, /terms"]
      end
      PROXY["/api/proxy/[...path]<br/>same-origin → backend"]
    end
    API["Backend API"]
    ADM & MKT --> PROXY --> API
    WATCH -->|server actions, direct| API
```

- **Route guards** are client-side: `DashboardLayout` reads `token` + `role` from
  `localStorage` and redirects on mismatch; `MarketerLayout` further gates on
  marketer `status`, showing `MarketerStatusView` until the account is active
  (KYC/Settings excepted).
- **Data path:** components call a typed `fetchAPI` (or `fetchStats`) that injects
  the `Authorization: Bearer` header and targets the same-origin
  `/api/proxy/...`, which forwards to the backend. A `401` clears auth and
  redirects to the correct login. 5xx and network errors retry with backoff.
- **Watch flow** uses Next **server actions** (`getVideoDetails`,
  `startTracking`, `completeTracking`, `pingTracking`) that call the backend
  directly, building the base64 `meta` blob from request headers.

### 11.3 Admin Console pages

| Route | Purpose |
|---|---|
| `/admin/dashboard` | Platform KPIs, approval queues, engine/system health. |
| `/admin/marketers`, `/admin/marketers/[id]` | Marketer list + detail (KYC, budget, ads). |
| `/admin/campaigns`, `/admin/campaigns/[id]` | Cross-marketer campaigns + detail (stats, schedule). |
| `/admin/rewards` | Reward catalog CRUD. |
| `/admin/analytics` | Platform-wide performance analytics. |
| `/admin/fraud` | Fraud & security dashboard. |
| `/admin/blacklist` | Blacklist manager (add/bulk/restore/delete). |
| `/admin/budget` | Billing models / financial controls. |
| `/admin/lookup`, `/admin/msisdn` | Subscriber lookup by MSISDN. |
| `/admin/audit` | Audit-log viewer. |
| `/admin/upload` | Create/upload a campaign. |
| `/admin/simulator` | Watch-link simulator for testing delivery. |
| `/admin/settings` | System config incl. maintenance mode + engine tuning. |

### 11.4 Marketer Hub pages

| Route | Purpose |
|---|---|
| `/marketer/dashboard` | Overview & stats. |
| `/marketer/campaigns`, `/marketer/campaigns/[id]` | Ad inventory + campaign detail (stats, pacing, schedule). |
| `/marketer/upload` | Launch a campaign (video/banner, CTA, reward, schedule). |
| `/marketer/reports` | Period-based analytics/reports (with export). |
| `/marketer/wallet` | Balance, transactions, top-up. |
| `/marketer/kyc` | KYC document upload. |
| `/marketer/settings`, `/marketer/update-password` | Account settings / forced password change. |

### 11.5 Design system

The shared shell (`DashboardLayout` + `DashboardSidebar` + `DashboardHeader`) is
common to both personas, differentiated by `userType` and nav config. On top of
the shadcn library sits a small motion/UX design system: `Reveal`/`Stagger`
(entrance motion), an animated count-up `StatCard` with sparklines, `PageHeader`,
`EmptyState`, a promise-based `useConfirm` dialog, `apiErrorToast`/`withToast`
helpers, and `format.ts` currency/number/`useCountUp` utilities — all themed by an
orange brand palette with full dark-mode support and a `prefers-reduced-motion`
guard.

---

## 12. Data & event flow

### 12.1 The event vocabulary

Everything analytical in the platform derives from a small set of **event types**
written to `AuditLog`, plus the permanent `Reward` and `MarketerTransaction`
records. The `WatchLink` is a short-lived coordination record; it is not a source
of history.

| Event (`AuditLog.type`) | Emitted when | Consumed by |
|---|---|---|
| `link_created` | A watch link is minted | Frequency capping (exposure map), impressions |
| `sms_sent` | Delivery message logged (new/resent) | Delivery telemetry |
| `opened` | Token resolved to a video | Funnel: opens |
| `started` | Playback started | Funnel: starts; fraud flags |
| `completed` | Playback completed | Charging trigger, completions, pacing |
| `click` / `clicked` | CTA clicked | CTR, click billing |
| `blacklist_blocked` | Screening blocked a request | Fraud dashboard |
| `fraud_attempt_completion_without_start` | Order violation | Fraud dashboard |

### 12.2 End-to-end charging data flow (authoritative)

```mermaid
flowchart TB
    L[POST /link/create] -->|blacklist ok| SEL[adEngine.selectAd]
    SEL --> WL[(WatchLink: pending)]
    L --> A1[(AuditLog: link_created, sms_sent)]
    OPEN[GET /link/:token] --> WL2[(WatchLink: opened)]
    OPEN --> A2[(AuditLog: opened)]
    ST[POST /track/start] --> WL3[(WatchLink: started + key rotate)]
    ST --> A3[(AuditLog: started)]
    CP[POST /track/complete] --> WL4[(WatchLink: completed)]
    CP --> A4[(AuditLog: completed)]
    CP --> CHG[rewardEngine.deduct]
    CHG --> MK[(Marketer.remaining_budget -=)]
    CHG --> AD[(Ad.remaining_budget -=)]
    CHG --> TX[(MarketerTransaction: deduction)]
    CP --> RW[rewardEngine.grantReward]
    RW --> RWD[(Reward: granted)]
    CP --> INV[adEngine.invalidateExposure]
    POST[POST /conversion/:token] --> CTX[resolveContext]
    CTX --> CV[(Conversion)]
```

### 12.3 Consistency & idempotency properties

- **Dual-ledger budget.** A charge decrements both `Ad.remaining_budget` and
  `Marketer.remaining_budget`, and writes a `MarketerTransaction`. The transaction
  ledger is the authoritative spend record; the two `remaining_budget` fields keep
  the live serving filter correct.
- **Idempotent reward.** `grantReward` is keyed to the session `token`; a repeat
  is a no-op. This means a retried `complete` never double-rewards.
- **Auto-pause invariants.** An ad at zero budget is paused; a marketer at zero
  wallet has all ads paused — both invalidate the ad-engine cache so exhausted
  inventory stops serving within the 15-second cache window.
- **Cache coherence.** Inventory cache (15s) is invalidated on every money
  movement, status change, and scheduler pass; per-subscriber exposure cache (60s)
  is invalidated after each completed watch.

### 12.4 Streaming: the optional Kafka pipeline

Today the charge → reward → audit → conversion work runs **synchronously** inside
the tracking request. The platform includes a fully-specified **optional Kafka
design** (`docs/KAFKA_DESIGN.md`, feature-flagged `KAFKA_ENABLED`, off by default)
that moves this work onto durable asynchronous workers **without changing business
behavior**, because the handlers are already idempotent (§12.3).

```mermaid
flowchart LR
    subgraph Sync["Kafka OFF (default)"]
      RQ1[track/complete] --> INL[inline: charge · reward · audit]
    end
    subgraph Async["Kafka ON (optional)"]
      RQ2[track/complete] --> PROD[produce event]
      PROD --> TOP[[Kafka topics]]
      TOP --> CW[charging-worker]
      TOP --> RW2[reward-worker]
      TOP --> FW[fraud-worker]
      TOP --> AW[audit-worker]
    end
```

The switch is a thin event-bus adapter (`InlineBus` vs `KafkaBus`) invoking the
same engine functions. Topics are keyed by `marketer_id` (charging) and `msisdn`
(reward) so per-wallet and per-subscriber ordering is preserved without
distributed locks. See the Kafka document for topic design, delivery guarantees,
DLQ handling, and the single-VM / 4-VM / Docker / Kubernetes topologies.

---

## 13. Integration specifications (API)

This chapter is the integration reference. Unless noted, every endpoint is under
the `/api/v1` prefix and returns the standard envelope
`{ status: true, ... }` on success or `{ status: false, error }` on failure.

### 13.1 Conventions

- **Auth:** `Authorization: Bearer <JWT>`; verified against `JWT_SECRET`.
  Missing token → 403; invalid → 401. Admin tokens carry
  `{ id, role: 'admin', email, name }`; marketer tokens
  `{ user_id, role: 'marketer', email, name, status }`; both expire in 24h.
- **Roles:** `isAdmin` / `isMarketer` gate specific routes; some marketer routes
  are owner-scoped inside the controller.
- **Maintenance:** non-public routes return 503 when maintenance mode is on
  (admins bypass).
- **Errors:** `{ status:false, error }` with an appropriate HTTP status; the
  centralized handler catches uncaught errors as 500.
- **Subscriber/partner routes** (tracking, watch, conversion) are **public**,
  secured by opaque tokens and the per-session `secure_key` rather than JWT.

### 13.2 Rate limits (per mount group, 60-second window)

| Mount | Limit | Mount | Limit |
|---|---|---|---|
| `/auth/marketer` | 20 | `/analytics` | 1000 |
| `/conversion` | 300 | `/stats` | 1000 |
| `/link`, `/video` | 200 each | `/notifications` | 1000 |
| `/track` | 300 | `/marketer` | 500 |
| `/blacklist` | 200 | `/budget` | 500 |
| `/billing-models` | 200 | `/pacing` | 500 |
| `/reports` | 200 | `/wallet` | 200 |
| `/schedule` | 200 | `/reward-catalog` (admin) | 200 |
| `/system-config` | 100 | `/auth/admin`, `/ad` | none |

Over-limit responses are `429` with `retry_after_ms` and `X-RateLimit-*` headers.

### 13.3 Auth

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/admin/login` | public | Admin login → `token`, `user`. |
| GET | `/auth/admin/me` | JWT | Return the decoded token. |
| POST | `/auth/marketer/login` | public | Marketer login → `token`, `marketer`. |
| POST | `/auth/marketer/register` | public | Self-service signup (status `pending`, no token). |

### 13.4 Marketers (JWT)

| Method | Path | Purpose |
|---|---|---|
| POST | `/marketer/create` | Create a marketer with budget. |
| POST | `/marketer/update-password` | Set/replace password (activates `pendingPassChange`). |
| GET | `/marketer/` | List marketers. |
| GET | `/marketer/:id` | Get one. |
| PUT | `/marketer/:userId` | Update profile / budget / KYC / status. |
| POST | `/marketer/:id/kyc` | Upload a KYC document (multipart `document`, `doc_type`). |

### 13.5 Campaigns / Ads

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/ad/create` | JWT (multipart) | Create ad + upload video (HLS) + banner; status `pending_approval`. |
| GET | `/ad/list` | admin | List all ads (marketer populated). |
| GET | `/ad/marketer/:marketerId` | JWT | List a marketer's ads. |
| POST | `/ad/approve` | admin | Approve → `active` (+ change audit). |
| GET | `/ad/video/:id/:file?` | public | Redirect to the media URL. |
| POST | `/ad/click/:token` | public | Record a click (bills/rewards on CPC). |
| POST | `/ad/{start,complete,ping}` | public | Aliases of the tracking handlers. |

### 13.6 Delivery links & tracking (public, token-secured)

| Method | Path | Purpose |
|---|---|---|
| POST | `/link/create` | Blacklist-check, select ad, mint token (+ mock SMS). Body: `msisdn`. |
| GET | `/link/:token` | Resolve token → `video_url`; opens session; needs `meta_base64`. |
| GET | `/video/:token` | Alias of the above. |
| POST | `/track/start` | Mark `started`; rotate `secure_key`. Body: `token, meta, secure_key`. |
| POST | `/track/complete` | Mark `completed`; charge (CPV) + reward. Body: `token, meta, secure_key`. |
| POST | `/track/ping` | Store playback `position` (drop-off). |

### 13.7 Conversion (attribution)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/conversion/:token` | public | Server-to-server postback → `conversion_id`. |
| GET | `/conversion/:token/pixel.gif` | public | Pixel-fire; always returns a 1×1 GIF. |
| GET | `/conversion/stats/:adId` | JWT (owner) | Conversion stats for an ad. |

### 13.8 Budget & wallet

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/budget/topup` | admin | Manual top-up + transaction. |
| POST | `/budget/deduct` | admin | Manual deduction (reason required). |
| GET | `/budget/:marketerId/transactions` | JWT | List transactions. |
| GET | `/wallet/balance` | JWT (owner) | Current balances. |
| GET | `/wallet/transactions` | JWT (owner) | Paginated history. |
| POST | `/wallet/topup` | JWT (owner) | Self top-up; reactivates paused ads. |

### 13.9 Blacklist (JWT)

| Method | Path | Purpose |
|---|---|---|
| GET | `/blacklist/` | Paginated / filtered list. |
| GET | `/blacklist/stats` | Counts by type/severity + top-triggered. |
| POST | `/blacklist/` | Add / reactivate an entry. |
| POST | `/blacklist/bulk` | Bulk add (≤500). |
| PUT | `/blacklist/:id` | Update fields (incl. `is_active` restore). |
| DELETE | `/blacklist/:id` | Soft deactivate. |
| DELETE | `/blacklist/:id/permanent` | Hard delete. |

### 13.10 Billing models, rewards catalog, schedule, pacing

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/billing-models/list` | JWT | List active billing models. |
| POST/PUT/DELETE | `/billing-models/*` | admin | Manage billing models. |
| GET | `/reward-catalog/` | public | List active rewards (seeds defaults). |
| GET | `/reward-catalog/admin` | admin | Full paginated list. |
| POST/PUT/PATCH/DELETE | `/reward-catalog/*` | admin | Manage catalog entries. |
| GET | `/schedule/:adId` | JWT (owner) | Get schedule info. |
| PUT | `/schedule/:adId` | JWT (owner) | Set schedule + auto status. |
| GET | `/pacing/campaign/:adId` | JWT (owner) | Pacing for one campaign. |
| GET | `/pacing/alerts` | JWT | Wallet + campaign alerts. |

### 13.11 Analytics, stats & reports (JWT; `/admin/*` admin-only)

| Method | Path | Purpose |
|---|---|---|
| GET | `/analytics/ads`, `/analytics/marketers` | Per-ad / per-marketer rollups. |
| GET | `/analytics/audits`, `/analytics/watch-links` | Query event logs. |
| GET | `/analytics/ad/:adId/detail`, `/analytics/ad/:adId/users` | Single-ad detail + engaged users. |
| GET | `/analytics/user/:msisdn/detail` | Per-subscriber history. |
| GET | `/analytics/rewards` | Reward analytics (filterable). |
| GET | `/analytics/admin/{dashboard,analysis,fraud,budget}` | Admin dashboards. |
| GET | `/stats/campaign/:adId` | Aggregate campaign totals. |
| GET | `/stats/campaign/:adId/timeseries?days=N` | Daily buckets (1–90, zero-filled). |
| GET | `/stats/marketer/:marketerId/overview` | Rollup across a marketer's campaigns. |
| GET | `/reports/campaign-performance` | Paginated per-campaign performance. |
| GET | `/reports/summary` | Rolled-up marketer totals over a window. |

### 13.12 Notifications & system

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/notifications/` | JWT | List (newest-first, cap 100). |
| GET | `/notifications/unread-count` | JWT | Unread count. |
| POST | `/notifications/:id/read`, `/notifications/read-all` | JWT | Mark read. |
| GET/POST | `/system-config/*` | admin | Read/update config; engine tuning. |
| GET | `/system-config/maintenance-status`, `/maintenance-status` | public | Maintenance flag probe. |
| GET | `/health` | public | Uptime + engine stats. |

### 13.13 Partner integration recipe

A partner delivering ads to their own subscribers typically:

1. **Mint a link** — `POST /link/create { msisdn }` → receive `token`,
   `watch_url`, `secure_key`.
2. **Present** the `watch_url` to the subscriber in their channel.
3. The watch flow drives `GET /link/:token` → `track/start` → `track/ping*` →
   `track/complete`, which charges and rewards.
4. **Receive attribution** — report downstream conversions via
   `POST /conversion/:token` (or the pixel).
5. **Reconcile** — pull `/reports/summary` and `/reports/campaign-performance`.

> Credentials, environment URLs, SLAs, and webhook/callback specifics are shared
> with partners during onboarding under NDA.

---

## 14. Deployment & infrastructure

### 14.1 Runtime shape

The backend is a single Node.js process (`server.js` → `src/app.js`). Boot order
is strict and DB-gated:

```mermaid
flowchart LR
    A[dotenv] --> B[mongoose.connect]
    B -->|success| C[app.listen]
    C --> D[adEngine.loadConfigFromDB]
    D --> E[scheduler.startScheduler]
    B -->|failure| X[process.exit 1]
```

The server refuses to start without MongoDB. After the HTTP listener is up it
loads engine overrides from `SystemConfig` and starts the 60-second scheduler.

### 14.2 Scaling considerations

- **Stateless API.** The app holds no session state; instances scale
  horizontally behind a load balancer.
- **In-process caches** (`internalCache`, exposure/inventory/blacklist) are
  **per-instance**. With multiple instances each keeps its own short-TTL cache;
  this is acceptable because TTLs are small (15–60s) and money operations
  invalidate eagerly, but it means cache coherence is eventually-consistent
  across instances.
- **The scheduler is in-process.** Running N app instances runs N schedulers.
  Because each pass uses idempotent `updateMany` on status transitions this is
  safe (duplicate work, not incorrect work), but for large fleets the scheduler
  should be pinned to one instance or extracted to a dedicated worker (the Kafka
  topology separates workers from the API for exactly this reason).

### 14.3 Topologies

The platform ships deployment definitions for four topologies. The optional Kafka
layer is gated behind a Compose profile / flag and is off by default.

**A. Single VM (dev / small prod).** `docker-compose.yml` runs the app; with
`--profile kafka` it also starts a single-broker Kafka (KRaft), a topic
initializer, and kafka-ui. MongoDB is Atlas or a container.

```mermaid
flowchart TB
    subgraph VM["Single VM"]
      APP["adplus-backend (API + scheduler)"]
      KAF["kafka (optional, profile)"]
    end
    MDB[("MongoDB (Atlas/container)")]
    SUB[Subscribers] --> APP --> MDB
    APP -. optional .- KAF
```

**B. Four-VM (production reference).** Three KRaft brokers (RF=3, tolerate one
loss) plus a dedicated app/worker VM behind a load balancer; MongoDB managed.
Only relevant when the optional Kafka pipeline is enabled.

**C. Docker (multi-host).** Same images split across hosts via Compose overrides;
point the app's `KAFKA_BROKERS` at the broker host(s).

**D. Kubernetes.** Strimzi-managed Kafka (KRaft, RF=3), the API and workers as
separate Deployments (`WORKERS_ENABLED` split), and KEDA autoscaling the workers
on consumer lag. Manifests live in `deploy/k8s/`.

> Deployment specifics — broker `server.properties`, `min.insync.replicas`,
> KafkaTopic definitions, KEDA thresholds — are in `docs/KAFKA_DESIGN.md` §5 and
> `deploy/k8s/`. The application itself is identical across all four; only the
> environment (`KAFKA_ENABLED`, `KAFKA_BROKERS`, `WORKERS_ENABLED`) differs.

### 14.4 Frontend deployment

`adlaunch-next` is a standard Next.js app (Vercel or Node host). Its
`/api/proxy/[...path]` route forwards to the backend `BACKEND_URL`; set that to
the backend's public URL per environment.

---

## 15. Observability & operations

| Concern | Mechanism | Notes |
|---|---|---|
| **Logging** | Winston singleton (`logger`) | `debug` level, console transport, `ts - [host] [pid] - LEVEL - message`. Some paths use raw `console.error`. |
| **Health** | `GET /api/v1/health` | Uptime, timestamp, `adEngine.getStats()` (cache/config state). |
| **Engine visibility** | `GET /system-config/engine` | Live engine settings + stats, admin-only. |
| **Maintenance probe** | `GET /maintenance-status` | Public read of the maintenance flag. |
| **Audit** | `AuditLog`, `SystemChangeAudit` | Engagement + administrative change trails. |
| **Rate-limit headers** | `X-RateLimit-*` | Per-response limit visibility. |
| **Frontend errors** | sonner toasts + retry/backoff | 401 → auto logout; 5xx/network → retry. |

**Operational runbook highlights**

- **Enter maintenance:** set `SystemConfig.maintenance_mode = true` (admins keep
  access) or `MAINTENANCE_MODE=true` (blocks everyone).
- **Tune delivery live:** `PUT /system-config/engine` updates premium share,
  frequency window, per-ad cap, and cooldown without a restart.
- **Investigate a subscriber:** `/analytics/user/:msisdn/detail` +
  `/analytics/audits?msisdn=...`.
- **Unblock traffic:** blacklist `PUT /:id { is_active: false }` or restore.
- **Health of delivery:** `/health` engine stats show cache freshness and config.

---

## 16. Configuration reference

### 16.1 Environment variables

The backend reads exactly six environment variables (loaded via `dotenv`):

| Variable | Purpose | Default / fallback |
|---|---|---|
| `PORT` | HTTP listen port | `3000` |
| `MONGO_URI` | MongoDB connection string | `mongodb://localhost:27017/video_ads` |
| `JWT_SECRET` | HMAC secret for all JWTs | none (required) |
| `MAINTENANCE_MODE` | Global kill-switch (`true` → 503 for all) | unset (falsy) |
| `SUPABASE_URL` | Supabase storage base URL | none (warns) |
| `SUPABASE_KEY` | Supabase API key | none (warns) |

The optional Kafka layer adds `KAFKA_ENABLED`, `KAFKA_BROKERS`,
`KAFKA_CLIENT_ID`, `KAFKA_TOPIC_PREFIX`, `KAFKA_CONSUMER_GROUP`,
`WORKERS_ENABLED`, `KAFKA_ACKS`, `KAFKA_MAX_IN_FLIGHT`, `KAFKA_STRICT`, and TLS/SASL
settings — see `docs/KAFKA_DESIGN.md` and `.env.kafka.example`.

The frontend uses a `BACKEND_URL` (proxy target) and stores the JWT/role in the
browser `localStorage`.

### 16.2 Runtime configuration (`SystemConfig`)

| Key | Type | Consumer | Default (engine) |
|---|---|---|---|
| `maintenance_mode` | Boolean | maintenance middleware | false |
| `engine.premium_share` | Float 0–1 | `PREMIUM_TRAFFIC_SHARE` | 0.6 |
| `engine.freq_window_days` | Int | `FREQ_WINDOW_DAYS` | 7 |
| `engine.max_per_ad` | Int | `MAX_PER_AD_PER_WINDOW` | 5 |
| `engine.cooldown_hours` | Float | `COOLDOWN_HOURS` | 24 |

Precedence for engine config: **code defaults → DB overrides (loaded at boot) →
live admin updates**. Updates via the engine endpoint persist to DB *and* apply to
the running process.

### 16.3 Fixed timing/threshold constants

| Constant | Value | Where |
|---|---|---|
| Watch-link TTL | 3 hours | `WatchLink.expires_at` |
| Active-ads cache | 15 s | `adEngine` |
| Exposure-map cache | 60 s | `adEngine` |
| Blacklist cache | 30 s | `blacklistCheck` |
| Per-ad cache (link) | 60 s | `link.controller` |
| Scheduler interval | 60 s | `scheduler` |
| JWT expiry | 24 h | auth |
| bcrypt cost | 10 | auth |

---

## 17. Data model reference

Fourteen MongoDB collections (Mongoose). Fields marked required carry no default;
enums list the exact allowed values. Timestamps are manual (`created_at`/
`updated_at`) unless noted.

### 17.1 `Ad` — campaigns (`ads`)

| Field | Type | Default / notes |
|---|---|---|
| `marketer_id` | ObjectId → `Marketer` | required |
| `campaign_name`, `title`, `description` | String | |
| `cost_per_view` | Number | |
| `cost_per_click` | Number | `0` |
| `budget_allocation`, `remaining_budget` | Number | |
| `reward_description` | String | `'+ 50 GOLD'` |
| `video_file_path`, `banner_url` | String | media locations |
| `cta_text`, `cta_link` | String | |
| `payment_type` | String | `'standard'` |
| `billing_model` | String | `'cpv'` (cpv / cpv_cpc / cpc) |
| `is_house` | Boolean | `false` |
| `start_date`, `end_date` | Date | |
| `priority` | Number | `5` (1–10) |
| `rate_tier` | String enum | `normal` \| `premium` (`normal`) |
| `campaign_type` | String enum | `video_ads` \| `banner_ads` \| `interstitial` |
| `tags` | [String] | |
| `status` | String enum | `pending_approval` \| `scheduled` \| `active` \| `paused` \| `expired` |
| `reward_catalog_id` | ObjectId → `RewardCatalog` | `null` |
| `targeting.{device_types, platforms, countries, hours}` | arrays | |
| `created_at` | Date | `Date.now` |

### 17.2 `Marketer` — advertisers (`marketers`)

| Field | Type | Default / notes |
|---|---|---|
| `name` | String | required |
| `email` | String | required, **unique** |
| `password` | String | bcrypt hash |
| `total_budget`, `remaining_budget` | Number | `0` |
| `contact_info`, `company_name`, `business_reg_number`, `business_address`, `business_category` | String | |
| `contact_person.{name, phone, position}` | String | |
| `kyc_documents[]` | subdoc[] | `{doc_type, file_url, file_name, uploaded_at, status(pending/approved/rejected), feedback}` |
| `kyc_status` | String enum | `unverified` \| `pending` \| `pending_review` \| `verified` \| `rejected` (`unverified`) |
| `status` | String enum | `active` \| `pending` \| `pendingPassChange` \| `deactivated` \| `inactive` \| `rejected` (`pending`) |
| `admin_comments` | String | |
| `created_at` | Date | `Date.now` |

### 17.3 `WatchLink` — view sessions (`watchlinks`, TTL 3h)

| Field | Type | Default / notes |
|---|---|---|
| `token` | String | required, **unique** |
| `msisdn` | String | required |
| `ad_id` → `Ad`, `marketer_id` → `Marketer` | ObjectId | required |
| `status` | String enum | `pending` \| `opened` \| `started` \| `completed` \| `expired` |
| `expires_at` | Date | now + 3h, **TTL index** |
| `opened_at`, `started_at`, `completed_at`, `clicked_at` | Date | |
| `secure_key` | String | rotated per transition |
| `ip`, `user_agent`, `device_info`, `location`, `meta_json` | mixed | client context |
| `fraud_flags` | [Object] | |
| `last_position`, `max_position_reached`, `drop_off_point` | Number | drop-off analytics |
| `clicked`, `reward_granted` | Boolean | `false` |
| `reward_offer_id` | String | |
| `reward_record_id` | ObjectId → `Reward` | |

**Instance methods:** `addAudit(type, fraud, details)` writes an `AuditLog`;
`addFraud(reason, data)` appends a fraud flag; `detectChange({ip,userAgent,location})`
returns whether the client context changed.

### 17.4 `Reward` — grants (`rewards`, timestamped)

| Field | Type | Default / notes |
|---|---|---|
| `msisdn`, `token` | String | required |
| `ad_id` | ObjectId → `Ad` | required |
| `offer_id` | String | required |
| `status` | String enum | `pending` \| `granted` \| `failed` (`granted`) |
| `granted_at` | Date | `Date.now` |

### 17.5 `MarketerTransaction` — budget ledger (`marketertransactions`)

| Field | Type | Notes |
|---|---|---|
| `marketer_id` | ObjectId → `Marketer` | required |
| `type` | String enum | `topup` \| `deduction` (required) |
| `amount`, `previous_budget`, `new_budget` | Number | required |
| `payment_method`, `reason`, `description` | String | |
| `created_at` | Date | `Date.now` |

### 17.6 `AuditLog` — engagement events (`auditlogs`)

| Field | Type | Notes |
|---|---|---|
| `type` | String | event vocabulary (§12.1) |
| `msisdn`, `token` | String | |
| `ad_id`, `marketer_id` | ObjectId | raw (no populate ref) |
| `timestamp` | Date | `Date.now` |
| `ip`, `user_agent`, `device_info`, `location`, `request_payload` | mixed | |
| `fraud_detected` | Boolean | `false` |

### 17.7 `Conversion` — attribution (`conversions`)

| Field | Type | Notes |
|---|---|---|
| `token` | String | required, indexed |
| `ad_id` → `Ad`, `marketer_id` → `Marketer` | ObjectId | required |
| `msisdn` | String | `null` |
| `type` | String | `'conversion'` |
| `value` | Number | `0` |
| `meta` | Object | `{}` |
| `source` | String enum | `postback` \| `pixel` (`postback`) |
| `ip`, `user_agent` | String | |
| `created_at` | Date | `Date.now` |

Indexes: `{token}`, `{ad_id, created_at:-1}`, `{marketer_id, created_at:-1}`.

### 17.8 `Blacklist` — abuse controls (`blacklists`)

| Field | Type | Notes |
|---|---|---|
| `type` | String enum | `msisdn` \| `ip` \| `device` \| `user_agent` (required) |
| `value` | String | required |
| `reason` | String | `'manual'` |
| `severity` | String enum | `warn` \| `block` \| `permanent` (`block`) |
| `blocked_by` | String | `'system'` |
| `is_active` | Boolean | `true` |
| `expires_at` | Date | `null` = permanent, **TTL index** |
| `hit_count`, `last_hit_at` | Number/Date | telemetry |

Indexes: unique `{type, value}`; `{is_active, type}`; TTL `{expires_at}`.

### 17.9 `RewardCatalog` — reward types (`rewardcatalogs`)

| Field | Type | Notes |
|---|---|---|
| `name` | String | required |
| `type` | String enum | `gold` \| `data` \| `airtime` \| `voucher` (required) |
| `value` | Number | required |
| `unit`, `display_label`, `icon`, `description` | String | |
| `active` | Boolean | `true` |

Index: `{active, type}`.

### 17.10 `BillingModel` — rate templates (`billingmodels`)

| Field | Type | Notes |
|---|---|---|
| `name` | String | required |
| `slug` | String | required, **unique** |
| `cpv_rate`, `cpc_rate` | Number | `0` |
| `features.{has_video, has_banner, has_cta, require_focus}` | Boolean | |
| `active` | Boolean | `true` |

### 17.11 `Notification` (`notifications`)

| Field | Type | Notes |
|---|---|---|
| `recipient_type` | String enum | `marketer` \| `admin` (required) |
| `recipient_id` | ObjectId | polymorphic (no ref) |
| `type`, `title`, `message` | String | required |
| `read` | Boolean | `false` |
| `link` | String | `null` |

### 17.12 `SystemConfig` (`systemconfigs`)

| Field | Type | Notes |
|---|---|---|
| `key` | String | required, **unique** |
| `value` | Mixed | required |
| `description` | String | |

### 17.13 `SystemChangeAudit` (`systemchangeaudits`)

| Field | Type | Notes |
|---|---|---|
| `entity_type` | String | e.g. `ad`, `marketer` (required) |
| `entity_id` | ObjectId | polymorphic (no ref) |
| `action` | String | e.g. `create`, `update`, `approve` |
| `changed_fields` | Object | `{ field: { old, new } }` |
| `performed_by` | String | admin id/email |

### 17.14 `User` — admin accounts (`users`)

| Field | Type | Notes |
|---|---|---|
| `name` | String | required |
| `email` | String | required, **unique** |
| `password` | String | required (bcrypt) |
| `role` | String enum | `admin` (`admin`) |
| `status` | String enum | `active` \| `inactive` (`active`) |

### 17.15 Entity-relationship diagram

```mermaid
erDiagram
    MARKETER ||--o{ AD : owns
    MARKETER ||--o{ MARKETERTRANSACTION : has
    MARKETER ||--o{ WATCHLINK : "targeted by"
    MARKETER ||--o{ CONVERSION : attributed
    AD ||--o{ WATCHLINK : "served in"
    AD ||--o{ REWARD : yields
    AD ||--o{ CONVERSION : drives
    AD }o--o| REWARDCATALOG : "reward type"
    WATCHLINK ||--o| REWARD : "grants (1:1)"
    USER ||--o{ NOTIFICATION : "admin recipient"
    MARKETER ||--o{ NOTIFICATION : "marketer recipient"
```

**Notes.** `AuditLog`, `Notification`, and `SystemChangeAudit` store ObjectIds
without a Mongoose `ref` (polymorphic by a discriminator field), so `.populate()`
requires specifying the model at query time. `Ad.billing_model` and
`BillingModel.slug` relate by string slug, not a hard reference. Cardinalities:
one `Marketer` → many `Ad`/`WatchLink`/`Conversion`/`MarketerTransaction`; one
`Ad` → many `WatchLink`/`Conversion`/`Reward`; one `WatchLink` → at most one
`Reward`.

---

## 18. Non-functional characteristics

| Attribute | How it is addressed |
|---|---|
| **Scalability** | Stateless API scales horizontally; short-TTL per-instance caches; optional Kafka pipeline offloads charge/reward/audit to autoscaling workers. |
| **Reliability** | DB-gated boot; idempotent money operations; auto-pause invariants; DLQ + retries in the optional pipeline. |
| **Performance** | 15–60s caches on hot read paths (inventory, exposure, per-ad, blacklist); indexed lookups; aggregation-based analytics on permanent collections. |
| **Availability** | Health endpoint; maintenance mode with admin bypass; multi-broker Kafka (RF=3) in the HA topologies; managed MongoDB replica set. |
| **Integrity** | Verify-before-bill; fraud flags on audit; dual-ledger budget + transaction source-of-truth; immutable audit trails. |
| **Security** | JWT + bcrypt; role gates; rate limiting; token-secured subscriber flow with rotating keys. (Hardening backlog in §10.4.) |
| **Maintainability** | Layered separation; domain logic in engines; runtime config without redeploy. |
| **Observability** | Winston logs; health + engine stats; two audit streams; rate-limit headers. |

---

## 19. Glossary

| Term | Meaning |
|---|---|
| **msisdn** | A subscriber's mobile number (the platform expects Ethiopian `251` + 9 digits). |
| **Watch link** | A single-use, 3-hour token representing one ad-view session. |
| **secure_key** | A per-session key rotated at each tracking transition to prevent replay. |
| **Billing model** | How a campaign is charged: `cpv` (per view), `cpc` (per click), or `cpv_cpc` (both). |
| **Rate tier** | `normal` or `premium`; premium ads receive a configurable share of traffic. |
| **House ad** | A fallback ad served when no funded campaign is eligible; never charged. |
| **Frequency cap** | The max times one ad is shown to one subscriber per window. |
| **Cooldown** | Minimum spacing before re-serving the same ad to a subscriber. |
| **Exposure map** | Per-subscriber recent-exposure counts (from `link_created` audit events). |
| **Conversion** | An advertiser-side downstream action attributed to an ad. |
| **Pacing** | Whether a campaign is spending on plan (`under`/`on`/`over`). |
| **KYC** | Know-Your-Customer verification of a marketer's business identity. |
| **House-keeping scheduler** | The 60s job that activates/expires campaigns on schedule. |

---

## 20. Appendices

### 20.1 Status enumerations

| Entity | Field | Values |
|---|---|---|
| Ad | `status` | `pending_approval`, `scheduled`, `active`, `paused`, `expired` |
| Ad | `rate_tier` | `normal`, `premium` |
| Ad | `campaign_type` | `video_ads`, `banner_ads`, `interstitial` |
| Marketer | `status` | `active`, `pending`, `pendingPassChange`, `deactivated`, `inactive`, `rejected` |
| Marketer | `kyc_status` | `unverified`, `pending`, `pending_review`, `verified`, `rejected` |
| WatchLink | `status` | `pending`, `opened`, `started`, `completed`, `expired` |
| Reward | `status` | `pending`, `granted`, `failed` |
| Blacklist | `type` | `msisdn`, `ip`, `device`, `user_agent` |
| Blacklist | `severity` | `warn`, `block`, `permanent` |
| RewardCatalog | `type` | `gold`, `data`, `airtime`, `voucher` |
| Conversion | `source` | `postback`, `pixel` |
| MarketerTransaction | `type` | `topup`, `deduction` |

### 20.2 Billing model resolution

| Stored `billing_model` | Normalized | View charge | Click charge |
|---|---|---|---|
| `cpv`, `view_only`, `standard` | `cpv` | `cost_per_view` on complete | — |
| `cpv_cpc`, `view_and_click` | `cpv_cpc` | `cost_per_view` on complete | `cost_per_click` on click |
| `cpc`, `click_only` | `cpc` | — | `cost_per_click` (or 50% CPV fallback) on click |

### 20.3 Event-type catalog

`link_created`, `sms_sent`, `opened`, `started`, `completed`, `click` /
`clicked`, `blacklist_blocked`, `fraud_attempt_completion_without_start`.

### 20.4 Documented inconsistencies & hardening backlog

Consolidated from the module chapters, for maintainers:

1. JWT id claim is `id` (admin) vs `user_id` (marketer); `verifyToken` returns
   403 (missing) vs 401 (invalid).
2. `DEVICE_CHANGE` fraud check reads `payload.deviceInfo?.model` but `meta.js`
   emits `payload.device` — the check is ineffective.
3. The `click` handler bills/rewards but writes no `click` audit row directly;
   CTR may undercount.
4. Owner-scoping is enforced on some marketer routes (`wallet`, `schedule`,
   `pacing`, `conversion-stats`) but not others (`marketer`, `budget/transactions`,
   `analytics`, `stats`, `reports`).
5. TLS verification is disabled (`rejectUnauthorized:false` / `NODE_TLS_
   REJECT_UNAUTHORIZED=0`) on the Supabase upload path and the frontend proxy.
6. CORS is permissive (all origins); the frontend JWT is in `localStorage`.
7. `ad.controller.update` exists but is not wired to a route.

---


## 21. Integration cookbook (worked examples)

This chapter walks a partner integration end to end with concrete payloads. All
examples assume the base URL `https://api.adrewards.example/api/v1`. Values are
illustrative. Subscriber/partner endpoints are token-secured (no JWT); operator
endpoints require `Authorization: Bearer <JWT>`.

### 21.1 Operator authentication

**Request**

```http
POST /api/v1/auth/marketer/login
Content-Type: application/json

{ "email": "ops@brand.example", "password": "••••••••" }
```

**Response**

```json
{
  "status": true,
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "marketer": {
    "id": "665f0c2b9a1e4b0012ab34cd",
    "name": "Brand Co",
    "email": "ops@brand.example",
    "status": "active"
  }
}
```

Use the returned `token` as `Authorization: Bearer <token>` on all subsequent
operator calls. Tokens expire after 24 hours; on a `401` re-authenticate.

### 21.2 Create a campaign

Campaign creation is multipart (video + optional banner) so the creative uploads
in the same request.

```http
POST /api/v1/ad/create
Authorization: Bearer <token>
Content-Type: multipart/form-data; boundary=----X

------X
Content-Disposition: form-data; name="marketer_id"

665f0c2b9a1e4b0012ab34cd
------X
Content-Disposition: form-data; name="campaign_name"

Spring Launch
------X
Content-Disposition: form-data; name="title"

Meet the new X1
------X
Content-Disposition: form-data; name="billing_model"

cpv_cpc
------X
Content-Disposition: form-data; name="cost_per_view"

0.20
------X
Content-Disposition: form-data; name="cost_per_click"

0.60
------X
Content-Disposition: form-data; name="budget_allocation"

5000
------X
Content-Disposition: form-data; name="cta_text"

Shop now
------X
Content-Disposition: form-data; name="cta_link"

https://brand.example/x1
------X
Content-Disposition: form-data; name="targeting"

{"device_types":["android"],"countries":["ET"],"hours":[8,9,10,18,19,20]}
------X
Content-Disposition: form-data; name="video"; filename="x1.mp4"
Content-Type: video/mp4

<binary>
------X--
```

**Response** (abridged)

```json
{
  "status": true,
  "ad": {
    "_id": "6690aa11bc2d3e0012ff56ab",
    "campaign_name": "Spring Launch",
    "billing_model": "cpv_cpc",
    "status": "pending_approval",
    "remaining_budget": 5000
  }
}
```

The campaign is created as `pending_approval`. An admin approves it
(`POST /ad/approve { ad_id }`) to make it `active`, or a future `start_date` +
`PUT /schedule/:adId` queues it as `scheduled`.

### 21.3 Schedule a campaign

```http
PUT /api/v1/schedule/6690aa11bc2d3e0012ff56ab
Authorization: Bearer <token>
Content-Type: application/json

{ "start_date": "2026-09-01T00:00:00Z", "end_date": "2026-09-30T23:59:59Z" }
```

```json
{
  "status": true,
  "ad": {
    "_id": "6690aa11bc2d3e0012ff56ab",
    "status": "scheduled",
    "start_date": "2026-09-01T00:00:00.000Z",
    "end_date": "2026-09-30T23:59:59.000Z"
  }
}
```

Omitting `status` lets the backend derive it: a future `start_date` queues the ad
(`scheduled`); a past/now `start_date` activates it.

### 21.4 The subscriber engagement flow

**Step 1 — mint a delivery link** (partner backend → AdRewards)

```http
POST /api/v1/link/create
Content-Type: application/json

{ "msisdn": "251912345678" }
```

```json
{
  "status": true,
  "token": "9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "watch_url": "https://watch.adrewards.example/?v=9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "secure_key": "",
  "createdStatus": "new"
}
```

A `503` here means no funded inventory (and no house ad) was available. A repeat
call for the same `msisdn` the same day returns the existing token with
`"createdStatus": "existing"`.

**Step 2 — resolve the video** (watch flow)

```http
GET /api/v1/link/9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2
meta_base64: <base64 of the client-context JSON>
```

The `meta` object (base64-encoded) must contain:

```json
{
  "msisdn": "251912345678",
  "ip": "10.1.2.3",
  "userAgent": "Mozilla/5.0 (Linux; Android 14)...",
  "device": { "type": "mobile", "model": "SM-A546", "brand": "Samsung", "platform": "android" },
  "location": { "lat": 9.03, "lon": 38.74 }
}
```

```json
{
  "status": true,
  "ad_id": "6690aa11bc2d3e0012ff56ab",
  "video_url": "https://storage.adrewards.example/videos/6690aa11.../index.m3u8",
  "token": "9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "secure_key": "$2a$10$e0f5a8b7c2..."
}
```

**Step 3 — start**

```http
POST /api/v1/track/start
Content-Type: application/json

{ "token": "9f2b...", "meta": "<base64 meta>", "secure_key": "$2a$10$e0f5..." }
```

```json
{
  "status": true,
  "watch_status": "started",
  "fraud_flags": [],
  "secure_key": "$2a$10$newRotatedKey..."
}
```

Each transition **rotates** `secure_key`; always send the most recently returned
value on the next call.

**Step 4 — ping (progress)**

```http
POST /api/v1/track/ping
Content-Type: application/json

{ "token": "9f2b...", "position": 12.5, "secure_key": "$2a$10$..." }
```

**Step 5 — complete (charge + reward)**

```http
POST /api/v1/track/complete
Content-Type: application/json

{ "token": "9f2b...", "meta": "<base64 meta>", "secure_key": "$2a$10$..." }
```

```json
{
  "status": true,
  "watch_status": "completed",
  "billing_model": "cpv_cpc",
  "fraud_flags": [],
  "reward": "granted",
  "reward_offer_id": "OFFER-1725148800000-483920",
  "reward_record_id": "6690bb22cd3e4f0012aa77bc",
  "secure_key": "$2a$10$finalKey..."
}
```

At this point the marketer's budget has been charged `cost_per_view` and the
subscriber's reward is recorded. A `403` with a `fraud_attempt_...` reason means
`complete` was called without a preceding `start`.

**Step 6 — click (optional, CTA)**

```http
POST /api/v1/ad/click/9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2
```

```json
{ "status": true, "billing_model": "cpv_cpc", "reward": "not_granted", "reward_offer_id": null }
```

For `cpv_cpc` the click adds a `cost_per_click` charge; for pure `cpc` the click
is the qualifying action and triggers the reward.

### 21.5 Report a conversion

```http
POST /api/v1/conversion/9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2
Content-Type: application/json

{ "type": "purchase", "value": 1299, "meta": { "order_id": "A-88213" } }
```

```json
{ "status": true, "conversion_id": "6690cc33de4f5a0012bb88cd", "message": "Conversion recorded" }
```

Conversions can be reported after the watch session's 3-hour TTL — the backend
resolves campaign/marketer context from the permanent audit trail. The pixel
variant (`GET /conversion/:token/pixel.gif`) is for browser `<img>` beacons and
always returns a 1×1 GIF.

### 21.6 Reconcile

```http
GET /api/v1/reports/summary?marketerId=665f0c2b9a1e4b0012ab34cd&from=2026-09-01&to=2026-09-30
Authorization: Bearer <token>
```

```json
{
  "status": true,
  "summary": {
    "totalImpressions": 184320,
    "totalCompletions": 121004,
    "completionRate": 65.6,
    "totalRewards": 121004,
    "totalSpend": 24200.80,
    "activeCampaigns": 3,
    "remainingBudget": 15799.20
  }
}
```

Pair with `GET /reports/campaign-performance?marketerId=...` for per-campaign rows
and `GET /conversion/stats/:adId` for attribution.

---

## 22. HTTP status & error reference

### 22.1 Status codes

| Code | Meaning in AdRewards | Typical cause |
|---|---|---|
| 200 | Success | Standard success envelope. |
| 302 | Redirect | Media serving (`/ad/video/...`). |
| 400 | Bad request | Missing/invalid fields; invalid `meta`; bad dates. |
| 401 | Unauthorized | Invalid/expired JWT. Re-authenticate. |
| 403 | Forbidden | Missing token; wrong role; `secure_key` mismatch; blacklist block; order violation. |
| 404 | Not found | Unknown marketer/ad/token; unresolvable conversion context. |
| 410 | Gone | Watch session expired (past 3h TTL) or already completed. |
| 429 | Too many requests | Rate limit exceeded; see `retry_after_ms`. |
| 500 | Internal error | Uncaught server error (centralized handler). |
| 503 | Service unavailable | Maintenance mode; or no ad inventory on link creation. |

### 22.2 Error envelope

```json
{ "status": false, "error": "Human-readable message" }
```

Some validation failures additionally return a structured `report` (e.g. `meta`
validation). Rate-limit responses include `retry_after_ms` and `X-RateLimit-*`
headers.

### 22.3 Notable domain errors

| Scenario | Code | `error` (indicative) |
|---|---|---|
| No token on a protected route | 403 | `No token provided` |
| Invalid/expired token | 401 | `Unauthorized` |
| Wrong role | 403 | `Require Admin Role` / `Require Marketer Role` |
| Stale/replayed session key | 403 | `Invalid secure key` |
| Complete before start | 403 | `Completion without start` (fraud) |
| Session expired | 410 | `Watch link expired` |
| Blacklisted traffic | 403 | `Blocked` |
| No inventory | 503 | `No ads available` |
| Maintenance | 503 | `Maintenance Mode` |

---

## 23. Testing & verification

### 23.1 Local bring-up

```bash
# Backend
cd adplus-backend
cp .env.example .env            # set MONGO_URI, JWT_SECRET, SUPABASE_*
npm install && npm start        # boots after MongoDB connects

# Optional: with the Kafka pipeline
docker compose --profile kafka up -d   # then set KAFKA_ENABLED=true
```

Health check: `GET /api/v1/health` returns uptime + engine stats.

### 23.2 Exercising the flow without a device

The Admin Console **Link Simulator** (`/admin/simulator`) mints a link for a test
`msisdn` and walks the watch flow, which is the fastest way to validate delivery,
charging, and rewards end to end. The equivalent by API:

```bash
BASE=https://api.adrewards.example/api/v1
# 1. mint
TOKEN=$(curl -s -XPOST $BASE/link/create -H 'content-type: application/json' \
  -d '{"msisdn":"251912345678"}' | jq -r .token)
# 2. resolve (meta is base64 of the client-context JSON)
META=$(printf '%s' '{"msisdn":"251912345678","ip":"10.0.0.1","userAgent":"test","device":{"type":"mobile","model":"m","brand":"b","platform":"android"},"location":{"lat":9,"lon":38}}' | base64)
KEY=$(curl -s "$BASE/link/$TOKEN" -H "meta_base64: $META" | jq -r .secure_key)
# 3. start → complete (re-capture the rotated key each step)
KEY=$(curl -s -XPOST $BASE/track/start -H 'content-type: application/json' \
  -d "{\"token\":\"$TOKEN\",\"meta\":\"$META\",\"secure_key\":\"$KEY\"}" | jq -r .secure_key)
curl -s -XPOST $BASE/track/complete -H 'content-type: application/json' \
  -d "{\"token\":\"$TOKEN\",\"meta\":\"$META\",\"secure_key\":\"$KEY\"}" | jq
```

A successful `complete` returns `"reward": "granted"` and a decremented marketer
budget (verify via `/wallet/balance?marketer_id=...`).

### 23.3 Verification checklist

| Area | Check |
|---|---|
| Delivery | `link/create` returns a token; `503` only when inventory is empty. |
| Ordering | `complete` before `start` is rejected (403, fraud audit written). |
| Key rotation | A reused `secure_key` from a previous step is rejected. |
| Charging | Marketer + ad `remaining_budget` decrease; a `MarketerTransaction` is written. |
| Auto-pause | Draining an ad's budget flips it to `paused`; a wallet at zero pauses all ads. |
| Reward idempotency | Re-running `complete` for the same token does not create a second `Reward`. |
| Frequency cap | The same ad is not served more than `MAX_PER_AD_PER_WINDOW` times per subscriber per window. |
| Pacing | `/pacing/campaign/:adId` classifies `under`/`on`/`over` against the daily target. |
| Conversion | Postback after the 3h TTL still resolves context and records a `Conversion`. |
| Maintenance | With the flag on, non-admins get 503 and admins pass. |

---

## 24. Appendix — sample documents

Representative documents for the principal collections, to illustrate real shapes
(values illustrative). See §17 for the authoritative field reference.

### 24.1 `Ad`

```json
{
  "_id": "6690aa11bc2d3e0012ff56ab",
  "marketer_id": "665f0c2b9a1e4b0012ab34cd",
  "campaign_name": "Spring Launch",
  "title": "Meet the new X1",
  "billing_model": "cpv_cpc",
  "cost_per_view": 0.2,
  "cost_per_click": 0.6,
  "budget_allocation": 5000,
  "remaining_budget": 4210.4,
  "reward_description": "+ 50 GOLD",
  "video_file_path": "videos/6690aa11.../index.m3u8",
  "banner_url": "banners/6690aa11.png",
  "cta_text": "Shop now",
  "cta_link": "https://brand.example/x1",
  "rate_tier": "premium",
  "priority": 7,
  "campaign_type": "video_ads",
  "targeting": { "device_types": ["android"], "platforms": [], "countries": ["ET"], "hours": [8,9,18,19] },
  "status": "active",
  "reward_catalog_id": "667a1122ab3c4d0012ee9900",
  "is_house": false,
  "start_date": "2026-09-01T00:00:00.000Z",
  "end_date": "2026-09-30T23:59:59.000Z",
  "created_at": "2026-08-20T10:12:00.000Z"
}
```

### 24.2 `Marketer`

```json
{
  "_id": "665f0c2b9a1e4b0012ab34cd",
  "name": "Brand Co",
  "email": "ops@brand.example",
  "total_budget": 40000,
  "remaining_budget": 15799.2,
  "company_name": "Brand Co PLC",
  "business_reg_number": "ET-CO-99213",
  "business_category": "Retail",
  "contact_person": { "name": "A. Bekele", "phone": "251911223344", "position": "Marketing Lead" },
  "kyc_documents": [
    { "doc_type": "trade_license", "file_url": "https://.../kyc/tl.pdf", "status": "approved", "uploaded_at": "2026-08-18T09:00:00.000Z" }
  ],
  "kyc_status": "verified",
  "status": "active",
  "created_at": "2026-08-15T08:00:00.000Z"
}
```

### 24.3 `WatchLink`

```json
{
  "_id": "6690ba00cd2e3f0012aa66bd",
  "token": "9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "msisdn": "251912345678",
  "ad_id": "6690aa11bc2d3e0012ff56ab",
  "marketer_id": "665f0c2b9a1e4b0012ab34cd",
  "status": "completed",
  "expires_at": "2026-09-02T14:00:00.000Z",
  "opened_at": "2026-09-02T11:01:10.000Z",
  "started_at": "2026-09-02T11:01:22.000Z",
  "completed_at": "2026-09-02T11:01:51.000Z",
  "device_info": { "type": "mobile", "model": "SM-A546", "brand": "Samsung", "platform": "android" },
  "location": { "lat": 9.03, "lon": 38.74 },
  "last_position": 30, "max_position_reached": 30, "drop_off_point": null,
  "clicked": true, "clicked_at": "2026-09-02T11:01:58.000Z",
  "reward_granted": true,
  "reward_offer_id": "OFFER-1725148800000-483920",
  "reward_record_id": "6690bb22cd3e4f0012aa77bc",
  "fraud_flags": []
}
```

### 24.4 `Reward`

```json
{
  "_id": "6690bb22cd3e4f0012aa77bc",
  "msisdn": "251912345678",
  "token": "9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "ad_id": "6690aa11bc2d3e0012ff56ab",
  "offer_id": "OFFER-1725148800000-483920",
  "status": "granted",
  "granted_at": "2026-09-02T11:01:51.000Z",
  "createdAt": "2026-09-02T11:01:51.000Z"
}
```

### 24.5 `MarketerTransaction`

```json
{
  "_id": "6690bb22cd3e4f0012aa7801",
  "marketer_id": "665f0c2b9a1e4b0012ab34cd",
  "type": "deduction",
  "amount": 0.2,
  "previous_budget": 15799.4,
  "new_budget": 15799.2,
  "reason": "Ad watched deduction",
  "created_at": "2026-09-02T11:01:51.000Z"
}
```

### 24.6 `AuditLog`

```json
{
  "_id": "6690bb22cd3e4f0012aa7810",
  "type": "completed",
  "msisdn": "251912345678",
  "token": "9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "ad_id": "6690aa11bc2d3e0012ff56ab",
  "marketer_id": "665f0c2b9a1e4b0012ab34cd",
  "timestamp": "2026-09-02T11:01:51.000Z",
  "ip": "10.1.2.3",
  "device_info": { "brand": "Samsung", "model": "SM-A546" },
  "fraud_detected": false
}
```

### 24.7 `Conversion`

```json
{
  "_id": "6690cc33de4f5a0012bb88cd",
  "token": "9f2b1c8e4a7d4f2ab3c6d1e0f5a8b7c2",
  "ad_id": "6690aa11bc2d3e0012ff56ab",
  "marketer_id": "665f0c2b9a1e4b0012ab34cd",
  "msisdn": "251912345678",
  "type": "purchase",
  "value": 1299,
  "meta": { "order_id": "A-88213" },
  "source": "postback",
  "created_at": "2026-09-02T12:40:00.000Z"
}
```

### 24.8 `Blacklist`

```json
{
  "_id": "6690dd44ef5a6b0012cc99de",
  "type": "msisdn",
  "value": "251900000000",
  "reason": "auto_detected",
  "severity": "block",
  "blocked_by": "system",
  "is_active": true,
  "expires_at": null,
  "hit_count": 12,
  "last_hit_at": "2026-09-02T10:55:00.000Z",
  "created_at": "2026-08-30T00:00:00.000Z"
}
```

### 24.9 `RewardCatalog`

```json
{
  "_id": "667a1122ab3c4d0012ee9900",
  "name": "50 Gold",
  "type": "gold",
  "value": 50,
  "unit": "GOLD",
  "display_label": "+ 50 GOLD",
  "icon": "coins",
  "active": true
}
```

### 24.10 `SystemConfig` (engine tuning rows)

```json
[
  { "key": "engine.premium_share",    "value": 0.6, "description": "Premium traffic share" },
  { "key": "engine.freq_window_days", "value": 7,   "description": "Frequency-cap window" },
  { "key": "engine.max_per_ad",       "value": 5,   "description": "Max exposures per ad/window" },
  { "key": "engine.cooldown_hours",   "value": 24,  "description": "Re-serve cooldown" },
  { "key": "maintenance_mode",        "value": false }
]
```

---

*End of document.*
