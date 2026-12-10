# NiteOps v2 — Go-live checklist

Use this with `centralized-dashboard/backend/docs/deployment-guide.md` (settings and
topology), `database-backup-recovery.md` (backups) and
`docs/security-and-scalability-assessment.md` (findings and test evidence).

**Latest evidence:** a 300-user `standard` load run on a GitHub runner passed all thresholds with 0 errors, and the 300-user opening burst of ticket creates took about 2 s each (see the assessment, section 8.1). Still no staging or production run.

**Status when this was written** (`niteops-v2` at `d88fde1`): CI is green, and a live check against a real
PostgreSQL passed (21 adversarial checks, a 60-user smoke load). That is **not** a production sign-off.
Sections 1–5 are open work that only your team can do; do not go live until every box is ticked.

Legend: **[Blocker]** must be done before real users. **[Should]** do before or shortly after launch.

---

## 1. Decisions and approvals (the company provides these)

- [ ] **[Blocker]** Hosting provider, region, domain names and TLS certificates approved.
- [ ] **[Blocker]** The frontend and the API are on the **same site** (same registrable domain, for example
      `app.example.com` and `api.example.com`). The session cookie is `HttpOnly`, `Secure` and
      `SameSite=Strict`, so a frontend on an unrelated domain (such as a `*.vercel.app` address) cannot stay
      signed in. Test this on staging before choosing hostnames.
- [ ] **[Blocker]** Named owner for on-call, backups and secrets rotation.
- [ ] **[Blocker]** Written company deployment approval (the deployment guide requires it).

## 2. Staging environment (production-like) — nothing below is proven without it

- [ ] **[Blocker]** Staging has its own PostgreSQL (same major version as production), S3-compatible storage,
      ClamAV, a load balancer in front of the API, and HTTPS.
- [ ] **[Blocker]** Take a backup, then apply all **20** migrations with the migration account:
      `npm run db:migrate`. (The deployment guide still says 18; migrations `019_team_roles` and
      `020_scale_hardening` are new and have only run on throwaway CI databases so far.)
- [ ] **[Blocker]** Create the first super admin with `npm run admin:init`, using company-approved credentials.
- [ ] **[Blocker]** Run the live suite against staging (see section 6). Use a database you can throw away or a
      dedicated staging copy: `seed.js` creates about 50,000 fixture users.

## 3. Production configuration

Start from `centralized-dashboard/backend/.env.production.example`. Supply values through a secret manager or a
protected file; never commit them.

| Setting | Required value |
| --- | --- |
| `NODE_ENV` | `production` |
| `HOST` / `PORT` | Bind address and port the load balancer reaches (default `127.0.0.1:5000`; a container needs an approved `HOST`) |
| `FRONTEND_ORIGIN` | The exact `https://` origin of the frontend (the CSRF check compares against it) |
| **`TRUST_PROXY_HOPS`** | **Number of proxies in front of the API: `1` behind one load balancer, `2` for CDN plus load balancer, `0` only if clients connect directly.** Left at `0` behind a load balancer, all users share one rate-limit bucket. Never set it higher than the real count |
| `JWT_SECRET` | New random value of at least 64 bytes, unique per environment |
| `DB_HOST`, `DB_NAME`, `DB_USER=niteops_runtime`, `DB_PASSWORD` | The **runtime** account only. Never put `DB_MIGRATION_USER` or `DB_MIGRATION_PASSWORD` in the runtime environment |
| `DB_SSL` | `true`, with a verified certificate |
| `DB_POOL_MAX` | Start at 10 per process; the database's `max_connections` must exceed processes × pool size plus headroom |
| `ATTACHMENT_STORAGE_DRIVER` | `s3`, with bucket, region and credentials or workload identity |
| `ATTACHMENT_SCAN_DRIVER` | `clamav`, with `CLAMAV_HOST` and `CLAMAV_PORT` reachable over a protected network |
| `ATTACHMENT_RECOVERY_ENABLED` | `true` |
| `LOGIN_IP_LIMIT` | 150–1000 (default 300). Raise it if many users share one office address |
| Optional | `GLOBAL_IP_LIMIT` (6000/min), `SESSION_IDLE_SECONDS` (1800), `SESSION_ABSOLUTE_SECONDS` (36000), `PASSWORD_WORKERS` (up to 4), `MAX_ACTIVE_LOGINS` |

