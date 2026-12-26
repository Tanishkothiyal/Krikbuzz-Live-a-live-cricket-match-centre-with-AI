# Krikbuzz Live — Architecture

Krikbuzz Live is a real-time cricket match centre: a mobile-first web client, a Node/Express + WebSocket API, a deterministic ball-by-ball simulator, PostgreSQL as the source of truth, Redis for pub/sub fan-out and coordination, and an optional LLM layer with deterministic local fallbacks.

## System overview

```mermaid
flowchart LR
  subgraph Client["Browser — React 19 + Vite 8 + Tailwind 4"]
    UI["Mobile tabs / desktop 2-column UI<br/>Live · Scorecard · Predict · Chat · Ask"]
    API["REST client (Bearer JWT)"]
    SOCK["Reconnectable WebSocket client<br/>since=lastSeq + backoff"]
  end

  subgraph Edge["Web delivery"]
    CDN["Vercel static CDN<br/>(current deployment)"]
    NGX["nginx + static UI<br/>(Docker Compose)"]
  end

  subgraph Server["apps/server — Node.js API instance(s)"]
    EX["Express 5 REST API<br/>Zod validation · JWT auth · helmet · CORS"]
    HUB["LiveHub WebSocket server<br/>/ws · replay + live fan-out"]
    SIM["Simulator leader<br/>tick loop · prediction locking"]
    AI["AI services<br/>Ask · Commentary · Summary · Moderation"]
    RT["RealtimeBackend<br/>Redis or in-memory"]
  end

  PG[("PostgreSQL<br/>Ball · MatchState · Prediction<br/>ChatMessage · summaries")]
  RD[("Redis<br/>pub/sub · leader lock<br/>sliding-window rate limits")]
  LLM["LLM provider (optional)<br/>Gemini · Groq · local fallback"]

  UI --> API
  UI --> SOCK
  CDN --> API
  CDN --> SOCK
  NGX --> EX
  NGX --> HUB
  EX --> PG
  EX --> AI
  HUB --> PG
  HUB <--> RT
  EX --> RT
  AI -.-> LLM
  SIM --> PG
  SIM --> RT
  RT <--> RD
  SIM <--> RD
```

The API is stateless between requests except for WebSocket connections and simulator leadership. Any API replica can serve any HTTP request or WebSocket connection because durable state lives in PostgreSQL and cross-instance events travel through Redis pub/sub.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `packages/shared` | Shared TypeScript types, demo match/player fixtures, pure scoring (`deriveScorecard`), over math and prediction bucket mapping. Imported as raw TypeScript by server, web and tests. |
| `apps/server` | Express REST API, `ws` WebSocket server, Prisma schema/migrations/seed, simulator, predictions, chat, AI services, realtime backends and tests. |
| `apps/web` | React single-page app, API and WebSocket clients, components, hooks, formatting/theme utilities and tests. |
| `Dockerfile.api`, `Dockerfile.web`, `docker-compose.yml`, `apps/web/nginx.conf` | Containerized multi-instance deployment: Postgres, Redis, one-shot migrate/seed, two API replicas and an nginx web/WS proxy. |
| `apps/server/tests` | Unit, contract, integration, optional real-Redis failover and WebSocket load/reconnect suites. |

## Backend composition

`apps/server/src/server.ts` is the composition root. It loads and validates configuration with Zod (`env.ts`), creates Prisma, the realtime backend, the HTTP app (`app.ts`), the WebSocket hub, the simulator and all domain services, then starts them together.

Modules under `apps/server/src/modules`:

- **auth** — bcrypt hashing, JWT issuance/verification, `FAN`/`ADMIN` middleware, idempotent admin seeding from environment variables.
- **matches** — match listing, bootstrap snapshot, scorecard and ball history; ensures the seeded `demo` match exists.
- **simulator** — deterministic outcome generator, tick loop, leader lock handling and transactional ball persistence.
- **predictions** — prediction window lookup, pick submission/update, first-ball locking, over-end scoring and leaderboards.
- **chat** — rate-limited, moderated chat message persistence and realtime broadcast.
- **commentary** — asynchronous per-ball AI/template commentary with persistence.
- **ai** — LLM client abstraction, typed query registry and grounding helpers, Ask service/routes, innings summary service/routes.
- **live** — WebSocket hub, event envelope builders, ball event payload shaping and replay planning.

