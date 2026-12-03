# AdPlus — Event Streaming (Kafka) Architecture

> Status: **Design / optional feature**
> Applies to: `adplus-backend`
> Kafka is **feature-flagged**. With `KAFKA_ENABLED=false` (default) the platform
> behaves exactly as it does today — fully synchronous, no broker required. With
> `KAFKA_ENABLED=true` the same events are produced to Kafka and processed by
> asynchronous workers. **No business logic is duplicated** — the flag only
> changes _where_ the handlers run (inline vs. consumer).

---

## 1. Why Kafka, and why here

The money path in AdPlus is the **charging request**. Today, when a subscriber
finishes (or clicks) an ad, one HTTP request does all of this _inline_ before it
can return:

1. Fraud checks on the watch session
2. **Charge** — deduct the marketer's budget (`RewardEngine.deductBudget` / `deductClickBudget`)
3. **Reward** — grant the subscriber reward (`RewardEngine.grantReward`)
4. Write the immutable `AuditLog` record
5. (Later) conversion postbacks / pixel fires

Reference: `src/controllers/track.controller.js`, `src/controllers/conversion.controller.js`, `src/utils/rewardEngine.js`.

This is simple and correct at low volume, but it couples the subscriber's
latency to the billing DB, gives no back-pressure buffer during traffic spikes,
and offers no natural retry/replay for the parts that are allowed to be
eventually-consistent (audit, fraud scoring, conversions, reward fulfilment).

Kafka lets us **acknowledge the incoming trigger fast and durably**, then let
independent workers do charging, rewarding, fraud scoring, auditing and
conversion tracking at their own pace — with retries, dead-lettering and replay.

### Incoming triggers (the "traffic")

| Trigger | Endpoint | Money impact | Eventual-consistency safe? |
|---|---|---|---|
| Link/impression created | `GET /video/:token`, link create | none | yes |
| Watch started | `POST /track/start` | none | yes (audit + fraud) |
| **Watch completed** | `POST /track/complete` | **charge + reward** | charge must be durable; audit/fraud async |
| **Click** | `POST /ad/click/:token` | **charge + reward (cpc)** | same as completion |
| Heartbeat/ping | `POST /ad/ping` | none | yes |
| Conversion postback | `POST /conversion/:token` | none (attribution) | yes |
| Conversion pixel | `GET /conversion/:token/pixel.gif` | none (attribution) | yes |

---

## 2. The optional enable/disable design

The switch is a thin **event-bus adapter** with two implementations behind one
interface. Controllers never call Kafka directly — they call the bus.

```
                       ┌─────────────────────────┐
   controller ───────► │   EventBus (interface)  │
                       └───────────┬─────────────┘
                                   │  KAFKA_ENABLED ?
                 ┌─────────────────┴──────────────────┐
                 ▼                                     ▼
        InlineBus (default)                     KafkaBus
   runs the handler in-process,          produces to a topic;
   synchronous — today's behavior        a worker consumes & runs
                                          the same handler
```

Both implementations invoke **the same handler functions** (`RewardEngine.deductBudget`,
`RewardEngine.grantReward`, `AuditLog.create`, fraud scorer, conversion writer).
That guarantees identical business behavior whether Kafka is on or off.

### Configuration flags

| Env var | Default | Meaning |
|---|---|---|
| `KAFKA_ENABLED` | `false` | Master switch. `false` → inline (no broker needed). |
| `KAFKA_BROKERS` | `localhost:9092` | Comma-separated bootstrap servers. |
| `KAFKA_CLIENT_ID` | `adplus-backend` | Producer/consumer client id. |
| `KAFKA_TOPIC_PREFIX` | `adplus` | Namespacing for topics (per-env: `adplus.prod`, `adplus.staging`). |
| `KAFKA_CONSUMER_GROUP` | `adplus-workers` | Base consumer group id. |
| `KAFKA_SSL` | `false` | Enable TLS to brokers. |
| `KAFKA_SASL_MECHANISM` | _(empty)_ | e.g. `scram-sha-512` for managed Kafka. |
| `KAFKA_SASL_USERNAME` / `KAFKA_SASL_PASSWORD` | _(empty)_ | SASL creds. |
| `KAFKA_ACKS` | `all` | Producer durability (`all` = wait for ISR). |
| `KAFKA_MAX_IN_FLIGHT` | `1` | Keep ordering per partition with idempotent producer. |
| `WORKERS_ENABLED` | `true` | Whether this process also runs consumers (see topologies). |