- [ ] **[Blocker]** Every row above is set and double-checked. The API logs a warning at startup if
      `TRUST_PROXY_HOPS=0` in production; treat that warning as an error.
- [ ] **[Blocker]** Sessions: the idle timeout is now 30 minutes and the absolute lifetime 10 hours. Confirm that
      suits how your staff work, and tell them.

## 4. Infrastructure and security (cannot be checked from the repository)

- [ ] **[Blocker]** TLS on every hop that carries credentials; HTTP redirects to HTTPS; verified database TLS.
- [ ] **[Blocker]** Database and ClamAV reachable only from the API hosts (network rules, no public address).
- [ ] **[Blocker]** S3 bucket is private, encrypted, has no public ACLs, and only the API's identity can read and
      write it.
- [ ] **[Blocker]** ClamAV really detects a test file (the EICAR string) and `/api/ready` turns `503` when ClamAV
      is stopped.
- [ ] **[Blocker]** Separate database accounts for migration and runtime; the runtime account is not a superuser
      (CI already checks this; verify on production).
- [ ] **[Should]** WAF or rate limiting at the edge in front of `/api/auth/login`.
- [ ] **[Should]** Security headers on the frontend host (the SPA's `vercel.json` sets none): at least
      `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Strict-Transport-Security`.
- [ ] **[Should]** Secrets rotation procedure written down (JWT secret rotation signs everyone out).
- [ ] **[Should]** Independent penetration test, with the fixes retested. This was recommended in the assessment
      and has not been done.

## 5. Backups and recovery

- [ ] **[Blocker]** Automated database backups, with point-in-time recovery if you need an RPO under a day.
- [ ] **[Blocker]** A restore was actually performed on a spare database and the application started against it
      (`database-backup-recovery.md`). An untested backup is not a backup.
- [ ] **[Blocker]** Attachment bucket versioning or backup, matched to the database backup so records and files
      stay consistent.
- [ ] **[Blocker]** Rollback plan: the previous application version is kept deployable, and migrations 019 and
      020 are not reversible by the application, so the rollback for a bad schema change is restoring the
      pre-migration backup. Take it immediately before migrating.

## 6. Verification on staging

Run these against staging and keep the outputs.

1. **Health:** `GET /api/health` → 200. `GET /api/ready` → 200, and 503 with the database, storage or scanner
   stopped (then restored).
2. **CI parity:** `npm ci`, `npm run lint`, `npm test`, `node tests/route-authentication-guard.js` all pass on the
   exact commit being deployed; `npm run audit:prod` shows no high or critical findings.
3. **Live security checks:** with the staging database environment set and `CI_LIVE_PASSWORD` set to any value of
   12 or more characters, run from `centralized-dashboard/backend`:
   `node tests/ci-live/seed.js`, then `node tests/ci-live/adversarial.js`. Expect 0 failures and 0 errors.
   The workflow `.github/workflows/security-load.yml` does the same on every PR.
4. **Load at real scale:** run `node tests/ci-live/load.js` with `CI_LIVE_PROFILE=standard`, then raise
   `CI_LIVE_VUS`, `CI_LIVE_DURATION_SEC` and the number of API processes until you reach the target of about
   2,500 simultaneous users (5,000 as headroom). Run the load generator on a **separate machine** from the API
   and database. Pass criteria (from the assessment): reads p95 under 500 ms, writes p95 under 1 s, error rate
   under 0.1%, health-probe p99 under 100 ms, database CPU under 70%, no growth in memory, connections or table
   bloat over a soak of several hours, and recovery within a minute of a 3× spike.
5. **Failure drills:** kill one API process under load, restart the database, stop ClamAV and the S3 endpoint.
   The service must degrade cleanly, `/api/ready` must tell the truth, and nothing may be lost.
6. **Edge cases to walk through by hand.** Many are also covered by the automated suite in step 3 (isolation,
   internal notes, uploads, tokens), but a person should see the real screens:
   - Sign in as Super Admin, Team Lead, Team Member and Client; each sees only what its role allows.
   - A Team Member cannot open a ticket assigned to someone else, nor an unassigned one.
   - A client cannot see another client's ticket in the same organisation, nor another organisation's.
   - Internal notes never appear to a client (ticket page, notifications, history).
   - After the idle timeout, the next click returns to the sign-in page and loses no typed data without warning.
   - Password change signs out every other session.
   - A suspended or expired licence: read-only access or denial, as designed.
   - Upload: a valid image and PDF, a renamed `.exe`, a 10 MB+ file, 6 files, a file with a path in its name.
   - Fifty people signing in at the same moment see a short wait, not an error page.
   - Browser back/forward, two tabs, session expiry in one tab, and a slow network on the login page.

## 7. Monitoring and alerts (set up before launch)

Alert on, at minimum:

- [ ] API availability and `/api/ready` failures.
- [ ] HTTP 5xx rate and p95 latency.
- [ ] Spike in `401`/`429` on `/api/auth/login` (credential stuffing, or users locked out).
- [ ] Rate of `503 AUTH_BUSY` (login capacity too small: add processes).
- [ ] Database: connections near the limit, replication lag, disk, long queries, dead tuples on `sessions` and
      `api_rate_limits`.
- [ ] Event-loop lag and memory per API process.
- [ ] Storage or ClamAV unreachable; attachment recovery backlog; worker failures.
- [ ] Backup job completion and last successful restore test.

## 8. Known gaps to accept in writing, or fix, before launch

From the assessment, after the hardening work in `e0855d8`:

- **Capacity beyond 60 users is unmeasured** (section 6 above is how to close this).
- **The audit tables can still be altered by the application's own database role** (finding M6, partly
  addressed: login audit rows now record address, user agent and request id). Fixing it needs the test cleanup
  to stop running as the runtime role.
