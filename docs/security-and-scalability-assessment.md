# NiteOps v2 — Security and Scalability Assessment

**Date:** 2026-12-09
**Scope:** NiteOps only — backend API, database schema, frontend, CI. Not covered: the Windows monitoring agent, the NOOR ONE / AI work.
**Baseline:** commit `7777872` on `niteops-v2`. File and line references are to that commit (`git show 7777872:<path>`); paths are relative to `centralized-dashboard/backend/` unless they start with `centralized-dashboard/`.
**Revision note:** an earlier version of this report rated login hashing High and recommended adding a cap on concurrent logins. A cap already exists (`src/routes/auth.routes.js:13-33`). The finding is corrected and re-rated Medium (M1), and the finding numbers were renumbered.
**Not assessed:** the Team Lead / Team Member redesign that was in progress in the working tree (migration `019_team_roles.sql`, `src/utils/roles.js`, service edits). Section 7 says how to re-validate it.

## How to read the evidence labels

| Label | Meaning |
| --- | --- |
| **[Measured]** | Run during this assessment; output in Appendix B. |
| **[Verified]** | Established by reading the code or by running a DB-free check in this assessment. |
| **[Team-measured]** | Reported in the repo's own docs (`docs/backend-acceptance.md`); not reproduced here. |
| **[Estimated]** | Derived from assumptions stated in Section 6. A planning number, not a result. |

**Target assumed:** 50,000 registered accounts, about 5% online at once (2,500 concurrent). The brief did not say whether "50k" means registered or simultaneous. The answer changes by a factor of 20, so please confirm it with the client. Section 6 shows 5,000 and 50,000 concurrent as well.

---

## 1. Verdict

- **Code-level security is strong.** There is no SQL injection path, every route except three is authenticated, sessions are server-side and revocable, uploads are validated and scanned, downloads cannot execute in a browser, and secrets are not logged. Section 4 lists what was verified.
- **"Hard to break into" is not yet demonstrated end to end.** Nothing adversarial and nothing load-bound was run against a live system, because there is no database on this machine (Section 2). Everything below that is not marked [Measured] comes from reading code.
- **For 2,500 concurrent users the architecture is the right shape** (stateless API, shared Postgres state, workers that are safe on several nodes) **but one High finding and several Medium ones would hurt at that scale:**
  - **H1** — behind a load balancer with the shipped default, the whole platform shares one rate-limit bucket: 100 requests/s and 0.33 logins/s in total.
  - **M1** — login hashing runs on the Node thread (**[Measured]**: about 190 ms each, about 5 logins/s per process). The existing cap of 8 concurrent logins holds other requests to a stall of about 0.7 s, but login waves turn into `503`s, and the hourly session expiry (M2) repeats them.
- The load evidence the team has stops at **150 simulated users** [Team-measured]. The target is about 17× that.
- The fix list is short (about eight changes) and none needs a redesign.

## 2. What was and was not done

| Activity | Status | Result |
| --- | --- | --- |
| Review of authentication, sessions, CSRF, rate limits, passwords, uploads, downloads, error handling | Done | Section 3 and 4 |
| SQL-injection review of every dynamic query | Done | No injection path (Section 5) |
| Route authentication guard over the real router tree | Done — **new test** `tests/route-authentication-guard.js` | 53 routes, 3 public, all others authenticated and password-gated |
| Existing suites that need no database (password 6/6, token 8/8, user, ticket, lifecycle, attachment, storage) | Done locally | All pass. One further candidate, `test:attachment:storage:reliability`, needs a database |
| Login hashing benchmark | Done — **new** `tests/login-hashing-benchmark.js` | **[Measured]** M1 |
| Full integration suite (53 scripts) | **Not run here** — no PostgreSQL | CI passed all of them on `7777872` (run 48259033561), reported earlier in this work |
| Adversarial HTTP tests against a running server | **Done in CI** — `tests/ci-live/adversarial.js` via `.github/workflows/security-load.yml` | **[Measured]** 21 passed, 0 failed, 2 observations (Section 8.1) |
| Load tests | **Smoke profile done in CI** — `tests/ci-live/load.js`, same workflow | **[Measured]** all thresholds passed at 60 users; `standard`, spike, soak and failure profiles not run (Section 8.1) |
| Frontend dependency audit | Not done (declined) | Backend audit gate exists in CI |
| Infrastructure: TLS, WAF, S3 bucket policy, ClamAV deployment, database TLS, backups | Not assessable from the repo | Listed as open in `docs/backend-acceptance.md` §8 |
| Third-party penetration test | Not done | Recommended before go-live |

Dynamic testing was blocked locally, not skipped by choice: installing a Postgres binary was refused by the tool's safety policy and I did not work around it. The route chosen instead is a GitHub Actions workflow whose Postgres service supplies the database (Section 9). It has run once (smoke profile); the results are in Section 8.1.

---

## 3. Findings, most severe first

Effort: **S** under a day, **M** 1–3 days, **L** more.

### High

#### H1 — Rate limits key on the client IP; the shipped default makes the whole platform one client behind a proxy **[Verified]**

- **Where:** `src/app.js:34,44` (`TRUST_PROXY_HOPS`, default `0` → `trust proxy` off); `.env.example:23` and `.env.production.example:46` ship `0`; `docs/deployment-guide.md:59` only lists the variable name. Limits: `src/middleware/rate-limit.middleware.js:48` (6,000 requests per 60 s per IP), `:57,69` (300 logins per 15 min per IP; the setting only accepts 150–1,000).
- **Impact:** with any reverse proxy or load balancer in front and the default left at `0`, `req.ip` is the proxy's address for every user. Straight arithmetic from the constants:
  - The whole platform is capped at 6,000/60 = **100 requests/s**. At about 375 req/s (2,500 users [Estimated]) roughly 73% of requests would get `429`.
  - The whole platform is capped at 300/900 s = **0.33 logins/s** (1.1/s at the maximum setting). A 2,500-user login wave needs about 4.2/s, so about 92% of logins would be rejected.
  - Nothing warns about this at startup or at runtime.
- **Same cliff on a smaller scale, even when configured correctly:** a client organisation with 400 staff behind one office egress IP shares one 300-login bucket, so a morning login wave locks some of them out.
- **Fix:**
  1. At startup in production, log a loud warning when `TRUST_PROXY_HOPS=0`, and once per process when a request arrives with `X-Forwarded-For` while trust is off (a reliable sign of misconfiguration).
  2. Make the global limit configurable, and apply the IP-keyed limit only before authentication; authenticated traffic is already limited per user (`authenticatedLimiter`, 600/min).
  3. Key login throttling on IP **and** account, not IP alone (see M5).
  4. Add a worked example to `docs/deployment-guide.md` (for example "AWS ALB in front of the API → `TRUST_PROXY_HOPS=1`") and say what happens if it is wrong.