Cross-cutting code lives in `lib/` (errors, logger), `middleware/` (auth, error handling), `realtime/` (backend interface plus Redis/memory implementations) and `types/`.

### HTTP and WebSocket surface

All REST routes are mounted under `/api`; `GET /health` is the rich health probe while `GET /api/health` returns exactly `{"status":"ok"}`. Key routes:

| Area | Routes |
| --- | --- |
| Auth | `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` |
| Matches | `GET /api/matches`, `GET /api/matches/:matchId`, `GET /api/matches/:matchId/scorecard`, `GET /api/matches/:matchId/balls` (`since` replay or newest-first paging) |
| Predictions | `GET /api/matches/:matchId/predictions/current`, `POST /api/matches/:matchId/predictions`, `GET /api/matches/:matchId/leaderboard` (plus legacy leaderboard alias) |
| Chat | `GET /api/matches/:matchId/chat`, `POST /api/matches/:matchId/chat` |
| AI | `POST /api/matches/:matchId/ask`, `GET /api/matches/:matchId/summary` |
| Admin | `POST /api/matches/:matchId/simulate`, `GET /api/admin/status` |
| WebSocket | `GET /ws?matchId=<id>[&since=<lastSeq>]` |

Errors use a consistent body: `{ "error": { "code", "message", "details?" } }`. Rate-limited responses include HTTP `429`, `Retry-After` and `retryAfterSeconds`.

## Data model and source of truth

PostgreSQL schema (`apps/server/prisma/schema.prisma`):

- **User** — email, unique username, bcrypt hash, `FAN` or `ADMIN`.
- **Match** — match metadata and relationships to all per-match data.
- **MatchState** — single simulator cursor per match: `currentLoopNo` and `lastSeq`.
- **MatchLoop** — one row per simulation loop with status, result and winner.
- **Ball** — immutable delivery log; unique `(matchId, seq)` where `seq` never resets. Stores innings, over, delivery, legal-ball marker, striker/non-striker/bowler, bat runs, extras, extra type and wicket details.
- **BallCommentary** — `PENDING`/`READY`/`FAILED` commentary for one ball, with `AI` or `TEMPLATE` source.
- **Prediction** — one row per `(user, match, loop, innings, over)` with internal bucket `LOW`/`MID`/`HIGH`, `OPEN`/`LOCKED`/`SCORED`/`VOID` status, points and timestamps.
- **ChatMessage** — persisted chat body with user and match relations.
- **InningsSummary** — cached summary, three highlights and computed stats per `(match, loop, innings)`.

Scores, scorecards, run rates, partnerships, fall of wickets, over chips and targets are never stored as mutable aggregates. `packages/shared/src/scoring/deriveScorecard.ts` is a pure reducer over `Ball` rows; over and legal-ball attribution are re-derived from the log. `MatchState.currentLoopNo` stays on a completed loop during the short break after its final ball so the final score remains visible; the next tick closes that loop, opens the next loop and records its first ball. While the state points at a completed loop, the active prediction window already targets over 1 of the next loop.

## Realtime backend abstraction

`apps/server/src/realtime/types.ts` defines `RealtimeBackend`:

- `publish` / `subscribe` for pub/sub channels
- `acquireLock` / `renewLock` / `releaseLock` for an expiring distributed lock
- `consumeRateLimit` for a sliding-window limiter
- `healthCheck` and `close`

Two implementations share the same semantics:

- **`RedisRealtimeBackend`** (production/default) — separate ioredis clients for publish and subscribe with automatic reconnect, Lua scripts for compare-and-expire lock renewal and sliding-window rate limiting, keys prefixed `krikbuzz`. Match events use channel `krikbuzz:match:<matchId>:events`; the simulator lock is `krikbuzz:lock:simulator:<matchId>`.
- **`MemoryRealtimeBackend`** — in-process equivalent used by tests and the embedded load-test mode so suites stay fast and hermetic without external Redis.

## Simulator and single-writer leadership

Only the API instance holding the Redis simulator lock runs the tick loop. Each instance attempts the lock; the holder renews it on `SIM_LOCK_RENEW_MS`. If renewal fails, it stops leading and the other instance acquires the lock after expiry. The lock value is the instance ID.