> **Fallback safety:** if `KAFKA_ENABLED=true` but the producer cannot reach a
> broker at startup, the bus logs a critical error and **falls back to inline
> mode for charge/reward** (never drop money events), while non-critical events
> (audit, fraud, conversion) are buffered/retried. This is configurable via
> `KAFKA_STRICT=true` (fail fast instead of falling back).

### Adapter sketch (illustrative, `src/events/`)

```js
// src/events/index.js
const inline = require('./inlineBus');
const kafka  = require('./kafkaBus');
module.exports = process.env.KAFKA_ENABLED === 'true' ? kafka : inline;

// controller usage — identical in both modes
const bus = require('../events');
await bus.publish('watch.completed', { token, marketer_id, ad_id, msisdn, billing });
```

---

## 3. Data flow — a charging request end to end

### 3a. Today (Kafka OFF) — synchronous

```mermaid
sequenceDiagram
    participant Sub as Subscriber (device)
    participant API as Express API
    participant Mongo as MongoDB
    Sub->>API: POST /track/complete (token, meta)
    API->>API: fraud checks
    API->>Mongo: deductBudget (charge marketer)
    API->>Mongo: grantReward (create Reward)
    API->>Mongo: AuditLog.create
    API-->>Sub: 200 { reward: granted }
    Note over Sub,API: subscriber waits for all DB writes
```

### 3b. Kafka ON — asynchronous, decoupled

```mermaid
sequenceDiagram
    participant Sub as Subscriber (device)
    participant API as Express API (producer)
    participant K as Kafka
    participant CW as charging-worker
    participant RW as reward-worker
    participant FW as fraud-worker
    participant AW as audit-worker
    participant Mongo as MongoDB

    Sub->>API: POST /track/complete (token, meta)
    API->>K: produce watch.completed (key = marketer_id)
    API-->>Sub: 202 accepted { status: processing }
    Note over Sub,API: fast ack, subscriber not blocked on billing

    K-->>CW: watch.completed
    CW->>Mongo: deductBudget (charge)  [idempotent by token]
    CW->>K: produce reward.requested

    K-->>RW: reward.requested
    RW->>Mongo: grantReward (idempotent by token)

    K-->>FW: watch.completed
    FW->>Mongo: fraud score / flag

    K-->>AW: watch.completed
    AW->>Mongo: AuditLog.create
```

### 3c. Topology of producers, topics and workers

```mermaid
flowchart LR
    subgraph Ingest["API tier (producers)"]
      T1[/track start/]
      T2[/track complete/]
      T3[/ad click/]
      T4[/conversion postback/pixel/]
    end

    subgraph Topics["Kafka topics (prefix = adplus)"]
      WS[[watch.started]]
      WC[[watch.completed]]
      CL[[click]]
      CV[[conversion]]
      CH[[charge.requested]]
      RW[[reward.requested]]
      AU[[audit.log]]
      DLQ[[dlq]]
    end

    subgraph Workers["Consumer groups (workers)"]
      CWK[charging-worker]
      RWK[reward-worker]
      FWK[fraud-worker]
      AWK[audit-worker]
      CVK[conversion-worker]
    end

    DB[(MongoDB)]

    T1 --> WS
    T2 --> WC
    T3 --> CL
    T4 --> CV

    WC --> CWK
    CL --> CWK
    CWK --> CH
    CH --> CWK
    CWK --> RW
    RW --> RWK
    WS --> FWK
    WC --> FWK
    WC --> AWK
    CL --> AWK
    CV --> CVK

    CWK --> DB
    RWK --> DB
    FWK --> DB
    AWK --> DB
    CVK --> DB

    CWK -. on repeated failure .-> DLQ
    RWK -. on repeated failure .-> DLQ
```

---

## 4. Topic & partition design

| Topic (`<prefix>.`) | Purpose | Key (partition by) | Partitions | Retention | Cleanup |
|---|---|---|---|---|---|
| `watch.started` | start events → fraud, audit | `marketer_id` | 12 | 7d | delete |
| `watch.completed` | completion → charge, reward, fraud, audit | `marketer_id` | 12 | 7d | delete |
| `click` | click → charge, reward, audit | `marketer_id` | 6 | 7d | delete |
| `charge.requested` | billing commands | `marketer_id` | 12 | 14d | delete |
| `reward.requested` | reward fulfilment | `msisdn` | 12 | 14d | delete |
| `conversion` | postback / pixel attribution | `ad_id` | 6 | 30d | delete |
| `audit.log` | immutable audit sink | `token` | 12 | 30d | delete |
| `dlq` | dead letters (all workers) | original key | 3 | 30d | delete |

**Why key by `marketer_id` for charging:** all charges for one marketer land on
the same partition and are processed **in order by a single consumer**, which
prevents concurrent budget-deduction races on the same wallet without needing a
distributed lock. Rewards are keyed by `msisdn` for the same reason.