- **Effort:** S.

### Medium

#### M1 — Login hashing runs on the Node thread; the existing 8-login cap bounds the stall but turns login waves into 503s **[Measured]**

- **Where:** `src/utils/password.js:1,3,38` (pure-JavaScript `bcryptjs`, cost 12); `src/services/auth.service.js:10,14` (every attempt, including for accounts that do not exist, verifies against a real or dummy hash); `src/routes/auth.routes.js:13-33` (at most 8 logins in flight per process; the ninth gets `503 AUTH_BUSY` with `Retry-After: 3`).
- **Measured** (AMD Ryzen 9 8940HX, Node 26.13.1, `bcryptjs` 3.0.3). The 1–8 rows are reachable in production because of the cap; the 16 and 64 rows show what the cap prevents:

  | Concurrent logins in one process | Time for all | Throughput | Longest time another request would wait |
  | --- | --- | --- | --- |
  | 1 | 192 ms | 5.2 /s | 91 ms |
  | 4 | 755 ms | 5.3 /s | 352 ms |
  | **8 (the cap)** | **1,507 ms** | **5.3 /s** | **698 ms** |
  | 16 | 3.0 s | 5.3 /s | 1.4 s |
  | 64 | 12.1 s | 5.3 /s | 5.6 s |

  A single verification takes about 190 ms, and an unknown account costs the same (189 ms). While logins are in flight the process cannot run timers or I/O callbacks.
- **Impact:**
  - Throughput is about 5 logins/s per process however many are waiting. The existing cap keeps the worst-case stall for other users on that process at about **0.7 s** instead of seconds, which is a sound mitigation.
  - The price is login availability. 2,500 users logging in over ten minutes is about 4.2/s overall, which four processes absorb on average. A burst past 8 in flight on one process gets `503`s, and the login page then asks the user to retry by hand (`centralized-dashboard/src/pages/auth/LoginPage.jsx:66-67`; there is no automatic retry). The hourly session expiry (M2) repeats the wave.
  - **Retries cost quota [Verified by reading the code]:** both login limiters run before the cap (`auth.routes.js:66-68`) and count every request, including `503`s and successful logins (`rate-limit.middleware.js:68-75`: 300 per IP and 10 per account per 15 minutes, no `skipSuccessfulRequests`). A user told to retry `AUTH_BUSY` spends their per-account quota on rejected attempts, so about ten busy responses in 15 minutes become `429` for the rest of that window. Once the login page retries automatically (fix 2), this would happen without the user doing anything. The CI load run reports it directly as "users locked out by 429 while retrying".
  - An attacker can keep a process's 8 slots full and deny legitimate logins. Unknown identifiers cost the same 189 ms, each IP may attempt 300 logins per 15 minutes (0.33/s, about 6% of a process's hashing capacity), so roughly 16 IPs suffice [Estimated]. The per-account limit does not help against rotating identifiers. This is a login-availability problem, not a whole-process stall.
- **Fix:**
  1. Move hashing off the event loop: the native `bcrypt` module (same hash format, so no password resets), `argon2id`, or a small worker-thread pool. Then the cap can follow the core count and the stalls disappear. Native speed was **not** measured here; re-run `tests/login-hashing-benchmark.js` after the change.
  2. Make the login page retry automatically on `AUTH_BUSY`, honouring `Retry-After` with random jitter, **together with** not charging `AUTH_BUSY` rejections to the per-account and per-IP quotas (for example refund the count when the cap rejects, or check the cap first with a small per-IP allowance). Doing only the first half turns busy periods into lockouts.
  3. Keep the dummy-hash comparison (it prevents account enumeration by timing) and keep the cap.
- **Effort:** S–M.

#### M2 — Fixed one-hour sessions with no refresh cause an hourly login herd **[Verified]**

- **Where:** `src/utils/token.js:16` (`SESSION_DURATION_SECONDS = 3600`); no refresh or extend route exists (route matrix, Appendix A); the cookie expires with the token.
- **Impact:** everyone who logged in at shift start expires together an hour later, so each hour brings another login wave into the M1 bottleneck. Active users are also logged out mid-work every hour. With 2,500 concurrent users that is at least 2,500 logins per hour.
- **Fix:** sessions are already server-side and checked on every request, so this is a small change: an idle timeout (for example 30 minutes, extended by a throttled update at most once every few minutes) plus an absolute cap (for example 8–12 hours). Effort: M.

#### M3 — Expired and revoked sessions are never deleted **[Verified; growth Estimated]**

- **Where:** `src/services/auth.service.js:132` inserts, `:209,:408` mark `revoked_at`; no `DELETE FROM sessions` exists anywhere in `src`. `database/migrations/001_identity_and_licensing.sql:106` created `sessions_expiry_idx` but nothing uses it. Compare `cleanupRateLimits` (`src/services/rate-limit-store.service.js:90`), which does clean up.
- **Impact:** at about 45,000 sessions per day (30,000 active users × 1.5 sessions) that is about 16 million rows a year, roughly 7 GB with the four indexes [Estimated]. Lookups stay indexed, so this is storage, vacuum and backup cost, not a correctness bug.
- **Fix:** a worker like the existing rate-limit cleanup that deletes in batches of 5,000 with `FOR UPDATE SKIP LOCKED` where `expires_at` or `revoked_at` is older than 7 days. The runtime role already has `DELETE` (`018_runtime_role_grants.sql:22`) and nothing references `sessions(id)`. Effort: S.

#### M4 — Every API request makes two synchronous Postgres writes for rate limiting **[Verified; volume Estimated]**

- **Where:** `src/app.js:61-70` (global limiter on every `/api` request except health and ready), the per-user limiter after `authenticate`, `src/services/rate-limit-store.service.js:33-71` (one `INSERT … ON CONFLICT DO UPDATE` per hit on an ordinary logged table), `src/middleware/rate-limit.middleware.js:19` (`passOnStoreError: false`).
- **Impact:** a request costs at least three statements before any business logic (two limiter upserts and the session lookup). At about 375 req/s that is about 750 upserts/s, about 27 million a day, and about 2.7–5.4 GB of WAL a day [Estimated]. Users behind one address update the same row. If the database is slow, requests fail closed with a 500.
- **Fix, cheapest first:** make `api_rate_limits` `UNLOGGED` (the data is disposable) with `fillfactor = 70` and tighter autovacuum settings; set `passOnStoreError` per limiter (fail open for global and per-user, fail closed for login); later, move global and per-user counters to memory or Redis and keep Postgres for the login throttles. Effort: S, then M.

