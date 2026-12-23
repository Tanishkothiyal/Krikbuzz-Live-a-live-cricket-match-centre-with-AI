# Krikbuzz Live

A mobile-first, real-time cricket match centre with AI: live scoreboard, ball-by-ball commentary, over predictions, moderated fan chat, grounded "Ask the match" Q&A, and innings summaries.

## Completed work

### Match centre and simulation
- Seeded demo match `demo` (Hurricanes vs Strikers) with a deterministic ball-by-ball simulator producing wides, no-balls, byes, leg byes, wickets, strike rotation, targets and loop rollover.
- Simulator runs on a 2.5 s tick loop, writes each ball to PostgreSQL before publishing, and uses PostgreSQL advisory locks plus an optional Redis leader lock so only one instance simulates.
- All scores, scorecards, run rates, partnerships and over chips derive from stored `Ball` rows via a single shared scoring function.

### Realtime WebSocket delivery
- `/ws?matchId=<id>&since=<seq>` streams `snapshot`, `ball`, `commentary`, `prediction:update`, `chat:message`, `caught_up`, `pong` and `error` events.
- Reconnect with `since` replays missed balls from PostgreSQL in ascending `seq`, buffers live events during replay, absorbs gaps, deduplicates, then resumes live streaming.
- Heartbeats, slow-client buffer protection (close code `4008`), and exponential backoff with full jitter in the browser client.

### Authentication
- Signup and login with bcrypt password hashing and JWT Bearer sessions.
- Signup accepts `{email, password, name}`, ignores client-supplied roles and always creates `FAN` accounts.
- Admin is seeded idempotently from environment variables.

### Predictions and leaderboard
- Fans predict the next over's run bucket using the contract buckets `"0-5"`, `"6-10"`, `"11+"`.
- Server derives the current loop and over window; picks lock atomically on the first delivery of the over.
- Idempotent scoring (10 points exact bucket, 3 points adjacent, 0 miss), one pick per user/match/loop/innings/over, and canonical leaderboard endpoint.

### Moderated chat
- Chronological chat history and realtime broadcast.
- 5 messages per 10 seconds per user with HTTP `429` and `Retry-After`.
- AI moderation blocking abuse in English, Hindi and Hinglish with HTTP `422`, backed by a deterministic local blocklist fallback.

### AI features
- Swappable Gemini/Groq LLM client with a deterministic local fallback that works without API keys.
- Asynchronous per-ball commentary generated after the ball is committed, validated for length and numeric grounding, persisted and replayed for reconnects.
- "Ask the match" using typed, registered queries: code computes all numbers, the LLM only selects a query and phrases the grounded result, and ungrounded or unanswerable requests are refused with a top-level `answer`.
- Innings summaries with exactly three highlights, computed stats and numeric grounding, cached for completed innings.

### Web app
- React 19 + Vite 8 + Tailwind 4 interface with floodlit dark/light themes.
- Mobile bottom tabs (Live, Scorecard, Predict, Chat, Ask) and two-column desktop layout.
- Sticky score header, live feed, scorecard, prediction panel, chat panel, Ask panel, auth modal, loading/empty/error states and reduced-motion support.

### API contract alignment
- `GET /api/health` returns exactly `{"status":"ok"}`.
- Contract-compliant signup/login, `GET /api/matches`, ascending `GET /api/matches/:id/balls?since=`, root-level ball fields on WebSocket events, prediction bucket labels, canonical leaderboard, `{text}` chat body, top-level `answer`, and admin-only `POST /api/matches/:id/simulate`.

### Infrastructure and tooling
- Prisma schema, committed initial migration, migration runner and idempotent demo/admin seed.
- `RealtimeBackend` abstraction with Redis and in-memory implementations.
- Docker Compose definition containing PostgreSQL, Redis, migrate/seed job, two API replicas and nginx web proxy.
- `.env.example` documenting all supported environment variables.

## Verification completed

- Server test suite: 88 passed, 1 skipped by default (real-Redis integration test).
- Web test suite: 18 passed.
- `npm run typecheck` passed.
- `npm run build` passed (server bundle and web production build).
- Real-Redis integration test passed: single simulator leader, lock TTL renewal, cross-instance pub/sub delivery, and fenced failover continuing sequential `seq`.
- WebSocket load test passed with 50 clients and 360 balls per client (18,000 events received): p95 11 ms, max 30 ms, zero gaps, zero duplicates, zero client errors.
- Reconnect check passed: 10 clients dropped and reconnected with `since`; zero missing, duplicate or out-of-order sequences.

## Running deployments

- Frontend: https://krikbuzz-live-a-live-cricket-match.vercel.app
- Backend API: https://krikbuzz-live-a-live-cricket-match-dj07.onrender.com
- Backend PostgreSQL and Redis (Key Value) hosted on Render.
