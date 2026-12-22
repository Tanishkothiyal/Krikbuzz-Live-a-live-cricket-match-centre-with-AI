# Krikbuzz Live

A mobile-first, real-time cricket match centre with AI: a live scoreboard under floodlights, ball-by-ball commentary that fills in asynchronously, over predictions, moderated fan chat, grounded "Ask the match" Q&A, and computed innings summaries.

> **Project status:** all eight phases are implemented and covered by tests: live match simulation, auth/roles, predictions, chat moderation, grounded Ask, AI commentary, innings summaries, public contract alignment, Docker Compose, Redis leader-lock verification and the 50-client WebSocket load/reconnect test. Docker Compose runtime and public deployment could not be executed in the authoring environment because Docker and always-on host credentials were unavailable (see [Verification notes](#verification-notes-and-known-limitations)).

---

## What is in the box

| Area | Implemented behaviour |
| --- | --- |
| **Match simulator** | Fictional demo match `"demo"` (Harbour Hurricanes `HH` vs Suncrest Strikers `SS`, 6 overs a side, 10 wickets). One ball every 2.5 s, endless loops with a 2.5 s gap between the last ball and the first ball of the next loop (including innings breaks). Wides, no-balls, byes, leg byes, wickets, strike rotation, target chases. Only legal balls count towards an over. |
| **Source of truth** | Every ball is saved to PostgreSQL **before** it is published. All scores, cards, run rates, partnerships, over chips and summaries are derived by one pure function from `Ball` rows. |
| **Realtime** | WebSocket `/ws?matchId=demo&since=<lastSeq>`. Reconnects buffer live events first, replay missed DB balls in ascending `seq` order, then flush the buffer without ball duplicates and send `caught_up`. Heartbeat ping/pong, slow-client buffering cap (close code `4008`), exponential reconnect backoff with full jitter. |
| **Auth** | bcrypt password hashing + JWT. Signup accepts the contract body `{email, password, name}` (legacy `username` remains an optional alias), **never trusts a client `role`**, and always creates `FAN`; admin is seeded from env only; role checked in server middleware. Logged-out fans can watch; auth is requested only when they try to predict, chat or ask. |
| **Predictions** | Fans predict the **next over's** run bucket. The public API uses exactly `"0-5"`, `"6-10"` and `"11+"`; internally those map to `LOW`, `MID`, `HIGH`. `POST /api/matches/:id/predictions` takes only `{innings, over, bucket}` and the server fills the current loop itself. Picks lock atomically with the first delivery of that over using the same Postgres advisory lock as the simulator. Scoring is idempotent: exact bucket 10 pts, adjacent 3 pts, miss 0. One pick per user + match + loop + innings + over. Canonical `/api/matches/:id/leaderboard` (old `/predictions/leaderboard` kept as an alias) with the signed-in fan's row pinned. |
| **Chat** | Public read for signed-in users, posting accepts the contract body `{text}` (legacy `body` remains accepted), limited to 5 messages per 10 s per user (`429` + `Retry-After`). AI moderation blocks abuse in English, Hindi and Hinglish (`422`), with a deterministic local blocklist fallback on timeout, error, rate limit or missing AI key. Chronological history and realtime `chat:message` broadcast; message payloads expose both `text` and `body`. |
| **AI commentary** | One async line per ball from that ball's data only. Emitted as a separate `commentary` WebSocket event carrying the ball's `seq`, so it arrives after the ball and never delays the ball tick. Template fallback on LLM failure, timeout, rate limit or ungrounded output. Persisted for reconnect replay. |
| **Ask the match** | Two-step LLM design: the LLM only chooses one typed query from a fixed registry and supplies args; **code computes all numbers**; a second LLM call only phrases the answer. Any numeric token not present in the typed query result is rejected (`UNGROUNDED`), unanswerable questions are refused (`UNANSWERABLE`), and missing data is refused (`NO_DATA`). User text is delimited and treated as untrusted. Works deterministically without an LLM key. |
| **Innings summaries** | Bonus feature: summary + exactly 3 highlights built from computed stats for either innings of any loop. Completed innings are cached in `InningsSummary`; in-progress summaries are generated on demand. LLM output must pass the same numeric grounding check or the computed template is used. |
| **UI** | Original floodlit night-match look: `#0B1220` background, `#141D2F` cards, `#F1F5F9` text, `#B6F23A` lime accent, blue fours, violet sixes, red wickets, Inter with large tabular numerals. Dark and light themes. Desktop two-column layout; mobile bottom tabs (Live, Scorecard, Predict, Chat, Ask). Sticky score header, current batters/bowler, this-over chips, newest-first feed grouped by over, "3 new balls" pill when scrolled up, short boundary/wicket flash respecting `prefers-reduced-motion`. Every screen has loading skeleton, empty and error states. Accessible focus, 44 px targets, WCAG AA contrast, `aria-live` score updates, never colour alone. |
| **Quality** | Contract tests for every HTTP endpoint (including a dedicated contract-alignment suite), unit tests for scoring/overs/outcome/locking/replay/grounding/LLM client/moderation, WebSocket integration tests, optional real-Redis two-instance failover test, 50-client WebSocket load test reporting p50/p95/p99/max and a 10-client drop + `since` reconnect check, Docker Compose with two API instances + Redis + Postgres + static web proxy. |

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser: React 19 + Vite + Tailwind 4"]
    UI["Mobile tabs / desktop 2-column<br/>Live · Scorecard · Predict · Chat · Ask"]
  end

  subgraph Edge["web container: nginx"]
    NGX["Static UI + reverse proxy<br/>/api · /health · /ws upgrade<br/>keepalive upstream pool"]
  end

  subgraph API["API instances - identical image"]
    A1["api1: Express 5 + ws<br/>REST + LiveHub"]
    A2["api2: Express 5 + ws<br/>REST + LiveHub"]
  end

  subgraph Shared["Shared state"]
    PG[("PostgreSQL 16<br/>balls · predictions · chat<br/>summaries · match state")]
    RD[("Redis 7<br/>pub/sub channel<br/>leader lock + rate limits")]
  end

  SIM["One simulator leader<br/>2.5 s tick loop<br/>advisory lock + deterministic outcome"]
  LLM["Optional LLM provider<br/>Gemini · Groq · local fallback"]

  UI -->|"HTTPS + WSS same origin"| NGX
  NGX --> A1
  NGX --> A2
  A1 --> PG
  A2 --> PG
  A1 <-->|"pub/sub + lock"| RD
  A2 <-->|"pub/sub + lock"| RD
  SIM <-->|"acquire/renew lock + publish after commit"| RD
  A1 -.->|"commentary · ask · summary · moderation"| LLM
  A2 -.->|"commentary · ask · summary · moderation"| LLM
```

The `migrate` Compose job runs `prisma migrate deploy` then the idempotent seed before either API starts. Both APIs subscribe to the same Redis pub/sub channel, so a ball published by whichever instance holds the simulator lock is delivered to WebSocket clients connected to either instance. The browser never needs sticky sessions; a reconnect can land on either API because replay is reconstructed from PostgreSQL using `since`.

### How one delivery flows

1. Only the API instance holding the expiring Redis lock `krikbuzz:lock:simulator:demo` runs the simulator tick loop. Both instances try; one wins, renews with a Lua compare-and-expire script, and loses leadership if renewal fails.
2. In one PostgreSQL transaction the leader takes `pg_advisory_xact_lock` for `('sim', matchId)`, derives the scorecard from all stored balls, generates the next delivery deterministically from `matchId:loopNo:seq`, inserts the `Ball` row, locks open predictions at the first ball of an over, scores/voids predictions at over/innings end, and advances `MatchState`.
3. Only **after commit** does it publish `ball` (and `prediction:update` when picks changed) to Redis pub/sub. No transaction holds a Redis connection or waits on an LLM.
4. A simulator hook fires asynchronously for commentary. `CommentaryService` writes a `PENDING` row, asks the LLM for a line from that delivery's JSON only, validates word count and numeric grounding, then writes `READY` + template/AI source and publishes a separate `commentary` event with the ball's `seq`. The ball is already in clients' hands regardless of LLM latency.
5. Each API instance's WebSocket hub receives Redis pub/sub messages and fan-outs to its own clients. A reconnecting client with `?since=N` is put into buffering mode immediately, gets missed balls from PostgreSQL (with any ready commentary), flushes buffered live events with gap-fill and deduplication, receives `caught_up { replayedBalls, lastSeq, snapshot }`, then resumes live streaming.

### Source of truth and loops

- `seq` is a per-match integer that never resets, even across loops. Every match loop has its own `loopNo`; predictions are unique per `(user, match, loop, innings, over)`, so picks from different loops never collide.
- `packages/shared/src/scoring/deriveScorecard.ts` is the single pure scoring function. It ignores stored over/delivery/legal-ball attribution and derives overs from legal deliveries, handles extras, wickets, strike rotation, maidens, partnerships, fall of wickets, targets, results and ties.
- During the 2.5 s break after a loop's final ball, `MatchState.currentLoopNo` stays on the completed loop so the final score stays visible. The next tick atomically closes the old `MatchLoop`, creates the next loop and bowls its first ball. `getActivePredictionWindow` rolls the window to the next loop's first over.

---

## Repository layout

```text
.
├── apps/
│   ├── server/                  Express + ws API, Prisma, simulator
│   │   ├── prisma/
│   │   │   ├── schema.prisma    PostgreSQL schema
│   │   │   ├── migrations/      Committed initial migration
│   │   │   ├── migrate.ts       Loads repo .env then runs migrate deploy
│   │   │   └── seed.ts          Idempotent demo match + admin seed
│   │   ├── src/
│   │   │   ├── modules/
│   │   │   │   ├── auth/        bcrypt + JWT, role middleware
│   │   │   │   ├── matches/     snapshots, scorecards, ball pages
│   │   │   │   ├── simulator/   deterministic generator + leader tick
│   │   │   │   ├── predictions/ windows, locking, idempotent scoring
│   │   │   │   ├── chat/        rate limit, moderation, broadcast
│   │   │   │   ├── commentary/  async per-ball lines + fallback
│   │   │   │   ├── ai/          LLM abstraction, grounding, Ask, Summary
│   │   │   │   └── live/        WS hub, replay planning, events
│   │   │   ├── realtime/        RealtimeBackend: Redis or in-memory
│   │   │   └── server.ts        Composition root
│   │   └── tests/
│   │       ├── unit/            scoring, outcomes, replay, moderation, grounding, LLM client
│   │       ├── contract/        every HTTP endpoint
│   │       ├── integration/     simulator, WebSocket, commentary, optional Redis
│   │       ├── load/ws-load.ts  50-client WebSocket load test
│   │       └── global-setup.ts  embedded PostgreSQL 17 for tests
│   └── web/                     React 19 + Vite 8 + Tailwind 4
│       ├── src/components/      score header, feed, scorecard, predict, chat, ask, auth, modals
│       ├── src/hooks/           auth, match feed/socket, theme, media query
│       ├── src/lib/             API client, WS client, formatters, backoff
│       └── nginx.conf           Static hosting + API/WS upstream proxy
├── packages/shared/             Types, demo fixtures, pure scoring/prediction logic
├── Dockerfile.api               API image (also runs migrate/seed)
├── Dockerfile.web               Static web build + nginx
├── docker-compose.yml           Postgres + Redis + migrate + api1 + api2 + web
└── .env.example                 Every supported environment variable
```

---

## Quick start with Docker Compose (Linux/macOS or Windows)

Requirements: Docker Desktop on Windows/macOS (WSL2 backend recommended) or Docker Engine + Compose v2 on Linux.

```bash
cp .env.example .env
# Edit .env: set strong JWT_SECRET, POSTGRES_PASSWORD and ADMIN_PASSWORD,
# and keep DATABASE_URL's password consistent for local non-Docker tools.
docker compose up --build
```

Windows PowerShell equivalent:

```powershell
Copy-Item .env.example .env
notepad .env   # set secrets (or edit in VS Code)
docker compose up --build
```

If you do not have `openssl` on Windows, generate a 32-byte JWT secret in PowerShell:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
```

Then open:

| URL | What |
| --- | --- |
| <http://localhost:8080> | Krikbuzz Live web app (nginx → api1/api2) |
| <http://localhost:4000/health> | Direct health of `api-1` |
| <http://localhost:4001/health> | Direct health of `api-2` |

What Compose starts:

- `postgres` (PostgreSQL 16) and `redis` (Redis 7, append-only), exposed only on `127.0.0.1`.
- `migrate`: one-shot `prisma migrate deploy` then idempotent seed (demo match + admin if `ADMIN_EMAIL`/`ADMIN_PASSWORD` are set).
- `api1` and `api2`: identical API + WebSocket images. Both connect to the same Postgres and Redis. **Only one holds the Redis simulator lock and runs the tick loop.**
- `web`: nginx serving the built Vite app and load-balancing `/api`, `/health` and `/ws` across both API instances.

### Verify the two-instance leader lock

```bash
# Only one instance logs "acquired simulator leader lock".
docker compose logs api1 api2 | grep -i "leader"

# The lock key is held by one instance ID with a positive TTL (milliseconds).
docker compose exec redis redis-cli get krikbuzz:lock:simulator:demo
docker compose exec redis redis-cli pttl krikbuzz:lock:simulator:demo

# Stop the current leader; after the TTL expires (~3 s) the other instance takes over
# and the ball sequence continues without duplicates.
docker compose stop api1
docker compose logs -f api2
```

Fans can watch without an account. Use **Sign in → Create account** to predict, chat or ask; new signups are always `FAN`.

### Run the load test against Compose

```bash
# From the repo root; measured against the nginx WebSocket proxy on :8080.
LOAD_WS_URL=ws://localhost:8080/ws LOAD_BALLS=4 LOAD_TIMEOUT_MS=30000 \
  npm run test:load -w @krikbuzz/server
```

On Windows PowerShell:

```powershell
$env:LOAD_WS_URL='ws://localhost:8080/ws'; $env:LOAD_BALLS='4'; $env:LOAD_TIMEOUT_MS='30000'
npm run test:load -w @krikbuzz/server
```

---

## Local development without Docker

Requirements: Node.js 22+, PostgreSQL, Redis (or use `docker compose up -d postgres redis` just for the data stores).

```bash
npm install
cp .env.example .env
# Ensure DATABASE_URL in .env points at your local Postgres and matches POSTGRES_*.

npm run db:generate
npm run db:migrate     # applies committed migrations using repo-root .env
npm run db:seed        # demo match + optional admin

npm run dev            # server on :4000, Vite on :5173
```

Open <http://localhost:5173>. Vite proxies `/api`, `/health` and `/ws` to `http://localhost:4000`.

Run only one side if you prefer:

```bash
npm run dev:server
npm run dev:web
```

The API requires Redis for its default realtime backend. Tests and the embedded load-test mode use the in-memory implementation of the same `RealtimeBackend` interface, so they need no Redis or external Postgres.

### Windows PowerShell quick start (no Docker)

Prerequisites: Node.js 22+, PostgreSQL 16+ (or `docker compose up -d postgres redis` if Docker is available), Redis 7 (WSL, Memurai, or a portable build), and `npm`. On Windows, use `Copy-Item` instead of `cp`:

```powershell
Copy-Item .env.example .env
notepad .env                 # set DATABASE_URL, REDIS_URL, JWT_SECRET, admin credentials
npm install
npm run db:generate
npm run db:migrate           # loads repo-root .env, runs prisma migrate deploy
npm run db:seed              # demo match + optional admin
npm run dev                  # API :4000 + Vite :5173
```

Then open <http://localhost:5173>. To run a single service instead use `npm run dev:server` or `npm run dev:web` in separate terminals. If `ExecutionPolicy` blocks npm shims, run PowerShell as your user with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` or use `cmd.exe`. The test suites and embedded load test need no PostgreSQL/Redis service on Windows because they launch embedded PostgreSQL on a temporary local port.

### LLM configuration

The app works with **no AI keys** — deterministic local fallbacks keep every feature usable:

```dotenv
LLM_PROVIDER=local
```

To enable AI moderation, commentary, Ask phrasing and summary generation, set one provider:

```dotenv
LLM_PROVIDER=gemini
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-2.0-flash
# or
LLM_PROVIDER=groq
GROQ_API_KEY=...
GROQ_MODEL=llama-3.1-8b-instant
```

If a configured key is missing, the client is `null` and every feature falls back locally (a warning is logged). Timeouts per task are configurable (`LLM_TIMEOUT_MS`, `COMMENTARY_TIMEOUT_MS`, `MODERATION_TIMEOUT_MS`).

---

## Testing

```bash
npm test                 # server (unit + contract + integration) then web
npm run test:unit        # server unit tests + web tests
npm run test:contract    # server contract + integration tests
npm run typecheck        # all workspaces
npm run build            # server bundle + web production build
npm run test:load        # 50-client WebSocket load test (embedded PG + server)
```

- **Embedded PostgreSQL:** server tests start PostgreSQL 17 via `embedded-postgres` on port `55432`, database `krikbuzz_test`, and push the Prisma schema. No local database is needed. To use an external database instead, set `TEST_DATABASE_URL` (add `KRIKBUZZ_SKIP_DB_PUSH=1` if its schema is already managed).
- **Optional real-Redis failover test:** skipped unless `REDIS_TEST_URL` is set:

  ```bash
  REDIS_TEST_URL=redis://127.0.0.1:6379 npx vitest run tests/integration/redis.test.ts
  ```

  It starts two full server instances against one Redis, asserts one simulator leader, checks lock renewal keeps the key alive past its TTL, verifies pub/sub fan-out between instances, expires/fences the lock holder and asserts the survivor takes over and continues `seq` without duplicates.

### Load test modes

- **Embedded (default):** starts a throwaway embedded PostgreSQL, applies the committed migration with `prisma migrate deploy`, starts an in-process server with fast 500 ms ticks and 50 WebSocket clients. Endpoints measured are all local. After the latency phase it drops 10 clients, waits for at least 2 more balls for the remaining 40, reconnects the 10 dropped clients with `since=<their lastSeq>` and verifies every replayed/live ball is contiguous with zero missing, duplicate or out-of-order sequences before `caught_up`. The test fails if p95 ≥ 1000 ms, any gap/duplicate/error occurs, or reconnect verification fails.

  Multi-minute soak result from this build (50 clients × 360 balls ≈ 3.2 minutes, embedded tick 500 ms, memory fan-out):

  ```json
  {
    "clients": 50,
    "targetBallsPerClient": 360,
    "totalBallEventsReceived": 18000,
    "samples": 18000,
    "latencyMs": { "min": 2, "mean": 6.5, "p50": 6, "p95": 11, "p99": 15, "max": 30 },
    "gaps": 0,
    "duplicates": 0,
    "clientErrors": 0,
    "reconnect": {
      "droppedClients": 10,
      "connected": 10,
      "missing": 0,
      "duplicates": 0,
      "outOfOrder": 0,
      "errors": 0
    },
    "wallClockMs": 194301.1
  }
  ```

  A shorter 50-client × 6-ball smoke run also passed with 300 samples, p95 23 ms, max 25 ms, and all reconnect checks zero. To reproduce the several-minute soak on Windows PowerShell:

  ```powershell
  $env:LOAD_BALLS='360'; $env:LOAD_TIMEOUT_MS='240000'
  npm run test:load -w @krikbuzz/server
  ```

- **External:** set `LOAD_WS_URL` (for example `ws://localhost:8080/ws`) to point 50 clients at a running Compose deployment. Latency is `client receive time − envelope.ts`; `LOAD_TICK_MS` only applies in embedded mode. Tunables: `LOAD_CLIENTS`, `LOAD_BALLS`, `LOAD_TIMEOUT_MS`, `LOAD_MATCH_ID`, `LOAD_PG_PORT`, `LOAD_RECONNECT_CLIENTS` (default 10), `LOAD_RECONNECT_GAP_BALLS` (default 2), `LOAD_RECONNECT_TIMEOUT_MS` (default 20000).

---

## API and WebSocket contract

> The official contract supplied for this project was audited endpoint by endpoint and aligned in commit `4efd304` (`contract alignment`). Contract tests live in `apps/server/tests/contract/`, including `contract-alignment.contract.test.ts`, which covers every bullet of the official contract.

### Contract alignment audit

| Endpoint / area | Finding before alignment | Fix now implemented |
| --- | --- | --- |
| `GET /api/health` | Returned extra diagnostic fields, not exactly the contract body. | `/api/health` now returns exactly `{"status":"ok"}`; `/health` keeps the richer health payload for Docker/load balancers. |
| `POST /api/auth/signup` | Required `username`; no `name` support; public user only exposed `username`. | Accepts contract `{email, password, name}` (legacy `username` still accepted), ignores any client `role`, always creates `FAN`, and returns `{token, user}` with a `name` alias. |
| `POST /api/auth/login` | Shape was already `{token, user}` with Bearer tokens. | Verified by contract test. |
| `GET /api/matches` | No directory endpoint existed. | Added `{matches: [...], count}`; ensures the seeded demo match exists and includes `id: "demo"`, venue, teams, loop and last seq. |
| `GET /api/matches/:id/balls?since=<seq>` | Ignored `since`; only newest-first paging existed. | Added `since` mode: every ball with `seq > since` in ascending order as `{balls: [...], count}`. Each item exposes ball fields at its root (`seq`, `innings`, `overNo`, `runs`, …) plus nested `ball` and ready `commentary`; legacy paging remains. |
| WebSocket ball events and reconnect | Envelope had top-level `type: "ball"` and integer `seq`, but ball fields were only inside `data`. | Kept the envelope and added root ball fields (`seq`, `innings`, `overNo`, `over`, `runs`, `score`, `thisOver`, `activeWindow`, …) to both live and replayed events; replay ordering/dedup remains identical. Load test now drops 10 clients and verifies `since` catch-up has no missing/duplicate/out-of-order seq. |
| `POST /api/matches/:id/predictions` | Required client `loopNo` and `overNo`, and accepted only internal `LOW/MID/HIGH` buckets; responses leaked internal buckets. | Accepts `{innings, over, bucket}` where bucket is exactly `"0-5"`, `"6-10"` or `"11+"`; derives the current loop server-side and maps to the internal enum. Current-window, prediction, result and option responses return the range labels. |
| `GET /api/matches/:id/leaderboard` | Only `/predictions/leaderboard` existed. | Added canonical `/api/matches/:id/leaderboard`; kept `/api/matches/:id/predictions/leaderboard` as a working alias. |
| `POST /api/matches/:id/chat` | Accepted only `{body}`. | Accepts contract `{text}` (legacy `{body}` alias remains); moderation still returns HTTP `422` and the rate limit remains 5 messages per 10 s with HTTP `429` + `Retry-After`. Message responses/events include a `text` alias alongside `body`. |
| `POST /api/matches/:id/ask` | Already returned top-level `answer`, including refusals. | Confirmed and covered by contract test for the top-level `answer` string. |
| `POST /api/matches/:id/simulate` | Route did not exist. | Admin-only route: no token `401`, fan token `403`, admin `200`. Safely forces one tick even when the scheduled simulator is running: in-process in-flight calls coalesce and the database advisory lock serialises writes, so sequence numbers never duplicate. |
| Signup role escalation | Client-supplied `role` was stripped from the schema but lacked an explicit regression test. | Schema never accepts a role; contract test sends `role: "ADMIN"` and verifies the stored and returned user is `FAN`. |

Error shape:

```json
{ "error": { "code": "CHAT_RATE_LIMITED", "message": "…", "details": {} } }
```

Rate limits also set `Retry-After` and a top-level `retryAfterSeconds`.

| Method & path | Auth | Contract |
| --- | --- | --- |
| `GET /health` | none | Rich health payload (Docker/load-balancer check): service, instance ID, time, `status: "ok"` |
| `GET /api/health` | none | Exactly `{ "status": "ok" }` |
| `POST /api/auth/signup` | none | `{email, password, name}` → `201 { token, user }`; always `FAN`; `role` ignored |
| `POST /api/auth/login` | none | `{email, password}` → `200 { token, user }` |
| `GET /api/auth/me` | Bearer | Current user |
| `GET /api/matches` | none | `{ matches: [...], count }`; includes demo match `"demo"` |
| `GET /api/matches/:matchId` | none | Bootstrap payload: snapshot (metadata, live score, scorecard, active prediction window) + newest 40 balls |
| `GET /api/matches/:matchId/scorecard?loopNo=` | none | Snapshot + scorecard, optionally for a specific loop |
| `GET /api/matches/:matchId/balls?since=<seq>` | none | Ascending balls after `seq` as `{ balls: [...], count }`, with ball fields at root plus nested `ball`/`commentary` |
| `GET /api/matches/:matchId/balls?limit=&beforeSeq=&loopNo=` | none | Legacy newest-first paging retained for the web feed |
| `GET /api/matches/:matchId/predictions/current` | Bearer | Open window (range-labeled options), `myPrediction`, latest `lastResult`, leaderboard `{top, me}` |
| `POST /api/matches/:matchId/predictions` | Bearer | `{innings, over, bucket}` with bucket `"0-5" \| "6-10" \| "11+"`; server fills current `loopNo`. `201` created, `200` changed/repeated, locked/closed `409` |
| `GET /api/matches/:matchId/leaderboard?limit=1..50` | optional | Canonical public leaderboard (`me` when authenticated) |
| `GET /api/matches/:matchId/predictions/leaderboard?limit=1..50` | optional | Backwards-compatible alias of the canonical leaderboard |
| `GET /api/matches/:matchId/chat?limit=1..100` | Bearer | Latest messages, oldest-first; `{messages, count}` |
| `POST /api/matches/:matchId/chat` | Bearer | `{text}` (legacy `{body}`) trimmed ≤ 280 chars → `201 {message}`. 5 per 10 s per user → `429`; blocked → `422 MESSAGE_BLOCKED` |
| `POST /api/matches/:matchId/ask` | Bearer | `{question}` ≤ 200 chars → top-level `answer` string plus `kind`, `query`, `data`, `grounded`, `source`, optional `reason`; refusals also include top-level `answer` |
| `GET /api/matches/:matchId/summary?loopNo=&innings=1\|2` | none | `InningsSummaryDTO`: summary, exactly 3 highlights, computed stats, `completed`, `source` |
| `POST /api/matches/:matchId/simulate` | Bearer + `ADMIN` | Forces one safe coalesced simulator tick; `401` without token, `403` for fan, `200` for admin |
| `GET /api/admin/status` | Bearer + `ADMIN` | Role-enforced diagnostic endpoint |

### WebSocket `/ws?matchId=demo[&since=<lastSeq>]`

Envelope: `{ id, type, matchId, seq?, ts, data }`.

Event types: `snapshot`, `ball`, `prediction:update`, `commentary`, `chat:message`, `caught_up`, `pong`, `error`.

- Fresh connection: `snapshot`, then live events.
- Every `ball` message has top-level `type: "ball"` and an increasing integer top-level `seq`. Ball fields are exposed both at the message root (`seq`, `matchId`, `innings`, `overNo`, `over`, `runs`, `score`, `thisOver`, `activeWindow`, …) and in the existing `data` envelope for web compatibility.
- Reconnect with `since`: balls `seq > since` ascending from PostgreSQL, each followed by ready commentary; buffered live events flushed in order with gap-fill and deduplication; then `caught_up` with `{ replayedBalls, lastSeq, snapshot }`. `replayedBalls` counts every ball delivered during catch-up including buffered live balls. Replayed ball messages have the same root + envelope shape as live ones.
- `ball` and `commentary` carry the ball's `seq`; `commentary.data` is `{ seq, loopNo, text, source: 'AI' | 'TEMPLATE', status: 'READY' }`.
- Client pings `{ "type": "ping", "t": … }` receive `pong` echoing `t`.
- Slow clients whose outbound buffer exceeds `WS_MAX_BUFFERED_BYTES` are closed with code `4008`.

### Ask grounding and refusal reasons

1. The LLM (or local deterministic selector) can only return `{ "query": "<registered name>", "args": {…} }`. Typed queries: `current_score`, `run_rate`, `top_scorer`, `best_bowler`, `current_partnership`, `last_over`, `extras`, `wickets`, `match_summary`, `player_stats`, `innings_score`. Unknown names and invalid args are never executed.
2. Code runs the query against the derived snapshot and returns numbers + a deterministic answer.
3. The LLM phrases the answer from that data only. Every numeric token in the phrasing must match a number in the typed query result, otherwise the response is refused with `reason: "UNGROUNDED"` and no unsupported number reaches the user.
4. Refusal reasons: `UNANSWERABLE` (no typed query fits / malformed selection), `NO_DATA` (query has no data yet), `UNGROUNDED` (phrasing contained numbers absent from results), `LLM_UNAVAILABLE` (query-selection call failed; no guess is made). If only phrasing fails, the deterministic computed answer is returned with `source: "local"`.

---

## Environment variables

All configuration is read from the environment (or a local `.env` that is git-ignored). Docker images contain no secrets. `.env.example` documents every value.

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` rejects the placeholder development JWT secret |
| `PORT` | `4000` | API HTTP + WebSocket port |
| `WEB_ORIGIN` | `http://localhost:5173,http://localhost:8080` | Comma-separated CORS origins |
| `LOG_LEVEL` | `info` | `debug \| info \| warn \| error \| silent` |
| `DATABASE_URL` | required | PostgreSQL connection string. Compose builds it from `POSTGRES_*` |
| `REDIS_URL` | `redis://localhost:6379` | Pub/sub, leader lock, chat rate limits |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `krikbuzz` / required in Compose / `krikbuzz` | Used by the `postgres` Compose service and its `DATABASE_URL` |
| `JWT_SECRET` | dev placeholder (min 16) | **Required strong secret in production** |
| `JWT_EXPIRES_IN` | `7d` | Token lifetime |
| `BCRYPT_ROUNDS` | `12` | 4–15 |
| `ADMIN_EMAIL` / `ADMIN_USERNAME` / `ADMIN_PASSWORD` | unset | When email + password are set, admin is seeded idempotently at boot and by `db:seed` |
| `SIMULATOR_ENABLED` | `true` | Each instance attempts leadership; only lock holder ticks |
| `SIM_TICK_MS` | `2500` | Ball cadence; also the break between loops |
| `SIM_LOCK_TTL_MS` | `3000` | Leader lock expiry |
| `SIM_LOCK_RENEW_MS` | `750` | Leader renewal interval, also follower retry cadence |
| `INSTANCE_ID` | generated `api-<8>` | Unique per instance; lock value and logs |
| `WS_HEARTBEAT_MS` | `15000` | Server ping heartbeat |
| `WS_MAX_BUFFERED_BYTES` | `524288` | Slow-client outbound buffer cap |
| `CHAT_RATE_LIMIT` | `5` | Messages allowed per user per window |
| `CHAT_RATE_WINDOW_MS` | `10000` | Sliding window |
| `LLM_PROVIDER` | `gemini` (schema), `local` in `.env.example` | `gemini \| groq \| local` |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | unset / `gemini-2.0-flash` | Gemini REST provider |
| `GROQ_API_KEY` / `GROQ_MODEL` | unset / `llama-3.1-8b-instant` | Groq OpenAI-compatible provider |
| `LLM_TIMEOUT_MS` | `4000` | Ask + summary requests |
| `COMMENTARY_TIMEOUT_MS` | `2500` | Per-ball commentary |
| `MODERATION_TIMEOUT_MS` | `2500` | Chat moderation |
| `VITE_API_BASE_URL` / `VITE_WS_URL` | empty (same origin) | Optional web build-time overrides |
| `LOAD_WS_URL`, `LOAD_CLIENTS`, `LOAD_BALLS`, `LOAD_TIMEOUT_MS`, `LOAD_TICK_MS`, `LOAD_MATCH_ID`, `LOAD_PG_PORT`, `LOAD_RECONNECT_CLIENTS`, `LOAD_RECONNECT_GAP_BALLS`, `LOAD_RECONNECT_TIMEOUT_MS` | see load test | Load-test and reconnect-check tunables only |
| `TEST_DATABASE_URL`, `KRIKBUZZ_SKIP_DB_PUSH`, `TEST_PG_PORT` | embedded PG | Test database overrides |
| `REDIS_TEST_URL` | unset | Enables optional real-Redis integration test |

---

## Design decisions and tradeoffs

- **Balls are the event log.** Scores and cards are never stored as mutable aggregate rows; a pure reducer derives them from `Ball` rows. This guarantees consistency between live events, snapshots, scorecards, queries, summaries and reconnect replay. The cost is deriving over all balls for a loop on each snapshot/tick, which is trivial for a 6-over demo; for a full 50-over match the reducer should be snapshotted at innings/loop boundaries.
- **Simulator single-writer by Redis lock, safety by DB lock.** Leader expiry allows failover; even if two instances briefly believe they are leaders, the per-match `pg_advisory_xact_lock` plus `(matchId, seq)` uniqueness serializes ticks, and prediction over locks use the same transaction advisory namespace so the first-ball cutoff is exact.
- **Deterministic outcomes.** The delivery generator is seeded from `matchId:loopNo:seq`, making tests repeatable and simulation replayable.
- **Loop-scoped predictions with a public-label boundary.** The public API speaks the exact contract buckets `"0-5"`, `"6-10"`, `"11+"` and takes `{innings, over, bucket}`; the server derives `loopNo` and maps to the internal `LOW/MID/HIGH` enum used by scoring and Prisma. `loopNo` remains part of every prediction unique key and the prediction window; `seq` alone is the replay cursor. Completed-loop picks cannot be overwritten by the next loop. The web API client maps labels back to the internal enum so UI components stay unchanged. Keeping legacy username/body/prediction-alias routes means old clients do not break while canonical contract responses stay exact.
- **Realtime abstraction.** Redis and memory backends implement the same tiny surface (pub/sub, expiring lock, sliding-window rate limit, health). Production uses Redis; tests and embedded load mode use memory without mocks of business logic.
- **Commentary is deliberately decoupled.** Simulator hooks are fire-and-forget after commit. Commentary rows are PENDING → READY/FAILED and replayed when ready, so LLM latency never enters the ball critical path.
- **LLM output is untrusted.** Selection is constrained to typed queries; phrasing/highlights/commentary are checked against the data's numeric tokens; moderation treats user text as data; all LLM calls have explicit timeouts and deterministic fallbacks.
- **One LLM service, swappable providers.** Gemini and Groq clients sit behind `LlmClientLike`; no feature imports a provider directly. Local mode returns `null` and exercises the same fallbacks.
- **Tailwind v4 + Vite 8.** Latest compatible Vite was chosen to match Vitest 4.1's hoisted Vite; Tailwind's Vite plugin handles CSS. Shared workspace exports raw TypeScript source so tsx/Vitest/Vite consume one copy without a build step.
- **Tokens and web UX.** JWT is stored client-side and sent as `Bearer`; the browser socket is always same-origin by default, with optional build-time base URLs for split hosting. Logged-out users get live data; auth modal opens only on an action that requires it.

---

## Walkthrough answers

### Reconnect: how does a reconnecting fan get every missed ball in order without duplicates?

1. The client opens `/ws?matchId=demo&since=<lastSeq>`, where `lastSeq` is the highest `seq` it processed before disconnecting.
2. The hub registers the socket in replaying mode **before** reading the database, so any live ball arriving through Redis during catch-up is buffered rather than delivered out of order.
3. The hub queries PostgreSQL for balls with `seq > since` in ascending `seq` order and sends each ball followed by its ready commentary. The same event builder is used as for live balls, so replayed events include the same top-level `ball`/`seq` fields.
4. Buffered live events are flushed in order. Any gap is filled from PostgreSQL, and `sentKeys`/sequence checks drop anything at or below `since` or already sent. Only then is `caught_up` sent with `{ replayedBalls, lastSeq, snapshot }`, and live streaming resumes.
5. Because every ball is committed to PostgreSQL before it is published, and `seq` is a never-resetting per-match sequence with a uniqueness constraint, the client ends up with exactly `since+1 … lastSeq` once each, in order. A reconnect can land on either API instance because replay comes from shared PostgreSQL, not instance memory. The load test drops 10 of 50 clients, lets balls continue, reconnects those 10 with `since`, and verifies zero missing, duplicate or out-of-order sequences.

### Grounding: how do we stop the LLM making things up?

Ask uses two separate calls. The first LLM call may **only choose one typed query** from a fixed registry and supply its arguments; it never answers or computes numbers. Code executes that query against the derived match state and owns every number. A second LLM call may only phrase the answer from that typed result. Before returning, every numeric token in the phrasing is checked against numbers present in the result; unsupported numbers cause a refusal (`UNGROUNDED`). Unknown queries or malformed selections are `UNANSWERABLE`, empty results are `NO_DATA`, and a failed selection call is `LLM_UNAVAILABLE` (no guessing). Refusals still return a top-level `answer` string. User text is treated as untrusted data; with no LLM key, deterministic local selection/phrasing is used. Commentary and innings summaries use the same numeric-grounding check and fall back to computed templates on failure, timeout, rate limit or ungrounded output.

### 100,000 concurrent fans: what breaks first?

The first bottleneck is WebSocket fan-out, not the simulator or PostgreSQL ball writes: one global Redis channel feeds every API instance, and each Node process serialises and writes each event to every local socket (file descriptors, TLS/TCP buffers, event loop, load-balancer connection limits). Prediction bursts at over boundaries contend on the per-over advisory lock next, followed by LLM quotas/cost, then Redis/Postgres operational limits and reconnect stampedes. The detailed failure order and mitigations are in [What breaks first at 100,000 concurrent fans](#what-breaks-first-at-100000-concurrent-fans).

---

## What breaks first at 100,000 concurrent fans

The current design is intentionally a small two-instance deployment for one demo match. At 100k connected WebSockets, the failure order is expected to be:

1. **The single global Redis channel + per-instance WebSocket fan-out (first).** Every ball, commentary line, prediction update and chat message is published once to `krikbuzz:match:demo:events` and delivered to every API instance, which then serialises and writes it to each local socket. At 100k clients, each instance holds ~50k sockets (file descriptors, TLS termination memory, kernel TCP buffers), and each chat message is fanned out to every one of those sockets. Node's single-threaded event loop, per-client `JSON.stringify` in `sendEnvelope`, and the load balancer's WebSocket connection limits/TCP memory will saturate before Postgres does. Chats/commentary multiply the fan-out rate. Mitigations: shard connections across many stateless WS gateway instances with sticky matching but non-sticky per message; subscribe each gateway only to relevant match channels; use a shared pre-serialized envelope (or compact binary frames) instead of per-client stringify; rate-limit and coalesce non-ball events; consider Redis Cluster/Streams or a dedicated fan-out tier; tune LB idle timeout/connection limits and enable proxy protocol/keepalive.
2. **Prediction write bursts at over boundaries.** Opening a pick window lands every fan on the same over; submitting picks takes the per-over Postgres advisory lock, then the first-ball tick also locks it and updates all open picks in groups. 100k submissions in a short window serialise on that lock and on Postgres connections (Prisma pool per instance), even though input is tiny. Mitigations: partition/queue per over, optimistic idempotent upserts with unique constraints, batch scoring off the tick path, or shard by match/over.
3. **LLM quotas, latency and cost.** Ask and chat moderation are per-user AI calls; at 100k fans the provider's rate limits and p95 timeouts hit first, then cost. The local blocklist / deterministic answer fallbacks and query-only selection protect correctness, but product-level AI features will degrade to fallback. Mitigations: provider quotas/keys pool, caching common questions, queuing commentary/summary separately, stricter per-user ask limits.
4. **Redis and Postgres operational limits.** Redis pub/sub has no persistence/backpressure for slow consumers; Redis single-thread CPU and network become hot with huge message rates. Postgres remains small for one match's ball log (one ball per 2.5 s), but chat storage, leaderboard queries and rate-limit write amplification grow; read replicas and chat retention/partitioning become necessary. Prisma/Node connection pools must be sized below managed Postgres limits.
5. **Reconnect stampedes after a deploy or network blip.** 100k clients reconnecting with `since` trigger 100k Postgres catch-up queries and snapshots at once. The replay buffer/dedup design preserves correctness, but DB and CPU spike. Mitigations: reconnect jitter (already full-jitter backoff, can increase base), cached snapshots in Redis, catch-up rate limiting/token buckets, connection draining during deploys.
6. **Not the simulator.** Only one leader ticks once per 2.5 s by design, so simulator CPU/DB write load is negligible; the lock's ~3 s failover window is an availability blip, not a scaling limit. Advisory locks and unique seq make failover safe.

Secondary items at that scale: bcrypt signup/login CPU (rate limit auth), JWT verification on every REST call (cache JWKS/secret, short-lived tokens), chat history queries and message table growth, nginx worker connections and upstream keepalive, and observability (currently structured logs and `/health`; no Prometheus metrics/tracing yet).

---

## Deployment

**Status: intentionally not deployed — the next step needs your target host and credentials.** No always-on host account, domain or credentials were provided, and Docker is not installed on this machine, so no public URL exists yet.

To continue, send me:

1. Your chosen target host (Render, Railway, Fly.io, a VPS with Docker Compose, or another platform) and account access/API token or a deployment method you will run.
2. Public domain name(s), preferred region, and desired instance count.
3. Admin email/username/password for the seeded admin, and optionally a Gemini or Groq API key (local fallback works without one).

**Reminder — the host must support all of these:**

- **Long-lived WebSocket upgrades** on `/ws` (not a request/response-only serverless function or short-timeout gateway): `Upgrade`/`Connection` headers, `proxy_read_timeout` up to hours, response buffering off, and sufficient connection limits.
- **Always-on processes** (two API replicas recommended). Both run the same image; Redis elects one simulator leader and the other can take over after the lock TTL. No cron trigger is needed for balls.
- **Managed PostgreSQL 16+** with persistent storage and **Redis 7+** with pub/sub and TTL key support (the leader lock uses a Lua compare-and-expire script). Redis is not just a cache here.
- **Secrets via environment variables**, TLS termination with HTTPS/WSS on one origin (or correct CORS `WEB_ORIGIN` plus separate HTTPS/WSS origins), health checks against `/health` (or exact `/api/health`), and a way to run a one-off release command/job for migrations and seed.
- **Outbound HTTPS** to the LLM provider if AI keys are configured; persistent logs are useful for confirming the single simulator leader.

### Step-by-step deployment after you provide a host

**Option A — Docker Compose on a VPS (recommended for full parity with this repo):**

1. Provision an Ubuntu/Debian VPS with Docker Engine + Compose v2, open ports 80/443 (keep Postgres/Redis bound to localhost or private network), and point your domain's DNS at it.
2. Clone the repository and create `.env` from `.env.example`:
   ```bash
   cp .env.example .env   # PowerShell: Copy-Item .env.example .env
   ```
   Set a strong `JWT_SECRET`, `POSTGRES_PASSWORD`, `ADMIN_PASSWORD`, `WEB_ORIGIN=https://your.domain`, and optionally `GEMINI_API_KEY`/`LLM_PROVIDER` or `GROQ_API_KEY`.
3. For public HTTPS/WSS, put Caddy or Traefik in front of the `web` service (port 8080) — it terminates TLS and proxies WebSocket upgrades with long timeouts. The included nginx config already sets `proxy_read_timeout 3600s`, `proxy_buffering off` and forwards `Upgrade`/`Connection` to `api1`/`api2`.
4. Start the stack:
   ```bash
   docker compose up -d --build
   ```
   The one-shot `migrate` service runs `prisma migrate deploy` + idempotent seed; `api1`/`api2` wait for it and both web/API healthchecks to pass.
5. Verify:
   ```bash
   docker compose ps
   docker compose logs migrate api1 api2 web
   curl https://your.domain/api/health          # {"status":"ok"}
   docker compose exec redis redis-cli get krikbuzz:lock:simulator:demo
   docker compose exec redis redis-cli pttl krikbuzz:lock:simulator:demo
   ```
   Exactly one API log should show the acquired leader lock; `pttl` should be positive and stay renewed. Open the site, confirm `/ws?matchId=demo` receives `ball` events every 2.5 s, predictions/chat/ask work, and restart one API container to confirm the other keeps serving WebSockets.

**Option B — Managed container PaaS (Render, Railway, Fly.io, etc.):**

1. Create managed PostgreSQL and Redis in the chosen region; copy their TLS connection URLs.
2. Build and push the API image from `Dockerfile.api`. Run one-off release commands using the same image/environment:
   ```bash
   sh -c "npm run db:migrate -w @krikbuzz/server && npm run db:seed -w @krikbuzz/server"
   ```
3. Create the API service from that image with **2 replicas**, health check `/health`, WebSocket support enabled and proxy read timeout ≥ 3600 s. Set all env vars from `.env.example` (`NODE_ENV=production`, strong `JWT_SECRET`, `DATABASE_URL`, `REDIS_URL`, `WEB_ORIGIN`, admin credentials, optional LLM keys). Do not set a fixed `INSTANCE_ID` shared by replicas; let each generate its own.
4. Build/deploy `Dockerfile.web` as the public web service. Preferred: proxy `/api`, `/health` and `/ws` to the API service on the same origin. If you host web and API separately, pass `VITE_API_BASE_URL`/`VITE_WS_URL` as build args (HTTPS/WSS) and add the public web origin to `WEB_ORIGIN`.
5. Watch the API logs for a single simulator leader, then verify `/api/health`, a live WebSocket, login/signup, predictions/chat/ask, reconnect and the leader lock as in Option A.

Once you provide the host and credentials, these are the exact steps I will run or tailor to that provider; no application code changes should be required beyond optional platform manifest files.

---

## Verification notes and known limitations

- **Contract alignment:** the official contract supplied for this task was audited and aligned in commit `4efd304`; the audit table is above and `apps/server/tests/contract/contract-alignment.contract.test.ts` covers every contract point. The web client keeps internal bucket enums and maps them to/from contract labels at the API boundary.
- **Docker runtime (must be verified on a machine with Docker):** the Docker CLI/daemon is not installed on the authoring machine, so `docker compose up --build` has **not** been executed. `docker-compose.yml` was parsed and structurally validated (six services, volumes, anchors, depends_on/health conditions, Dockerfile references) and the underlying build/migration/seed/DB flows were exercised independently, but container image builds, nginx proxying and container networking remain unverified until you run:
  - `Copy-Item .env.example .env` then set strong secrets, followed by `docker compose up --build`.
  - `docker compose ps` — `postgres`, `redis`, `api1`, `api2`, `web` healthy; `migrate` exited 0 after `prisma migrate deploy` + seed.
  - `curl http://localhost:8080/api/health` → exactly `{"status":"ok"}` and `curl http://localhost:8080/health` → healthy JSON.
  - `docker compose logs api1 api2` — only one instance logs the acquired simulator leader lock; `docker compose exec redis redis-cli get krikbuzz:lock:simulator:demo` and `... pttl ...` show one holder with a positive TTL.
  - Open `http://localhost:8080` in two browser sessions/proxies or run `LOAD_WS_URL=ws://localhost:8080/ws ... npm run test:load -w @krikbuzz/server` (PowerShell `$env:LOAD_WS_URL=...`) to confirm nginx `/ws` upgrade, cross-instance fan-out and reconnect; stop the leader (`docker compose stop api1` or `api2`) and confirm the survivor takes over within ~3 s with continuous `seq`.
- **Real Redis verification (passed):** `REDIS_TEST_URL=redis://127.0.0.1:6380 npx vitest run tests/integration/redis.test.ts` passed against a real local Redis instance: two server instances elected exactly one simulator leader, lock TTL renewed via Lua compare-and-expire, events published by one instance reached clients/instance two, and after the holder was fenced the survivor continued sequential `seq` without duplicates.
- **Load verification (passed):** 50 clients, embedded server/migrated PostgreSQL, fast 500 ms ticks. The ~3.2-minute soak (18,000 event samples) had p50 6 ms, p95 11 ms, p99 15 ms, max 30 ms; the latest 300-event smoke run had p95 23 ms; all well below the 1000 ms target. A drop/reconnect phase removes 10 clients, lets balls advance, reconnects with `since`, and verifies zero missing, duplicate or out-of-order `seq` plus `caught_up`; both runs passed. The script exits non-zero if p95 ≥ 1000 ms or any sequence/reconnect error occurs. Full JSON is in [Load test modes](#load-test-modes).
- **Public deployment:** pending a host/credentials; see [Deployment](#deployment).
- **AI provider calls:** no Gemini/Groq keys were available; provider request/response, timeout, 429/5xx mapping and fallbacks are tested with injected fake fetch/LLM clients, and local mode is exercised end-to-end.
- **Single match:** the domain, simulator and UI target the seeded `"demo"` match; the schema already keys balls/predictions/chat/summaries by `matchId` for future fixtures.