### Delivery & correctness

- **Idempotent producer** (`enable.idempotence=true`, `acks=all`, `max.in.flight=1`)
  → no duplicate/reordered produces.
- **At-least-once consumers** + **idempotent handlers**. The domain is already
  idempotent where it matters: `grantReward` no-ops if a `Reward` exists for the
  token; charging keys off `token` + a `charged` flag on the watch session so a
  redelivered `watch.completed` never double-charges.
- **Manual commit after DB write** so a crash mid-processing replays the message.
- **Retries with backoff**, then route to `dlq` with the failure reason; a small
  admin/reaper can replay DLQ after a fix.
- **Ordering** guaranteed per partition (per marketer / per msisdn), which is the
  only ordering that matters here.

---

## 5. Deployment topologies

Kafka since 3.3+ runs in **KRaft mode (no ZooKeeper)**. All topologies below use
KRaft.

### 5a. Single VM (dev / small prod) — Docker Compose

Everything on one host. Kafka is a single broker, gated behind a Compose
**profile** so you can bring the whole thing up with or without Kafka.

```mermaid
flowchart TB
    subgraph VM["Single VM"]
      subgraph dc["docker-compose"]
        APP["adplus-backend<br/>(API + workers)"]
        KAF["kafka (KRaft, 1 broker)"]
        UI["kafka-ui"]
      end
      MDB[("MongoDB<br/>(Atlas or container)")]
    end
    Sub[Subscribers] --> APP
    APP <--> KAF
    APP --> MDB
    UI --- KAF
```

```bash
# Kafka OFF (default) — no broker started
docker compose up -d

# Kafka ON — starts broker + kafka-ui, app runs in producer+worker mode
docker compose --profile kafka up -d
```

- Pros: trivial to run, one box. Cons: no broker HA (fine for dev/small).
- `KAFKA_ENABLED=true`, `WORKERS_ENABLED=true` on the single app container.

### 5b. Four-VM setup (production reference)

A pragmatic HA layout: a 3-node Kafka/KRaft cluster (tolerates 1 broker loss)
plus a dedicated app/worker VM. MongoDB is managed (Atlas) or its own cluster.

| VM | Role | Runs |
|---|---|---|
| **vm-1** | Kafka broker + controller (KRaft) | `kafka-1` |
| **vm-2** | Kafka broker + controller (KRaft) | `kafka-2` |
| **vm-3** | Kafka broker + controller (KRaft) | `kafka-3` |
| **vm-4** | Application | API (producer) + all workers, behind a load balancer / Nginx |

```mermaid
flowchart TB
    LB[Load Balancer / Nginx]
    subgraph APPVM["vm-4 — Application"]
      API["adplus API x N<br/>(producers)"]
      WRK["workers:<br/>charging / reward / fraud / audit / conversion"]
    end
    subgraph KCLUSTER["Kafka KRaft cluster (RF=3)"]
      B1["vm-1 kafka-1"]
      B2["vm-2 kafka-2"]
      B3["vm-3 kafka-3"]
    end
    MDB[("MongoDB<br/>replica set / Atlas")]

    Sub[Subscribers] --> LB --> API
    API -- produce --> KCLUSTER
    KCLUSTER -- consume --> WRK
    API --> MDB
    WRK --> MDB
    B1 --- B2 --- B3
```

Broker essentials for a 3-node cluster:

```properties
process.roles=broker,controller
controller.quorum.voters=1@vm-1:9093,2@vm-2:9093,3@vm-3:9093
default.replication.factor=3
min.insync.replicas=2          # with acks=all → survives 1 broker down
offsets.topic.replication.factor=3
transaction.state.log.replication.factor=3
```

- Topic `replication.factor=3`, `min.insync.replicas=2`, producer `acks=all`
  → a completed-watch charge is durably committed even if one broker dies.
- Scale the app/workers horizontally on vm-4 (or add vm-5…) — consumer-group
  rebalancing spreads partitions across worker instances automatically.
- Separate the API (producer) processes from the worker processes by setting
  `WORKERS_ENABLED=false` on the API instances and running workers as their own
  process (`node src/workers/index.js`) so a slow worker never affects ingest.

### 5c. Docker (multi-host with Compose profiles)

Same images as 5a, but split across hosts with an override file per host, or run
the 3 brokers via the `kafka` profile on the DB/infra host and the app on the app
host. Use `docker-compose.kafka.yml` (this repo) as the broker definition and
scale with `deploy.replicas` under Swarm, or just point the app's
`KAFKA_BROKERS` at the broker host(s).