A tick is wrapped in a PostgreSQL transaction that takes `pg_advisory_xact_lock(hashtext('sim'), hashtext(matchId))`, serialising writes even if leadership briefly overlaps. Inside the transaction the simulator:

1. Reads the cursor and current state, rolls over the loop when needed.
2. Generates the next outcome deterministically from `matchId:loopNo:seq`.
3. Inserts the `Ball` row and advances `MatchState.lastSeq`.
4. Locks open predictions for the target over on its first delivery.
5. At over end, scores `LOCKED` predictions (10 exact, 3 adjacent, 0 miss) idempotently; future-over picks are voided when an innings ends early.
6. Commits, then publishes the `ball` event (and prediction updates) to Redis.

Post-commit publishing guarantees every event a client sees is already durable. Scheduled ticks run on a fixed cadence (`SIM_TICK_MS`, default 2.5 s) with in-process in-flight coalescing; the admin-only `POST /api/matches/:matchId/simulate` route forces one tick through the same lock/coalescing path.

## Live WebSocket pipeline

`LiveHub` attaches to the HTTP server's `upgrade` event for `/ws`. It validates `matchId` and `since`, tracks per-client state, subscribes to that match's Redis channel and fan-outs events locally.

Protocol flow:

- **Fresh connection** — registers the client, sends a `snapshot`, then streams live events.
- **Reconnect with `since`** — registers the client in `replaying` mode before reading the database, so live events arriving during catch-up are buffered. It reads balls with `seq > since` in ascending order from PostgreSQL, sends each ball followed by ready commentary, then flushes buffered live events in order while filling any gaps from PostgreSQL and deduplicating by sequence. It finishes with `caught_up { replayedBalls, lastSeq, snapshot }` and resumes live streaming.

Event envelope: `{ id, type, matchId, seq?, ts, data }`. Event types are `snapshot`, `ball`, `commentary`, `prediction:update`, `chat:message`, `caught_up`, `pong` and `error`. Ball events (live and replayed) expose ball fields both at the envelope root (`seq`, `innings`, `overNo`, `over`, `runs`, `score`, `thisOver`, `activeWindow`, …) and inside `data` for web compatibility.

Resilience controls:

- Application-level `ping`/`pong` heartbeats (`WS_HEARTBEAT_MS`).
- Slow consumers whose outbound buffer exceeds `WS_MAX_BUFFERED_BYTES` are closed with code `4008`.
- The browser client (`apps/web/src/lib/ws.ts`) reconnects with exponential backoff and full jitter, always passing `since=<lastSeq>`, and can resync on a detected gap.

Clients can connect to any replica; replay comes from shared PostgreSQL and live events from Redis, so no sticky sessions are required.

## Predictions

Fans predict the run bucket for the next over. The public API accepts `{innings, over, bucket}` with bucket strings `"0-5"`, `"6-10"` or `"11+"`; the server derives the current loop and maps labels to internal `LOW`/`MID`/`HIGH` enums at the boundary. The web client maps in the other direction.

Submission uses the same per-match/per-over PostgreSQL advisory lock as the simulator. A prediction is `OPEN` until the first delivery of its target over, when the simulator locks it in the same transaction as that ball; submissions after that see the locked over and are rejected (`409`). Picks are unique per user, match, loop, innings and over, so scores from different loops never collide. At over end only `LOCKED` rows are scored, making settlement idempotent. Leaderboards aggregate scored predictions and pin the signed-in fan's row.

## Chat

`POST /api/matches/:matchId/chat` accepts `{text}` (legacy `{body}` alias), trims and enforces a 280-character limit, then consumes one token from the sliding-window limiter (5 messages per 10 seconds per user by default). Blocked attempts still consume tokens. Rejected messages return `422 MESSAGE_BLOCKED`; excess messages return `429` with `Retry-After`. AI moderation classifies abuse in English, Hindi and Hinglish, with a deterministic local blocklist fallback on timeout, error, provider rate limit or missing provider key. Accepted messages are persisted, then broadcast as `chat:message` through the realtime backend.

## AI layer