#### M5 — Anyone can lock a named account out, and failed logins leave no record **[Verified]**

- **Where:** `src/middleware/rate-limit.middleware.js:72-100` — the bucket is `account:<id>`, shared by all callers, 10 attempts per 15 minutes. `src/services/auth.service.js:156` writes an audit row for successful logins only; no failure or throttle event is written anywhere.
- **Impact:** ten bad attempts from one IP lock a chosen account (for example a Team Lead during an incident) out for 15 minutes. Neither that nor credential stuffing can be seen in the audit data. The schema already has `outcome IN ('success','failure','denied')` (`004_notifications_and_audit.sql`), so the support exists and is just not used.
- **Fix:** key lockout on account **and** IP, with a higher account-wide threshold that slows down or alerts instead of hard-blocking; write `login_failed` and `login_throttled` audit events; alert on bursts. Effort: M.

#### M6 — The audit trail can be altered by the application's own database role, and lacks source context **[Verified]**

- **Where:** `database/migrations/018_runtime_role_grants.sql:22` grants `SELECT, INSERT, UPDATE, DELETE` on all tables, including `audit_logs` and `ticket_history`; no trigger, rule or `REVOKE` makes them append-only (the migrations only protect attachment metadata and two other tables). Nothing writes `ip_address`, `user_agent` or `request_id` to `audit_logs` even though the columns exist.
- **Impact:** a compromised API process or an undiscovered injection could rewrite history, and audit rows cannot say where an action came from. The repo's own acceptance list already names "audit log tamper-resistance review" as open.
- **Fix:** `REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs, ticket_history FROM niteops_runtime` (retention by a separate privileged job), fill the three context columns from `req`, and ship audit rows to a store the API cannot modify. Effort: S for the revoke, M for the rest.

#### M7 — Capacity is unproven at the target scale **[Team-measured, Verified]**

- The documented load runs reached 150 simulated users: 50,986 read requests and 13,068 mixed requests in five minutes (about 44 req/s), no failures. The same document states that "sustained mixed-write performance remains unverified". The pool size of 10 is described as provisional.
- Section 6 is a model, not a measurement. Close this with the load profiles in Section 8.

### Low

| ID | Finding | Where | Fix |
| --- | --- | --- | --- |
| L1 | `/api/ready` is unauthenticated, exempt from the global limiter, runs an uncached `SELECT 1` on each call and reveals which dependency is down | `src/app.js:61-70, 97` | Cache the database probe 2–5 s; allow the endpoint only from the load balancer or with a shared header; keep detail in logs |
| L2 | Downloads load the whole file (up to 10 MiB) into memory with no concurrency cap, unlike uploads (4 per process). 100 concurrent downloads ≈ 1 GB | `src/routes/ticket.routes.js:113-117` | Stream from S3, cap concurrent downloads, or issue short-lived pre-signed URLs |
| L3 | CSV uploads may start cells with `=`, `+`, `-`, `@`; staff opening a client's CSV in Excel is the classic formula-injection route | `src/validators/attachment.validator.js:132,230` | Keep forced download (already done), add a UI warning for CSV, or neutralise leading characters on export |
| L4 | A valid JPEG with trailing bytes after `FFD9`, or a WebP whose declared RIFF length differs, is rejected — false rejections, not a security gap | `attachment.validator.js:190,205-207` | Relax to a bounded search for the end marker |
| L5 | A 500 logs only the error name and status, never the message or stack, so production faults are hard to diagnose | `src/app.js:173-177` | Log message and stack server-side only, with a secret scrubber and the request id |
| L6 | The single-page app is served with no security headers (no CSP, framing, referrer or permissions policy); helmet covers only the API. `SameSite=Strict` cookies already blunt clickjacking | `centralized-dashboard/vercel.json` | Add a `headers` block: CSP with `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`. Check what the host adds by default on the deployed domain |
| L7 | A login runs the user lookup twice (once for the limiter key, once to authenticate) | `rate-limit.middleware.js:88-100`, `auth.service.js:15-32` | Resolve once and pass it on |
| L8 | No multi-factor option; password policy is length only (12–72 bytes) with no breached-password check | `src/utils/password.js:5-24` | TOTP for Team Lead and Super Admin first; a common/breached-password check on set and reset |

---

## 3a. Fix status

| Finding | Status | What changed |
| --- | --- | --- |
| H1 | Mitigated | Startup warning (production) and a one-time warning on `X-Forwarded-For` while `TRUST_PROXY_HOPS=0`; `GLOBAL_IP_LIMIT` is configurable; deployment guide section 5.1 has the topology table. The IP limit is still applied before authentication as well as after; moving it to unauthenticated traffic only is not done. |
| M1 | Fixed in code, not yet measured | Hashing runs in a worker-thread pool (`src/utils/bcrypt-pool.js`, same bcrypt format, no password resets). The login cap now follows the pool size and is checked before the login limiters, so a `503 AUTH_BUSY` no longer uses up a user's attempts. The login page retries automatically with jitter. Native `bcrypt` was not adopted. Re-run `tests/login-hashing-benchmark.js` and the live load run to get new numbers. |
| M2 | Fixed | 30-minute idle timeout (`SESSION_IDLE_SECONDS`) and a 10-hour absolute cap (`SESSION_ABSOLUTE_SECONDS`); `sessions.last_seen_at` is refreshed at most every five minutes. |
| M3 | Fixed | The cleanup worker deletes sessions expired or revoked more than seven days ago, 5,000 at a time. |
| M4 | Partly fixed | `api_rate_limits` is `UNLOGGED` with `fillfactor 70` and tighter autovacuum (migration 020); the global and per-user limiters fail open, login throttles fail closed. Moving counters to memory or Redis is not done. |
| M5 | Mitigated | Login throttling is per account and source address (10 per 15 minutes) plus an account-wide ceiling of 100. Failed logins on real accounts write `user_login_failed` audit rows with address, agent and request id. Throttle events themselves are not audited. |
| M6 | Partly fixed | Login audit rows now fill `ip_address`, `user_agent` and `request_id`. The `REVOKE UPDATE, DELETE` on `audit_logs` and `ticket_history` is **not** done: many database tests clean up through the runtime role and would fail. It needs the test cleanup moved to the migration role first. |
| M7 | Open | Needs the load profiles in Section 8 run against a real deployment. |

### Low findings and follow-ups