### 5d. Kubernetes (recommended for real scale)

Use the **Strimzi** operator for Kafka; run the app + workers as separate
Deployments with an **HPA** on the workers keyed to consumer lag.

```mermaid
flowchart TB
    subgraph NS["namespace: adplus"]
      subgraph KafkaCR["Strimzi Kafka CR (KRaft, RF=3)"]
        KB1[(kafka-0)]
        KB2[(kafka-1)]
        KB3[(kafka-2)]
      end
      APID["Deployment: adplus-api<br/>(producers) + HPA(CPU/RPS)"]
      WRKD["Deployment: adplus-workers<br/>+ HPA(consumer lag)"]
      SVC["Service / Ingress"]
    end
    MDB[("MongoDB (Atlas / operator)")]
    Sub[Subscribers] --> SVC --> APID
    APID -- produce --> KafkaCR
    KafkaCR -- consume --> WRKD
    APID --> MDB
    WRKD --> MDB
```

- **Brokers:** Strimzi `Kafka` CR, 3 replicas, persistent volumes, RF=3, MIN.ISR=2.
- **API:** Deployment, `KAFKA_ENABLED=true`, `WORKERS_ENABLED=false`, HPA on CPU/RPS.
- **Workers:** Deployment, `WORKERS_ENABLED=true`, HPA on **Kafka consumer lag**
  (KEDA `kafka` scaler is ideal — scales workers to zero-to-N by partition lag).
- **Config/secrets:** env from `ConfigMap` (`KAFKA_BROKERS`, prefixes) + `Secret`
  (SASL creds). Topics declared via Strimzi `KafkaTopic` CRs (see `deploy/k8s/`).
- Rolling upgrades and self-healing come for free from the operator.

See `deploy/k8s/` for starter manifests (Strimzi Kafka + KafkaTopics + app +
KEDA ScaledObject).

---

## 6. Capacity / sizing rules of thumb

| Concern | Guidance |
|---|---|
| Partitions | Start at 12 for hot topics (`watch.completed`, `charge.requested`). Max parallelism per group = partition count. |
| Broker heap | 4–6 GB per broker; leave the rest of RAM for page cache. |
| Disk | Sized by `throughput × retention × RF`. e.g. 500 msg/s × 1 KB × 7d × 3 ≈ ~900 GB across the cluster. |
| Worker count | ≤ partition count per group. Scale on consumer lag, not CPU. |
| `acks` | `all` for money topics; `1` acceptable for pure telemetry if you want throughput over durability. |

---

## 7. Rollout / migration plan

1. **Ship the adapter with `KAFKA_ENABLED=false`.** Zero behavior change; the
   `EventBus` just calls handlers inline. Merge and deploy safely.
2. **Stand up Kafka** (single broker via Compose profile in staging).
3. **Shadow mode:** produce events _and_ keep inline processing, but have workers
   write to a shadow collection; diff against inline results to validate parity.
4. **Cut over non-critical first:** move `audit.log`, `fraud`, `conversion` to
   Kafka workers. Subscriber latency drops; money path still inline.
5. **Cut over charging/reward** once idempotency + DLQ are proven. Switch
   `track.complete`/`click` to `202 accepted` producing to Kafka.
6. **Scale out** to the 4-VM or K8s topology; add HPA/KEDA on worker lag.
7. **Kill switch:** flip `KAFKA_ENABLED=false` at any time to revert to fully
   synchronous processing.

---

## 8. Local quickstart

```bash
# 1. Copy env additions
cat .env.kafka.example >> .env      # then edit as needed

# 2. Bring up Kafka + kafka-ui (broker on localhost:9092, UI on :8085)
docker compose --profile kafka up -d

# 3. Turn the app on in Kafka mode
#    set KAFKA_ENABLED=true in .env, then:
npm run start        # API + workers in one process (dev)

# 4. Inspect topics / lag
open http://localhost:8085          # kafka-ui

# Turn it all off again (back to today's behavior):
#    set KAFKA_ENABLED=false ; docker compose down
```

---

## 9. File map

| Path | What |
|---|---|
| `docs/KAFKA_DESIGN.md` | this document |
| `docker-compose.yml` | app + optional Kafka (profile `kafka`) + kafka-ui |
| `.env.kafka.example` | env vars to append when enabling Kafka |
| `deploy/k8s/` | Strimzi Kafka, KafkaTopics, app Deployment, KEDA ScaledObject |
| `src/events/` *(to build)* | `EventBus` interface, `inlineBus`, `kafkaBus` |
| `src/workers/` *(to build)* | charging / reward / fraud / audit / conversion consumers |