`LlmClient` is a single abstraction with Gemini, Groq and local/null implementations selected by `LLM_PROVIDER`. Every feature works without API keys: when the client is `null` or a call fails, times out, is rate-limited or produces ungrounded output, deterministic local logic or computed templates take over. Per-task timeouts are configurable (`LLM_TIMEOUT_MS`, `COMMENTARY_TIMEOUT_MS`, `MODERATION_TIMEOUT_MS`).

### Ask the match

Ask uses a two-step, query-constrained design:

1. The LLM may only select one typed query from a fixed registry and supply validated arguments. The registry (`ask.queries.ts`) covers `current_score`, `run_rate`, `top_scorer`, `best_bowler`, `current_partnership`, `last_over`, `extras`, `wickets`, `match_summary`, `player_stats` and `innings_score`.
2. Code executes the query against the derived snapshot. All numbers come from this typed result.
3. A second LLM call phrases the answer using only that result. Every numeric token in the phrasing must exist in the typed result; otherwise the request is refused (`UNGROUNDED`).

Refusal reasons: `UNANSWERABLE` (no query fits or invalid selection), `NO_DATA` (query has no data yet), `UNGROUNDED` (unsupported numbers), `LLM_UNAVAILABLE` (query-selection failure). Refusals still return a top-level `answer` string. User text is treated as untrusted data and delimited in prompts. Without an LLM key, deterministic local selection/phrasing is used.

### Commentary

Commentary is generated asynchronously per ball, after the ball is committed. A `BallCommentary` row is created as `PENDING`; the service asks the LLM for a short line using only that delivery's data, validates length and numeric grounding, and stores `READY` with source `AI` or `TEMPLATE` (or `FAILED`). Ready lines are sent as separate `commentary` events keyed by ball `seq`, never delaying ball delivery, and are replayed on reconnect.

### Innings summaries

`GET /api/matches/:matchId/summary?loopNo=&innings=` returns a summary, exactly three highlights, computed stats, completion flag and source. Completed innings are cached in `InningsSummary`; in-progress innings are generated on demand. Output must pass the same numeric-grounding check or the computed template is used.

## Frontend

`apps/web` is a React 19 single-page application built with Vite 8 and Tailwind 4 (`@tailwindcss/vite`). It has no client-side router: navigation is tab-based within one page.

- `src/lib/api.ts` — typed REST client with Bearer token handling, API-error mapping, legacy/contract response normalisation and bucket label conversion.
- `src/lib/ws.ts` — `MatchSocket` with reconnect/backoff, heartbeat, gap detection and `since` resync.
- `src/hooks/` — `useAuth`, `useMatchFeed`, theme, media-query and local storage helpers.
- `src/components/` — score header, live ball feed, scorecard, prediction panel, chat panel, Ask panel, auth modal, navigation, states and reconnect banner.
- `src/index.css` — Tailwind entry and theme tokens: dark navy surfaces, lime accent, semantic colours for fours/sixes/wickets, light/dark themes, `prefers-reduced-motion` support.

The client defaults to same-origin API/WS paths so `vite`'s dev proxy or nginx can serve both together. For split hosting, build-time `VITE_API_BASE_URL` and `VITE_WS_URL` override the REST base and WebSocket origin.

## Configuration and deployment

All configuration is environment-driven and validated by Zod at startup (`apps/server/src/env.ts`). Required production values include `DATABASE_URL`, `REDIS_URL`, a strong `JWT_SECRET`, and the seeded admin credentials (`ADMIN_EMAIL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`); `WEB_ORIGIN` must list browser origins allowed by CORS. `SIMULATOR_ENABLED`, `SIM_TICK_MS`, lock TTL/renewal, WebSocket buffering and chat rate limits are tunable.

Two deployment shapes are supported by the same code:

1. **Split hosting (current production)** — frontend built with `VITE_API_BASE_URL` / `VITE_WS_URL` and served from Vercel's CDN; API deployed on Render as a long-running Web Service with Render PostgreSQL and Render Key Value (Redis-compatible, supporting pub/sub and TTL keys). `WEB_ORIGIN` on the API contains the Vercel origin. On boot the API seeds the admin account and demo match, and migrations run before start via `npm run db:migrate && npm run start`.
2. **Docker Compose** — `postgres:16`, `redis:7` (append-only), a one-shot `migrate` service (`prisma migrate deploy` then seed), two identical API replicas (`api1`, `api2`) and an nginx-served web build that proxies `/api`, `/health` and `/ws` (with WebSocket upgrade and long read timeout) across both replicas. Both replicas share Postgres and Redis; exactly one holds the simulator lock at a time, while either can serve clients.