| Finding | Status | What changed |
| --- | --- | --- |
| L1 | Fixed | `/api/ready` caches its answer for 3 s and no longer says which dependency failed (logged instead). |
| L2 | Resolved by design | Concurrent downloads per process are capped (`MAX_CONCURRENT_DOWNLOADS`, default 16), so memory is bounded at about 160 MiB. Files are deliberately read whole: the storage layer verifies size and SHA-256 before the first byte is sent, which streaming would give up. |
| L3 | Fixed | Downloads stay forced. CSV attachments are served with formula-looking cells (`=`, `+`, `-`, `@`, tab) prefixed with an apostrophe; plain negative numbers are untouched and the stored file is unchanged (`src/utils/csv-safe.js`). |
| L4 | Fixed | JPEG end marker is searched in a 512-byte tail; WebP tolerates up to 512 bytes of padding. |
| L5 | Fixed | 5xx logs include method, path, message and stack, with credential-shaped text masked (`src/utils/log-scrub.js`). |
| L6 | Fixed in the repo | `vercel.json` sets CSP (`frame-ancestors 'none'`), nosniff, framing, referrer, permissions and HSTS headers. Confirm on the deployed site. |
| L7 | Fixed | The rate limiter fetches the account once and the login handler reuses it, so a login does one user lookup. |
| L8 | Mostly fixed | Common, repeated and sequential passwords are refused. TOTP multi-factor login is available to every user and can be enforced per role (`MFA_REQUIRED_ROLES`). No breached-password service. |
| M6 | Fixed as an opt-in script | `database/hardening/append-only-audit.sql` revokes UPDATE/DELETE/TRUNCATE on the audit tables from the runtime role; run it once per production database (section 10.1 of the deployment guide). |

Still not done: moving rate-limit counters out of Postgres (needs Redis or similar infrastructure) and the load run for M7 (needs a production-sized deployment).

These changes were verified by DB-free tests, lint and a frontend build. Migration 020 and `tests/session-hardening-integration.js` first run in CI.

---

## 4. What is already strong (verified)

- **Authentication:** JWT pinned to HS256 with issuer and audience, 64-byte minimum secret (`src/utils/token.js`); tokens are stored only as SHA-256 hashes; every request re-checks a server-side session row, so revocation is immediate. Password change, status changes, licence suspension and organisation deactivation revoke sessions.
- **Passwords:** bcrypt cost 12, 12-character minimum, 72-byte maximum, dummy-hash verification so unknown accounts take as long as real ones. At most 8 logins run at once per process; the rest get `503 AUTH_BUSY` with `Retry-After` (`src/routes/auth.routes.js:13-33`).
- **Cookie:** `httpOnly`, `SameSite=Strict`, `Secure` in production. No token in browser storage; the frontend has no `innerHTML`, `dangerouslySetInnerHTML` or `eval`.
- **Default-deny routing:** 53 routes, only `GET /api/health`, `GET /api/ready`, `POST /api/auth/login` public; every other route has `authenticate` and the password-change gate (Appendix A; re-run `node tests/route-authentication-guard.js --matrix`).
- **Tenant isolation:** `requireOrganizationAccess` compares the path organisation to the user's; services scope every query by organisation; a client can read only their own profile (`src/services/user.service.js:634`).
- **CSRF and headers:** Origin/Referer/Sec-Fetch-Site check on `/api`, single-origin CORS, helmet, `Cache-Control: no-store` on sensitive routes, request ids on every response.
- **Input handling:** strict Zod schemas on request bodies; sort keys validated as enums **and** mapped through whitelists (Section 5).
- **Uploads:** extension allowlist, exact MIME match, magic-byte and structure checks, NFC normalisation, bidi-override and reserved-name rejection (`attachment.validator.js`); memory-bounded parser with 4 concurrent uploads, 25 MiB per batch and a 120 s deadline (`attachment-upload.middleware.js:7-8,99`); ClamAV scanning that refuses to start with the scanner disabled in production (`malware-scanner.service.js:44`).
- **Downloads:** always `Content-Disposition: attachment`, `application/octet-stream`, `nosniff`, `no-store` (`ticket.routes.js:113-116`).
- **Errors:** unknown errors return a generic 500 with a request id; the controllers that echo `error.message` do so only for a fixed list of known codes.
- **Database:** two roles (migrator owns schema, runtime is least-privilege, the app refuses to start with migration credentials), connect/statement/lock/idle-in-transaction timeouts (`src/config/database.js:107-137`), parameterised queries throughout.
- **Operations:** loopback bind by default, readiness checks for database, storage and scanner, graceful shutdown. All four background workers are safe on several API nodes: the SLA monitor and licence worker take an advisory lock (`sla-monitor.service.js:23`, `license-notification.worker.js:43`), the recovery worker and rate-limit cleanup use `SKIP LOCKED`.
- **Tests:** 75 test files, 53 wired into `npm test`, all green in CI on `7777872`; the seven DB-free suites above pass locally.

## 5. SQL-injection review

Every query that interpolates text into SQL was traced to its source. None takes request input.

| Fragment | Source | Reference |
| --- | --- | --- |
| `${sortColumn}`, `${sortDirection}` (users) | `USER_SORT_COLUMNS` allowlist; direction is a ternary to `ASC`/`DESC` | `src/services/user.service.js:302` |
| `${USER_UPDATE_COLUMNS[key]}` | Frozen three-key map | `user.service.js:751` |
| `${sortField}`, `${sortOrder}` (tickets) | `sortFields` map keyed by a Zod enum | `ticket.service.js:820,843`; `ticket.validator.js:145` |
| `t.${field}` | `field` iterates a literal array of `status`, `priority`, `impact` | `ticket.service.js:642` |
| `${where}`, `${scope}`, `${projection}`, `${direction}` | Built only from literal strings and `$n` placeholder numbers | `ticket.service.js` (attachment and history listings) |
| search `LIKE` | Value is a bound parameter; `%`, `_`, `!` escaped, `ESCAPE '!'` | `ticket.service.js:615-623` |
| `${sortColumn}` (organisations) | Allowlist | `organization.service.js:255`; Zod enum in the validator |
| `${field} = $n` (organisation update) | `field` from a literal four-item array filtered with `Object.hasOwn` | `organization.service.js:581` |
| `${where}`, `${orgWhere}`, `${condition}` | Literal strings and placeholder numbers | `dashboard.service.js`, `license.service.js`, `notification.service.js` |

The pattern is safe but hand-maintained. As new code arrives (including the role redesign), a reviewer or lint rule should flag any new `${…}` inside a query string that is not one of the above.

---

## 6. Capacity model

**This section is an estimate.** The only measured inputs are M1 and the team's 150-user run. Everything else follows from the assumptions below; replace them with measurements (Section 8).

**Assumptions**