- **Two database writes per request for rate limiting** remain (finding M4). The table is now unlogged, which
  cut write-ahead-log volume, but this is the main database cost at scale; watch it in the load run.
- **Low-severity items not addressed:** `/api/ready` is unauthenticated and limiter-exempt, downloads are
  buffered in memory, CSV formula injection, image-signature strictness, 500 errors log no stack, no security
  headers on the SPA, no MFA or breached-password check.
- **Login capacity:** hashing is off the event loop now, but each process still admits a fixed number of
  concurrent logins. A login wave at shift start returns `503 AUTH_BUSY` (the login page retries with jitter).
  Size the number of API processes from the load run, not from this document.

## 9. Launch day

1. [ ] Freeze changes; confirm the deployed commit is the one verified in section 6.
2. [ ] Take the pre-migration database backup; run `npm run db:migrate`; confirm all 20 migrations applied.
3. [ ] Deploy API processes (at least two, for rolling restarts), then the frontend.
4. [ ] Smoke test: sign in as each role, create and reply to a ticket, upload a file, download it.
5. [ ] Watch dashboards and the 5xx and login-failure alerts for the first hour at low traffic; admit users in
      waves rather than all at once.
6. [ ] Record the time, the commit, the migration state and who approved.

## 10. First week

- [ ] Review authentication failures, `AUTH_BUSY` and `429` counts, and real p95 latency against the load-test
      numbers; adjust process count and `LOGIN_IP_LIMIT`.
- [ ] Confirm backups are completing and test a restore.
- [ ] Confirm old sessions are being purged (the cleanup worker deletes sessions expired or revoked more than
      7 days ago) and that `sessions` and `api_rate_limits` are not bloating.
- [ ] Decide whether to make the `live` job a required check (delete `continue-on-error` in
      `.github/workflows/security-load.yml`) and schedule the independent penetration test.
- [ ] Repeat the full section 6 run after any significant change to authentication, roles or the database.

## Sign-off

| Role | Name | Date | Signature |
| --- | --- | --- | --- |
| Engineering lead | | | |
| Security reviewer | | | |
| Operations / on-call owner | | | |
| Company deployment approver | | | |
