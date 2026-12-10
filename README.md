<p align="center">
  <img src="docs/assets/niteops-banner.svg" width="100%" alt="NiteOps — IT service desk, SLA tracking and endpoint agent">
</p>

<p align="center">
  <a href="https://github.com/fouzul27/niteops/actions/workflows/ci.yml?query=branch%3Aniteops-v2"><img src="https://img.shields.io/badge/CI-GitHub%20Actions-4FD1B5?logo=githubactions&logoColor=white&labelColor=151B2E&style=flat" alt="CI on GitHub Actions"></a>
  <img src="https://img.shields.io/badge/Node.js-20%2B-4FD1B5?logo=nodedotjs&logoColor=white&labelColor=151B2E&style=flat" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/Express-5-7FB2FF?logo=express&logoColor=white&labelColor=151B2E&style=flat" alt="Express 5">
  <img src="https://img.shields.io/badge/React-18-7FB2FF?logo=react&logoColor=white&labelColor=151B2E&style=flat" alt="React 18">
  <img src="https://img.shields.io/badge/PostgreSQL-14%2B-9B8CFF?logo=postgresql&logoColor=white&labelColor=151B2E&style=flat" alt="PostgreSQL 14+">
  <img src="https://img.shields.io/badge/.NET-8%20%7C%20Framework%204.8-9B8CFF?logo=dotnet&logoColor=white&labelColor=151B2E&style=flat" alt=".NET 8 and .NET Framework 4.8">
  <img src="https://img.shields.io/badge/Prometheus-metrics-F5C26B?logo=prometheus&logoColor=white&labelColor=151B2E&style=flat" alt="Prometheus metrics">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#running-the-tests">Tests</a> ·
  <a href="#windows-agent">Windows agent</a> ·
  <a href="#documentation">Docs</a>
</p>

**NiteOps** is a multi-tenant IT service desk: organizations, users and roles, licensed seats, tickets with a full lifecycle, SLA tracking, attachments and dashboards. It comes with an optional Windows endpoint agent that exports idle time and UltraViewer remote-session state as Prometheus metrics.

## What's inside

| Component | Stack | Path |
| --- | --- | --- |
| Service desk API | Express 5, PostgreSQL, Zod | [`centralized-dashboard/backend`](centralized-dashboard/backend) |
| Web dashboard | React 18, Vite | [`centralized-dashboard`](centralized-dashboard) |
| Endpoint agent | .NET 8, .NET Framework 4.6.2 / 4.8 | [`src/NitechSpark.MonitoringAgent`](src/NitechSpark.MonitoringAgent) |
| Monitoring stack | Prometheus, Grafana | [`deploy/prometheus`](deploy/prometheus), [`deploy/grafana`](deploy/grafana) |

**Service desk features**