| # | Assumption | Value |
| --- | --- | --- |
| A1 | Share of registered users online at once | 5% (also 10% and 100%) |
| A2 | Average requests per online user | 0.15 /s (includes the 60 s notification poll; hidden tabs do not poll, `centralized-dashboard/src/layouts/DashboardLayout.jsx:87,103`) |
| A3 | Peak factor over the average | 3× |
| A4 | Database statements per request | 6 (3 fixed: two limiter upserts and the session lookup; about 3 for the work, more for the transaction-wrapped services) |
| A5 | Database connection held per request | 10 ms on average |
| A6 | One Node process sustains | 400 light requests/s (unmeasured planning figure) |

**Results**

| | 2,500 online | 5,000 online | 50,000 online |
| --- | --- | --- | --- |
| Requests/s (average → peak) | 375 → 1,125 | 750 → 2,250 | 7,500 → 22,500 |
| Database statements/s (average → peak) | 2,250 → 6,750 | 4,500 → 13,500 | 45,000 → 135,000 |
| …of which rate-limit upserts/s | 750 → 2,250 | 1,500 → 4,500 | 15,000 → 45,000 |
| Busy DB connections (average → peak) | 4 → 11 | 8 → 23 | 75 → 225 |
| API processes at A6 (peak, before a spare) | 3 | 6 | 57 |
| Notification-poll requests/s | 42 | 83 | 833 |

**Reading it**

- **2,500 online:** a single Postgres primary and about **4 API processes** (3 plus one spare) behind a load balancer, pool of 10 each, is the right order of magnitude. Peak statement volume (about 6,750/s) is workable but not generous, and a third of it is rate-limit bookkeeping (M4). This holds only after H1 is fixed, and is more comfortable once M1 is.
- **First wall without changes:** Postgres statement and write throughput, estimated at roughly 4,000–6,000 concurrent users. Moving the two limiter writes out of Postgres removes about a third of the statements and moves that wall out.
- **Logins at shift start:** 2,500 in ten minutes is about 4.2/s against a measured 5.3/s per process on a fast CPU (M1), plus the hourly repeat (M2).
- **50,000 simultaneous is not a target this design supports.** It would need about 20–60 API processes, a connection pooler, rate limiting outside Postgres, read replicas for the dashboard queries, push or long-poll for notifications, and a different login path. If the client really means 50,000 at once, that is a separate project.
- **Other limits that are not the bottleneck:** the SLA monitor handles 200 events/min cluster-wide (`src/config/sla.config.js:34-35`); upload (4 per process) and scan (4 per process) caps return `503` with a retry hint under bursts and are protective by design; the front end is static and scales through a CDN.

**Recommended topology for the 2,500 target:** at least 4 API processes (one per core, not one process) across 2 hosts, a managed PostgreSQL with failover and point-in-time recovery, S3 and ClamAV as already designed, and the load balancer's hop count configured (H1).

---

## 7. Re-validating after the Team Lead / Team Member redesign

The authorization model is changing, and the route matrix cannot prove the part that matters most: whether a Team Member is limited to **their own assigned tickets**. That is decided in the service layer and needs dynamic tests.

**Where role logic lives today** (commit `7777872`): about 150 lines that name a role across 20 backend files, the largest being `ticket.service.js` (44), `user.service.js` (20), `notification.service.js` (10), `dashboard.service.js` (10), `ticket.routes.js` (10); 12 frontend files; and in the database: `users_role_check` and `valid_role_organization` (`001_identity_and_licensing.sql:21,30-32`), the partial unique index `one_administrator_per_organization` (`:45`), and trigger functions that reference roles in `006_ticket_security_hardening.sql` and `007_message_notifications.sql`. `authorizeRoles` throws at startup for an unknown role (`role.middleware.js:2`), so a missed role fails loudly.

**Checklist**

1. Run `node tests/route-authentication-guard.js --matrix` and diff against Appendix A. Any route that became less restricted than intended is visible there. Against the working tree during this assessment it showed exactly the expected additions: `team_member` on notifications, `/api/users/me`, `/api/users/:id`, ticket status, resolve, messages, attachments and internal notes; plus `GET /api/dashboard/team` and `POST /api/users/organization/:organizationId/team-members`.
2. Dynamic cases (need a database; add to the adversarial suite in Section 8):

   | Case | Expected |
   | --- | --- |
   | Team Member lists tickets | Only tickets assigned to them |
   | Team Member opens a ticket by id that is assigned to another member | 404 or 403, no data |
   | Team Member opens an unassigned ticket by id | 404 or 403 |
   | Team Member changes status, resolves, messages, uploads or adds an internal note on a ticket not assigned to them | Rejected, nothing written |
   | Team Member calls assign / reassign, user directory, create/disable user, SLA policy, licence, organisation endpoints | 403 |
   | Team Member reads another user by id; `GET /api/users` | 403 (self only for `/:id`) |
   | Team Member's dashboard and notifications | Contain nothing from tickets assigned to others |
   | Team Member after being unassigned or reassigned mid-session | Loses access to that ticket at the next request |
   | Team Lead acts on a ticket in another organisation | 403/404 |
   | Team Lead assigns to a user in another organisation, or to a client | Rejected by the service and by the database trigger |
| Team Lead assigns to a disabled user | Rejected by the service (it requires an active assignee). The trigger checks role and organisation only, as it did before the redesign |
   | Status moves out of order (for example Assigned → Completed) | Rejected by the lifecycle rules |
   | Direct SQL as the runtime role inserts a message or history row as a Team Member for a ticket not theirs | Rejected by the database trigger |
   | Disabled, suspended-licence or inactive-organisation Team Member | Cannot log in; existing sessions revoked |
   | A token for a role that no longer exists, or a role changed after login | Next request reflects the new role |

3. Confirm `one_administrator_per_organization` still matches the intended number of Team Leads per team. *(Checked: migration 019 leaves the index from `001_identity_and_licensing.sql:45` untouched, so each team has exactly one Team Lead.)*
4. Confirm the single login page returns the role and that routing after login is decided from the server's answer, not from anything the client can edit.
5. Re-run the whole `npm test` and this assessment's DB-free checks.

**Result against the finished work** (commit `662c21e` on `feature/team-roles`: `src/utils/roles.js` and `database/migrations/019_team_roles.sql`). Static review only; nothing here was run against a database.