Key deployment requirements: long-lived WebSocket upgrades, always-on processes (serverless request/response is insufficient), Redis with pub/sub and expiring keys, persistent PostgreSQL, TLS for HTTPS/WSS, and outbound HTTPS only if an LLM provider is configured (local fallback needs none).

## Security model

- Passwords are bcrypt-hashed (`BCRYPT_ROUNDS`); JWTs are signed with `JWT_SECRET` and sent as `Authorization: Bearer <token>`.
- Signup ignores any client-supplied role and always creates `FAN`; admin endpoints check both authentication and `ADMIN` role. The admin account is only created/updated from server environment variables.
- CORS is restricted to the configured `WEB_ORIGIN` list; `helmet` sets security headers; JSON bodies are capped at 16 KB; all request inputs are validated with Zod.
- AI prompts treat user text as untrusted data; Ask is constrained to registered queries and numeric grounding; commentary/moderation have explicit timeouts and deterministic fallbacks.
- Simulation writes are protected by the distributed leader lock and a PostgreSQL advisory lock; prediction locking shares the same transaction namespace as the simulator.

## Testing architecture

- **Unit tests** cover scoring, overs, deterministic outcomes, prediction windows/locking logic, replay planning, grounding, LLM client parsing/timeouts and moderation.
- **Contract tests** exercise every HTTP endpoint through Supertest, including a dedicated contract-alignment suite.
- **Integration tests** start a real HTTP/WS server against PostgreSQL and verify simulator ticks, WebSocket streaming/replay, commentary and chat flows.
- **Database strategy** — tests start embedded PostgreSQL 17 on a local port via `global-setup.ts`, push the Prisma schema, and truncate tables between tests. `TEST_DATABASE_URL` can point tests at an external Postgres instead.
- **Realtime strategy** — most tests use `MemoryRealtimeBackend`. `tests/integration/redis.test.ts` runs only when `REDIS_TEST_URL` is set and starts two server instances against one real Redis to verify single leadership, TTL renewal, cross-instance pub/sub and fenced failover with sequential `seq`.
- **Load test** — `tests/load/ws-load.ts` drives 50 WebSocket clients against an embedded, migrated server by default (or an external `LOAD_WS_URL`), measures latency percentiles, checks for gaps/duplicates/errors, drops 10 clients, reconnects them with `since`, and verifies contiguous replay plus `caught_up`.

## Design decisions

- **Event log as source of truth** — balls are immutable facts; all views are derived, keeping live events, snapshots, scorecards, AI answers and replays consistent. Cost is recomputing over the ball log per loop, trivial for the 6-over demo and replaceable by boundary snapshots for longer formats.
- **Single-writer simulator with database safety net** — Redis leadership avoids duplicate work; PostgreSQL advisory locks and unique constraints make overlap harmless.
- **Deterministic simulation** — outcomes seeded from `matchId:loopNo:seq` make tests repeatable and replays identical.
- **Contract boundary for predictions** — public labels map to internal enums at thin serializers; legacy routes/bodies are retained as aliases while canonical endpoints follow the exact contract.
- **Swappable realtime and LLM layers** — both sit behind small interfaces, enabling Redis-free tests, provider-agnostic AI and deterministic offline behaviour.
- **Decoupled commentary** — LLM latency never sits in the ball's critical path.

## Scaling notes

The design targets a demo match with two API replicas. At very large concurrency the first constraints are WebSocket fan-out per Node process (file descriptors, TLS/TCP buffers, per-client serialization in the hub), then prediction write bursts contending on the per-over advisory lock, then LLM provider quotas and reconnect catch-up load on PostgreSQL. The existing boundaries — stateless API instances, Redis pub/sub, DB-backed replay and the single simulator writer — allow horizontal sharding of WebSocket gateways, event batching/coalescing and connection draining without changing the scoring or data model.