- **Authentication:** JWT in HTTP-only cookies, bcrypt password hashing, CSRF protection, rate-limited login, session revocation, admin account recovery
- **Access control:** role-based, scoped to each organization (see [Roles](#roles))
- **Licensing:** user-seat limits and expiry notifications
- **Tickets:** create, assign to team members, update, resolve, reopen and close, with full history and first-response tracking
- **SLA:** per-organization policies, a breach-monitoring worker, and reconciliation
- **Attachments:** local or S3-compatible storage, optional ClamAV scanning, upload tracking and recovery
- **Audit:** organization and license events are logged
- **Web dashboard:** sign-in, production password-change enforcement, a live dashboard, and pages for tickets, users, organizations and licenses

## Roles

One sign-in for everyone; the dashboard that opens depends on the role.

| Role | What they can do |
| --- | --- |
| **Team Lead** | Runs the support team (stored as `administrator`, one per organization). Sees every ticket of its clients, assigns and reassigns tickets to team members, sets priority, category and status, reads all conversations and attachments, talks to clients, follows each member's workload on **My Team**, reviews resolutions and closes tickets. Creates team member and client accounts. |
| **Team Member** | Works only the tickets assigned to them: reads details and attachments, replies in the conversation, and moves a ticket through **Assigned → In Progress → Resolving → Completed**. Cannot see other members' tickets or unassigned tickets, and has no assign, close or user-management controls. |
| **Client** | Raises tickets, tracks them, replies and shares attachments. Sees only their own tickets and public messages. |
| **Super Admin** | Platform operator across organizations. |

"Completed" is stored as the `resolved` status and needs resolution notes; the Team Lead then closes the ticket. The rules live in one place, [`backend/src/utils/roles.js`](centralized-dashboard/backend/src/utils/roles.js), and are enforced in the database queries and by triggers (migration `019_team_roles.sql`), not only in the UI.

## Architecture

```mermaid
flowchart LR
    UI["Web dashboard<br/>React + Vite · :3030"] -- "REST · cookie auth · CSRF" --> API

    subgraph API ["Express 5 API · :5000"]
        direction TB
        Routes["Routes → controllers → services"]
        Workers["Workers: SLA monitor, license notices,<br/>attachment recovery, rate-limit cleanup"]
    end

    API --> DB[("PostgreSQL<br/>migrations 001–023")]
    API --> Store[("Attachments<br/>local disk or S3")]
    API -. optional .-> AV["ClamAV"]

    Agent["Windows agent<br/>.NET 8 / 4.8"] -- "/metrics · :9182" --> Prom["Prometheus"] --> Graf["Grafana"]
```

The database uses two roles. `niteops_migrator` owns the schema and runs migrations. `niteops_runtime` is a least-privilege role that the API connects as. The API refuses to start if migration credentials are present at runtime.

## Quick start

### Local demo from a fresh clone

The demo launcher creates an isolated PostgreSQL cluster, applies all 23 migrations, initializes realistic synthetic data, and starts the backend and frontend. It does not require a database backup.

**Prerequisites:** Node.js 20+, npm, PowerShell 5.1+ on Windows, PostgreSQL 18 server binaries (default path: `C:\Program Files\PostgreSQL\18\bin`), .NET 8.0 SDK (`Microsoft.DotNet.SDK.8`, required only when building/testing the Windows monitoring agent), and Git.

From `centralized-dashboard/backend`:

```powershell
cd centralized-dashboard/backend
npm ci
cd ..
npm ci
cd backend
.\scripts\start-local-demo.ps1
```

The launcher uses ports `55440`, `5000`, and `3030` by default and refuses to target the standard `niteops_v2` database or port `5432`. Re-running it is safe:
- Existing demo records and credentials are detected and reused without overwriting user passwords or existing database records.
- If PostgreSQL `postmaster.pid` is present, the launcher verifies PID process identity, data directory, and configured port before stopping an active cluster or backing up a confirmed stale lock file to `postmaster.pid.stale-<timestamp>.bak` (active lock files are never deleted or renamed).
- Generated credentials are stored outside the repository at `%LOCALAPPDATA%\NiteOps\demo-credentials.txt`.

Primary demo accounts (`must_change_password=false`, while production password-change and MFA enforcement remain intact):

| Role | Email |
| --- | --- |
| Super Admin | `demo.super@niteops.local` |
| Team Lead A | `lead.alpha@niteops.local` |
| Team Lead B | `lead.beta@niteops.local` |
| Team Member | `member.alpha@niteops.local` |
| Client | `client.alpha@niteops.local` |

To initialize only an already migrated, explicitly enabled local demo database:

```powershell
$env:DEMO_ENV_ENABLED = "true"
$env:DEMO_CREDENTIALS_FILE = "$env:LOCALAPPDATA\NiteOps\demo-credentials.txt"
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "55440"
$env:DB_NAME = "niteops_demo_local"
$env:DB_USER = "niteops_runtime"
$env:DB_PASSWORD = "the-local-runtime-password"
npm run demo:init
```

**You need:** Node.js 20+, PostgreSQL 14+ running locally, and Git.

**1. Create the database and roles.** Run this in `psql` as a Postgres superuser, using your own passwords:

```sql
CREATE ROLE niteops_migrator LOGIN CREATEROLE PASSWORD 'change-me-migrator';
CREATE DATABASE niteops_v2 OWNER niteops_migrator;
CREATE ROLE niteops_runtime LOGIN PASSWORD 'change-me-runtime';
GRANT CONNECT ON DATABASE niteops_v2 TO niteops_runtime;
```

**2. Configure the backend.** Copy the example file:

```bash
cd centralized-dashboard/backend
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
```

In `.env`, set `DB_PASSWORD` to the runtime role's password and `JWT_SECRET` to a long random value:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Then create `.env.migration` from its example. It is git-ignored and only read by `npm run db:migrate`:

```bash
cp .env.migration.example .env.migration     # PowerShell: Copy-Item .env.migration.example .env.migration
```

Fill in the migration role's login:

```ini
DB_MIGRATION_USER=niteops_migrator
DB_MIGRATION_PASSWORD=change-me-migrator
```

Deploying for real? Start from [`.env.production.example`](centralized-dashboard/backend/.env.production.example) and follow the [deployment guide](centralized-dashboard/backend/docs/deployment-guide.md).

**3. Install and migrate.**

```bash
npm ci
npm run db:migrate
```

**4. Create the first super admin.** The account must change its password at first sign-in.

macOS / Linux:

```bash
BOOTSTRAP_ADMIN_NAME="Admin" \
BOOTSTRAP_ADMIN_USERNAME=admin \
BOOTSTRAP_ADMIN_EMAIL=admin@example.com \
BOOTSTRAP_ADMIN_PASSWORD='choose-a-strong-one' \
npm run admin:init
```

Windows (PowerShell):

```powershell
$env:BOOTSTRAP_ADMIN_NAME = "Admin"
$env:BOOTSTRAP_ADMIN_USERNAME = "admin"
$env:BOOTSTRAP_ADMIN_EMAIL = "admin@example.com"
$env:BOOTSTRAP_ADMIN_PASSWORD = "choose-a-strong-one"
npm run admin:init
```

**5. Run it.**

```bash
npm run dev                   # API → http://localhost:5000
```

In a second terminal:

```bash
cd centralized-dashboard
npm ci
npm run dev                   # dashboard → http://localhost:3030
```

## Running the tests

**Backend.** Each test is its own npm script (`npm run test:<name>`; see [`package.json`](centralized-dashboard/backend/package.json)). Integration suites strictly enforce test database isolation via `tests/helpers/test-db.js`: they require a local throwaway database (`NODE_ENV=test`, `DB_NAME=niteops_..._test_<32 hex>`) or verified GitHub Actions CI environment and explicitly refuse `demo`, `prod`, or standard development databases.

Recommended isolated execution (provisions a temporary local PostgreSQL cluster on port `55445`, applies migrations `001`–`023`, creates throwaway `_test_<32 hex>` databases, runs all 61 suite checks + isolated client-permission, append-only audit, and support-team tests, then tears down cleanly):

```bash
npm run verify:isolated              # full isolated backend regression suite
npm run verify:isolated -- --repeat  # run main suite twice back-to-back for repeatability
```

Direct execution against an already prepared isolated test database (`NODE_ENV=test`, `DB_NAME=niteops_integration_test_<32 hex>`):

```bash
npm test                          # all 61 default scripts
npm test -- --list                # show what would run
npm test -- --only ticket         # only scripts whose name contains "ticket"
npm run test:rbac                 # a single test
npm run test:storage              # on Windows, run outside restricted sandbox (uses fs.link)
npm run test:user:client-permissions  # requires niteops_client_permission_test_<32 hex>
```

Two more checks run in the backend directory (plus `npm run build` in `centralized-dashboard`):

```bash
npm run lint         # ESLint; fails on any error or if warnings exceed the cap in package.json
npm run audit:prod   # fails on known high/critical vulnerabilities in production dependencies
```

The lint cap exists because `tests/` still has a backlog of unused imports and helpers, reported as warnings. Lower `--max-warnings` in `package.json` as you clean them up; it should never go up.

**Agent** (Windows, requires .NET 8.0 SDK — install via `winget install Microsoft.DotNet.SDK.8`):

```powershell
dotnet test NitechSpark.Monitoring.sln
```

**CI.** [GitHub Actions](.github/workflows/ci.yml) lints the backend, runs every backend test against a fresh PostgreSQL 16, audits the backend's production dependencies for high/critical vulnerabilities, builds the dashboard, and builds and tests the agent on Windows on each push and pull request.

## Windows agent

Build it and install it as a Windows service (the script asks for administrator rights):

```powershell
dotnet build NitechSpark.Monitoring.sln -c Release
cd deploy\service
.\install-service.ps1
```

The script installs from the build output in `src\NitechSpark.MonitoringAgent\bin`. To build a package for client machines, see [`deploy/standalone-installer`](deploy/standalone-installer/README.md). Check that it's running: `curl.exe http://localhost:9182/metrics`

| Metric | Meaning |
| --- | --- |
| `nitechspark_ultraviewer_session_active` | 0 inactive, 1 active, 2 unknown |
| `nitechspark_ultraviewer_session_duration_seconds` | length of the current remote session |
| `nitechspark_endpoint_idle_seconds` | seconds since the last keyboard or mouse input |
| `nitechspark_alert_idle_during_session_firing` | 1 when a remote session is active and idle time is over the configured threshold |
| `nitechspark_monitor_agent_up` | 1 while the agent is healthy |

Prometheus scrape config and alert rules are in [`deploy/prometheus`](deploy/prometheus), and a ready-made Grafana dashboard is in [`deploy/grafana`](deploy/grafana).

> [!IMPORTANT]
> The agent also has **data-loss-prevention (DLP) controls** that change the machine, not just observe it. Read [Security and privacy](docs/SECURITY_AND_PRIVACY.md) before deploying.

**Licensing.** The agent rejects any license file whose signature doesn't match the vendor public key built into it. [`tools/licensing/generate_keys.py`](tools/licensing/generate_keys.py) creates a new RSA-4096 key pair and writes the public key into both the agent and the [discovery service](deploy/discovery-service/license_guard.py). `issue_license.py` signs licenses; point it at the private key with `--key PATH` (or the `NITEOPS_LICENSE_KEY` variable) so the key can live outside this folder. The private key is git-ignored and must never be committed.

## Repository layout

```text
.
├── centralized-dashboard/        React + Vite web dashboard
│   └── backend/                  Express API
│       ├── src/                  routes, controllers, services, middleware, workers
│       ├── database/migrations/  SQL migrations (001–023)
│       ├── tests/                integration and reliability tests
│       └── docs/                 REST API, deployment, backup and handover guides
├── src/                          Windows agent source (.NET)
├── tests/                        agent unit tests (xUnit)
├── deploy/                       service installers, Prometheus, Grafana, reporting
├── tools/licensing/              license key and license issuing scripts
└── docs/                         deployment, security, troubleshooting guides
```

## Documentation

| Guide | What it covers |
| --- | --- |
| [Service desk REST API](centralized-dashboard/backend/docs/service-desk-api.md) | Endpoints, request and response formats |
| [Backend handover](centralized-dashboard/backend/docs/backend-handover.md) | Overview of the v2 backend for whoever takes it over |
| [Backend deployment](centralized-dashboard/backend/docs/deployment-guide.md) | What to prepare and configure to go to production |
| [Database backup and recovery](centralized-dashboard/backend/docs/database-backup-recovery.md) | Backing up and restoring the PostgreSQL database |
| [Backend acceptance](centralized-dashboard/backend/docs/backend-acceptance.md) | What was verified before the backend was accepted |
| [Security and privacy](docs/SECURITY_AND_PRIVACY.md) | Agent security model, privacy boundaries, DLP controls |
| [Deployment and rollback](docs/DEPLOYMENT_AND_ROLLBACK.md) | Rolling the agent out, upgrading and rolling back |
| [Troubleshooting](docs/TROUBLESHOOTING_GUIDE.md) | Diagnosing common agent problems |
| [Technical limitations](docs/TECHNICAL_LIMITATIONS_REPORT.md) | What UltraViewer session detection can and can't see |
| [VirtualBox testing](docs/VIRTUALBOX_AND_CLIENT_TESTING_GUIDE.md) | End-to-end test setup with a monitoring VM |
| [SparkLock enterprise guide](docs/NSK_SPARKLOCK_ENTERPRISE_GUIDE.md) | Overview of the wider SparkLock platform |
| [Discovery service](deploy/discovery-service/README.md) · [Reporting](deploy/reporting/README.md) | Agent discovery across changing IPs, and Prometheus compliance reports |

## Status

v2 is in active development. Current work is focused on the service desk backend. This repository does not include a license file yet.