| Item | Result |
| --- | --- |
| Route guard (`tests/route-authentication-guard.js`) | Passes: 55 routes (53 at the baseline plus `GET /api/dashboard/team` and `POST /api/users/organization/:organizationId/team-members`), 3 public, all others password-gated, no gate admits an unknown role |
| Matrix diff | Only the expected additions. Team Members reach notifications, `/api/users/me`, `/api/users/:id` (own profile only, `getUserDetails`), ticket status, resolve, messages, attachments and internal notes. They cannot create tickets, assign, close or reopen, or reach the user directory, licences, SLA, organisations or the ticket-by-organisation list |
| Default-deny | `roles.js` is default-deny: `ticketAccessCondition` throws for an unknown role, `actorOwnsTicket` returns false, and `authorizeRoles` still throws at startup for an unknown role |
| Team Member scope | One SQL condition (`assigned_to = actor`) is used for reads, and `actorOwnsTicket` is its in-memory twin for rows locked inside a transaction. The database also enforces it on INSERT of messages, history and attachments through `validate_ticket_actor`, so a service-layer mistake cannot write another member's ticket |
| Assignment | The trigger now admits Team Lead or Team Member of the same organisation; the service additionally requires an active assignee. A client, another organisation's user or an unknown role is rejected by the trigger |
| Internal notes | The notification trigger admits only active super admin, Team Lead or Team Member of the organisation, so a client cannot receive one |
| Design note | The assignment rule is enforced on INSERT only, by design (so scanning and recovery workers keep working after a reassignment). Reassigning away from a Team Member therefore stops their reads and writes through the service, but already-written rows stay theirs. That is correct; just be aware the database does not re-check on UPDATE |
| Still needs a database | T6 in the live suite covers list/read/status/reply/note scope and the forbidden endpoints for a Team Member. Not yet covered: reassignment mid-session, direct-SQL trigger cases, disabled or suspended Team Members, role-changed-after-login, and Team Member dashboard and notification leakage |

No new finding came out of the redesign. The one gap relative to what I expected is that the assignment trigger does not check account status; the service does, and the baseline trigger did not either, so this is unchanged rather than new.

---

## 8. Dynamic test plan

### 8.1 What the new workflow runs

`.github/workflows/security-load.yml` has two jobs. `route-guard` needs no database and is a hard failure. `live` runs on pull requests that touch the backend (`smoke` profile; it reports but does not fail the PR while the suite is new), on manual dispatch (your choice of profile), and weekly (Mondays 03:23 UTC, `standard` profile): it migrates a PostgreSQL 16 service, seeds fixtures (`tests/ci-live/seed.js`: two organisations with Team Leads and clients, Team Members when the schema supports them, plus 100 organisations × 500 clients = 50,000 users with default SLA policies), starts the real `src/server.js` with `TRUST_PROXY_HOPS=1`, and runs:

| Script | Checks | Failure policy |
| --- | --- | --- |
| `adversarial.js` | **A1–A5** no-session rejection on 9 routes, 8 bad-token forms (garbage, tampered, alg `none`, unknown session, foreign secret, wrong audience, wrong issuer, expired), logout revokes, password change revokes all sessions and the old password, no account enumeration. **C1–C3** foreign/cross-site `Origin`, `Referer` and fetch metadata, CORS. **T1–T6** cross-organisation access on 4 route families and creating a client or a team member in another organisation, cross-tenant ticket read/reply/status, same-organisation client isolation, 10 staff-only endpoints (including team-member creation) refused to a client, internal notes never visible to a client, Team Member limited to assigned tickets (skipped until the role exists). **I1–I3** unknown fields, malformed JSON, wrong content type, 1.3 MB body, injection-shaped query parameters (including a `pg_sleep` payload), no stack traces, request id on errors. **R1–R4** account lockout (observation, finding M5), per-IP login limit and `429` shape, spoofed `X-Forwarded-For`, 24 simultaneous logins against the cap (observation, finding M1). **U1–U2** valid upload; double extension, content/extension mismatch, MIME mismatch, path-like name, 6 files, over 10 MiB, JSON instead of multipart, other organisation; download is forced-attachment, `octet-stream`, `nosniff`, byte-identical, tenant-scoped | Each check is independent. `FAIL` = an assertion failed; `ERROR` = something unexpected (usually a contract mismatch in the script). Either makes the job red. `INFO` is an observation that completed: R1 and R4 record known findings and go red only if the server answers something unexpected. |
| `load.js` | A 40-user login storm, the rest logging in at 3/s, then steady mixed load (40% list, 15% dashboard, 15% unread count, 10% detail, 12% create, 8% reply) at an exponential think time. Probes `/api/health` every 100 ms for event-loop stall. Samples server CPU and memory (Linux), `api_rate_limits` and `sessions` writes, dead tuples and WAL volume per request | Report only by default. With `enforce` on, a breach of any of: every user signs in; error rate under 0.5%; no `429` in steady state; read p95 under 500 ms; write p95 under 1 s; health-probe p99 under 500 ms, fails the job. |

Profiles: `smoke` = 60 users for 30 s (manual default); `standard` = 300 users for 120 s (weekly). The storm is deliberately bounded: the login limiters also count `503 AUTH_BUSY` retries (finding M1), so a 300-user storm would lock most users out with `429` and leave nothing to measure. That lock-out is reported as its own line.

**What this does not cover.** Spike (3×), soak (8 h) and failure (kill a node, restart the database, stop ClamAV) profiles. 2,500 or more concurrent users: a shared two-core runner running the server, the database and the load generator together cannot produce credible absolute capacity, so use the numbers to compare runs. Slow-loris and concurrent uploads past the cap. Session revocation across tabs. Of the Section 7 cases: only the first rows of the Team Member table are exercised (T6); not covered are reassignment mid-session, the database-trigger cases written as direct SQL, disabled/suspended Team Members, role-changed-after-login, and Team Member dashboard and notification leakage.

**First real run** (workflow run 48267852739 on commit `bd8e40b`, whose tree is identical to the current head; `smoke` profile, GitHub-hosted runner, PostgreSQL 16, migrations 001–019, 50,134 users, 102 organisations). Every step succeeded.

- **Adversarial: 21 passed, 0 failed, 0 errors, 2 observations, 0 skipped.** T6 ran because the seed detected `team_member` support. The server log shows only the two expected error events (the malformed-JSON `400` and the oversized-body `413`). Cross-organisation and cross-client isolation, token and session handling, CSRF, input hardening, rate-limit shape and upload/download controls all behaved as the code reading predicted. That is evidence for these controls on this build, not proof that no hole exists: the suite tests what it names.
- **R1 and R4 confirm two findings on a live server.** R1: the 11th attempt on a named account returned `429`, and the owner's correct password then also returned `429` (M5). R4: 24 simultaneous logins gave exactly 8 `200` and 16 `503 AUTH_BUSY`, and the server stayed healthy (M1's cap). R2: the per-IP login limit engaged at attempt 151 (configured 150).
- **Load (60 users, 37 s steady): all six thresholds passed, 0 errors.** Reads p95 15 ms, writes p95 492 ms, health-probe p99 6 ms. 1,228 requests at 33 req/s. This is a light load; it validates the harness and the fixtures, and says nothing about 2,500 users.
- **Login storm (40 users at once):** 32 of 40 got `503` on the first attempt, all signed in after 13.4 s (about 3 logins/s on the runner, against 5.3/s measured on the faster development CPU). The health probe waited up to 1.5 s during the storm (p95 713 ms), the same event-loop stall M1 predicts, about twice the 0.7 s measured locally. The server process peaked at 102% of one core. Nobody was locked out by `429` at this storm size.
- **Rate-limit cost (M4):** 2,344 updates and 65 inserts on `api_rate_limits` for 1,228 requests, about 2 writes per request as predicted, with 369 dead tuples left behind within 37 s.
- **WAL:** 2.7 MB over the steady phase, about 2.2 KB per request across all writes. Extrapolated naively to 375 req/s that is tens of GB a day, far above M4's 2.7–5.4 GB estimate, but this figure covers everything (ticket, history and notification writes) and includes full-page images on a fresh, tiny database. Do not rely on either number; measure the rate-limit share on staging.
- **One artefact in my own script:** `create ticket` p95 was 504 ms against a p50 of 13.5 ms. Every user creates a ticket at the same instant at the start of the steady phase (60 concurrent creates against a pool of 10), which probably explains the tail; it is not steady-state behaviour. Not yet confirmed.
- **Fixed after the run:** the "sessions inserted" figure counted only the steady phase (3 for 60 logins) because the baseline snapshot was taken after the logins. It is now taken before them.

**Standard profile on the hardened code** (workflow runs 48323499216 and 48325611071, 300 users, 120 s steady, GitHub runner). Both succeeded with 21/21 adversarial checks passing. Run 2 (thresholds enforced): 17,823 requests at 135 req/s, 0 errors, 0 `429`, all 300 users signed in; reads p95 57 ms, steady writes p95 101 ms, health-probe p99 10 ms. Run 1 warned on write p95 (1,021 ms) because the opening burst was counted with steady writes; once separated, steady `create ticket` p95 is 86 ms. **The opening burst is a real spike result:** 300 users creating a ticket at the same instant took p50 1.8 s and p95 2.4 s each, queueing behind the pool of 10 database connections. That is acceptable for a one-off burst but is the first thing to watch (and tune `DB_POOL_MAX`) on staging. The login storm no longer stalls the event loop (probe max 139 ms in run 1, against 1.5 s before the hardening). These are runner numbers for comparison, not capacity.

What a pass here does not show: the `smoke` profile is a tenth or less of the intended load; `standard`, spike, soak and failure runs have not been done; CI numbers come from a shared runner and are for comparison between runs only.

### 8.2 The full plan

**A. Existing suite.** `npm test` in full, plus the isolated client-permission test (the recipe is the CI step).

**B. Adversarial HTTP suite** (new; extend `tests/rbac-security.js` conventions): expired, tampered, wrong-issuer and alg-`none` tokens; replay after logout and after password change; session revocation across tabs; CSRF with missing and foreign `Origin`; cross-tenant IDOR on every `:id` route for each role; mass assignment (unknown fields are rejected by strict schemas); upload abuse (polyglots, double extensions, mismatched MIME, oversize, slow-loris, 6th file, concurrent uploads past the cap); rate-limit behaviour (per-account lockout, proxy header spoofing with the configured hop count, `429` shape); error shape for malformed JSON and oversized bodies; the Section 7 role cases.

**C. Load profiles** (against a production-like environment, with 50,000 users, about 100 organisations and a few hundred thousand tickets loaded so index behaviour is realistic):

| Profile | Shape | Pass criteria (proposed) |
| --- | --- | --- |
| Login storm | 2,500 logins over 10 min, then the hourly repeat | Under 1% of first attempts get `503 AUTH_BUSY` and none after one retry; other requests' p95 under 500 ms during the storm |
| Steady mixed | 2,500 users at 0.15 req/s for 60 min, 70/25/5 read/write/upload | p95 under 500 ms reads and 1 s writes; error rate under 0.1% |
| Spike | 3× for 5 min | No collapse; recovery within 60 s of the spike ending |
| Soak | Steady for 8 h | No growth in memory, connections or table bloat; autovacuum keeps up |
| Failure | Kill a node, restart the database, stop ClamAV | Graceful degradation, no data loss, accurate readiness |

Also record event-loop lag (p99 under 100 ms), pool wait time, database CPU (under 70%), WAL volume and `api_rate_limits` / `sessions` bloat. A CI runner is too small to produce credible absolute numbers at this scale; use it for functional and relative checks and use a staging environment for capacity.

---

## 9. Decision taken and what remains

Dynamic testing needs a PostgreSQL. Option **(b)**, a GitHub Actions workflow with a Postgres service, was chosen and is written (Section 8.1). The files in Appendix C were committed to `feature/team-roles` and pushed, so the workflow runs on pull request 1. To run it by hand, use Actions → *Security and load checks* → *Run workflow*; GitHub offers that button only once the workflow file is on the default branch (`main`), and the weekly `schedule` trigger likewise starts only from there. On pull requests the `live` job has `continue-on-error`, so a red step does not fail the PR; read the job summary, and delete that line once a few runs are green to make it a gate.

Still open:

- **(a)** A local PostgreSQL would let the same scripts run on a developer machine (the workflow's steps are the recipe) but needs approval to install.
- **(c)** A reachable staging PostgreSQL and environment is the only route to credible capacity numbers at 2,500 and above, and to the spike, soak and failure profiles.

Until one of those happens, the capacity figures in Section 6 remain estimates.

---

## Appendix A — Route matrix at `7777872` (before the role redesign)

Produced by `node tests/route-authentication-guard.js --matrix`. "Route-level access" shows which roles pass the route's `authorizeRoles` gates; routes marked service-level rely on checks inside the service.

| Route | Route-level access |
| --- | --- |
| GET /api/auth/me | any authenticated role (service-level checks) |
| GET /api/dashboard/organizations | any authenticated role (service-level checks) |
| GET /api/dashboard/performance | any authenticated role (service-level checks) |
| GET /api/dashboard/sla | any authenticated role (service-level checks) |
| GET /api/dashboard/summary | any authenticated role (service-level checks) |
| GET /api/dashboard/trends | any authenticated role (service-level checks) |
| GET /api/health | public |
| GET /api/licenses/:organizationId | super_admin, administrator |
| GET /api/licenses/:organizationId/history | super_admin |
| GET /api/notifications | super_admin, administrator, client |
| GET /api/notifications/unread-count | super_admin, administrator, client |
| GET /api/organizations | super_admin |
| GET /api/organizations/:id | super_admin |
| GET /api/organizations/summary | super_admin |
| GET /api/ready | public |
| GET /api/sla/:organizationId/policies | super_admin, administrator |
| GET /api/tickets | any authenticated role (service-level checks) |
| GET /api/tickets/:id | any authenticated role (service-level checks) |
| GET /api/tickets/:id/attachments | any authenticated role (service-level checks) |
| GET /api/tickets/:id/attachments/:attachmentId/download | any authenticated role (service-level checks) |
| GET /api/tickets/:id/history | any authenticated role (service-level checks) |
| GET /api/tickets/:id/messages | any authenticated role (service-level checks) |
| GET /api/tickets/organization/:organizationId | super_admin, administrator |
| GET /api/users | super_admin, administrator |
| GET /api/users/:id | super_admin, administrator, client |
| GET /api/users/me | super_admin, administrator, client |
| GET /api/users/organization/:organizationId | super_admin, administrator |
| PATCH /api/licenses/:organizationId/reactivate | super_admin |
| PATCH /api/licenses/:organizationId/renew | super_admin |
| PATCH /api/licenses/:organizationId/suspend | super_admin |
| PATCH /api/licenses/:organizationId/user-limit | super_admin |
| PATCH /api/notifications/:id/read | super_admin, administrator, client |
| PATCH /api/notifications/read-all | super_admin, administrator, client |
| PATCH /api/organizations/:id | super_admin |
| PATCH /api/tickets/:id | administrator |
| PATCH /api/tickets/:id/assign | administrator |
| PATCH /api/tickets/:id/status | administrator |
| PATCH /api/users/:id | super_admin, administrator |
| PATCH /api/users/:id/reset-password | super_admin, administrator |
| PATCH /api/users/:id/status | super_admin, administrator |
| POST /api/auth/change-password | any authenticated role (service-level checks) |
| POST /api/auth/login | public |
| POST /api/auth/logout | any authenticated role (service-level checks) |
| POST /api/organizations | super_admin |
| POST /api/tickets | administrator, client |
| POST /api/tickets/:id/attachments | administrator, client |
| POST /api/tickets/:id/close | administrator, client |
| POST /api/tickets/:id/internal-notes | administrator |
| POST /api/tickets/:id/messages | administrator, client |
| POST /api/tickets/:id/reopen | administrator, client |
| POST /api/tickets/:id/resolve | administrator |
| POST /api/users/organization/:organizationId | administrator |
| PUT /api/sla/:organizationId/policies/:priority | super_admin, administrator |

## Appendix B — Measurements

`node tests/login-hashing-benchmark.js` (AMD Ryzen 9 8940HX, 32 logical cores, Node v26.13.1, `bcryptjs` 3.0.3, cost 12):

```
{"test":"sequential verification","n":8,"minMs":189,"medianMs":195,"maxMs":195}
{"test":"1 concurrent verifications","totalMs":192,"verificationsPerSecond":5.2,"eventLoopDelayP99Ms":91,"eventLoopDelayMaxMs":91,"bystanderTicksCompleted":1,"bystanderMaxWaitMs":91}
{"test":"4 concurrent verifications","totalMs":755,"verificationsPerSecond":5.3,"eventLoopDelayP99Ms":352,"eventLoopDelayMaxMs":352,"bystanderTicksCompleted":1,"bystanderMaxWaitMs":352}
{"test":"8 concurrent verifications","totalMs":1507,"verificationsPerSecond":5.31,"eventLoopDelayP99Ms":698,"eventLoopDelayMaxMs":698,"bystanderTicksCompleted":1,"bystanderMaxWaitMs":698}
{"test":"16 concurrent verifications","totalMs":3019,"verificationsPerSecond":5.3,"eventLoopDelayP99Ms":1404,"eventLoopDelayMaxMs":1404,"bystanderTicksCompleted":1,"bystanderMaxWaitMs":1403}
{"test":"64 concurrent verifications","totalMs":12091,"verificationsPerSecond":5.29,"eventLoopDelayP99Ms":5625,"eventLoopDelayMaxMs":5625,"bystanderTicksCompleted":2,"bystanderMaxWaitMs":5623}
{"test":"attempt for an unknown account (dummy hash)","ms":189}
```

An earlier run calling `bcryptjs` directly gave a 188 ms median and 5.3 verifications/s, matching. Production CPUs differ; re-run on the deployment hardware.

DB-free suites run locally with placeholder environment values: `test:password` 6/6, `test:token` 8/8, `test:user`, `test:ticket`, `test:ticket:lifecycle`, `test:attachment`, `test:storage` — all exit 0. `test:attachment:storage:reliability` exits 1 with "Local development database required".

## Appendix C — Files added by this assessment

- `docs/security-and-scalability-assessment.md` — this report.
- `centralized-dashboard/backend/tests/route-authentication-guard.js` — DB-free; fails if a route becomes public, loses the password-change gate, a gate admits an unknown role, or a new router is mounted without being classified. Register it with `"test:route-guard": "node tests/route-authentication-guard.js"` in `package.json` to include it in `npm test` (not done here to avoid colliding with other edits to that file).
- `centralized-dashboard/backend/tests/login-hashing-benchmark.js` — benchmark for M1; deliberately not a `test:*` script.
- `.github/workflows/security-load.yml` — the `route-guard` and `live` jobs (Section 8.1).
- `centralized-dashboard/backend/tests/ci-live/common.js` — HTTP client (sets `Origin`, `X-Forwarded-For` freely), server launcher, reporter, PNG builder.
- `centralized-dashboard/backend/tests/ci-live/seed.js` — fixtures; refuses to run twice; run it only against a throwaway database.
- `centralized-dashboard/backend/tests/ci-live/adversarial.js`, `.../load.js` — the checks. None is a `test:*` script, so `npm test` does not run them.
- `centralized-dashboard/backend/.gitignore` — one line added for the scripts' output folder `ci-live-results/`.

To run the live scripts on a machine that has a migrated PostgreSQL and the runtime role, set the same environment as the workflow's `live` job, plus `CI_LIVE_PASSWORD` (any value of 12 or more characters; the scripts have no default, and the workflow generates one per run so no credential is stored in the repository), then run `node tests/ci-live/seed.js`, `node tests/ci-live/adversarial.js` and `node tests/ci-live/load.js` from `centralized-dashboard/backend`. Use a database you can throw away.

No backend source, migration or frontend file was changed.
