# NiteOps V2 - Deployment Guide

## 1. Deployment Responsibility

Hosting infrastructure, domain selection, cloud services,
network configuration and production credentials must be
approved and provided by the company.

This guide does not select a hosting provider or authorize
production deployment.

## 2. Prerequisites

- Supported Node.js LTS release.
- npm.
- PostgreSQL.
- Git.
- S3-compatible attachment storage for production.
- ClamAV service for production.
- HTTPS termination and approved network configuration.

Local development verification used Node.js 24 and
PostgreSQL 18.

Compatibility with the final production environment must
be verified before deployment.

## 3. Installation

Navigate to centralized-dashboard/backend.

Install dependencies:

    npm ci

## 4. Environment Configuration

Available configuration templates:

- .env.example
- .env.production.example
- .env.migration.example

Actual environment files must not be committed to Git.

Production configuration must be supplied through a protected
environment file or approved secret-management mechanism.

The example files are not automatically loaded.

## 5. Required Configuration

Application:

- NODE_ENV
- HOST
- PORT
- FRONTEND_ORIGIN
- TRUST_PROXY_HOPS

### 5.1 Reverse proxies and rate limits (important)

Rate limits are keyed on the client IP. When the API sits behind a load
balancer or reverse proxy, `TRUST_PROXY_HOPS` must be the number of proxies in
front of it; otherwise every user appears to come from the proxy's address and
the whole platform shares one request budget and one login budget.

| Topology | `TRUST_PROXY_HOPS` |
| --- | --- |
| API reachable directly by clients | `0` |
| One load balancer in front (for example an AWS ALB or nginx) | `1` |
| CDN plus a load balancer | `2` |

The API logs a warning at startup (production) and the first time it sees an
`X-Forwarded-For` header while the value is `0`. Do not set a value larger than
the real number of proxies: clients could then choose their own address.

Related settings: `GLOBAL_IP_LIMIT` (requests per minute per IP, default
6000), `LOGIN_IP_LIMIT` (logins per IP per 15 minutes, default 300),
`SESSION_IDLE_SECONDS` (default 1800) and `SESSION_ABSOLUTE_SECONDS` (default
36000), `PASSWORD_WORKERS` (hashing threads, default up to 4) and
`MAX_ACTIVE_LOGINS` (logins in flight per process).

Database:

- DB_HOST
- DB_PORT
- DB_NAME
- DB_USER
- DB_PASSWORD
- DB_SSL
- DB_POOL_MAX

Authentication:

- JWT_SECRET
- JWT_EXPIRES_IN

Attachment storage:

- ATTACHMENT_STORAGE_DRIVER
- ATTACHMENT_S3_BUCKET
- ATTACHMENT_S3_REGION
- ATTACHMENT_S3_ENDPOINT
- ATTACHMENT_S3_FORCE_PATH_STYLE

Malware scanner:

- ATTACHMENT_SCAN_DRIVER
- CLAMAV_HOST
- CLAMAV_PORT
- CLAMAV_TIMEOUT_MS

Recovery:

- ATTACHMENT_RECOVERY_ENABLED

Refer to the environment templates for additional database
timeouts and security configuration.

## 6. Production Security Requirements

- Use NODE_ENV=production.
- Generate a cryptographically secure JWT secret.
- Use separate runtime and migration database accounts.
- Enable verified database TLS.
- Configure the approved HTTPS frontend origin.
- Configure trusted proxy hops according to actual topology.
- Restrict database and scanner network access.
- Use approved S3 credentials or workload identity.
- Enable malware scanning.
- Enable attachment recovery.
- Protect all environment files and credentials.

Some requirements depend on deployment configuration and
are not automatically enforced by the current application.

The default server binding is 127.0.0.1.

Container or remote deployments may require an explicitly
approved HOST override.

## 7. Database Preparation

Create the approved PostgreSQL database and roles.

Configure migration credentials separately from runtime
credentials.

Create and verify a database backup before upgrading an
existing installation.

Execute:

    npm run db:migrate

Verify that all 22 migrations (`001`–`022`) are applied. Before running migration `022_support_teams.sql` on an existing pre-022 installation, verify that every existing organization has exactly one active administrator (`administrator` role) so team backfill succeeds cleanly; otherwise migration preflight safely aborts without partial changes.

Migration execution must use the approved database target
and privileged migration account.

Do not run the application using migration credentials.

## 8. Initial Super Admin

The administrative initialization command is:

    npm run admin:init

Review the initialization script and configure its required
inputs before execution.

Use company-approved administrator credentials.

Never publish initial passwords in documentation or logs.

## 9. Application Startup

Production startup:

    npm start

Development startup:

    npm run dev

Default port: 5000.

Default listening address: 127.0.0.1.

## 10. Health Verification

GET /api/health

Expected successful status: HTTP 200.

GET /api/ready

Expected successful status: HTTP 200 when the database,
attachment storage and required scanner are available.

Readiness returns HTTP 503 when required dependencies
are unavailable. The body only says `ready` or `unavailable`; which
dependency failed is written to the server log. The answer is cached for
three seconds per process, so polling it from many nodes is cheap.

### 10.0 Multi-factor login (administrators)

Time-based one-time passwords (TOTP, RFC 6238), compatible with Google
Authenticator, Microsoft Authenticator, 1Password and similar apps. Each
user sets it up under Account Settings. After the password step, an
enrolled user must also enter a 6-digit code (or a single-use recovery
code) before a session is created.

Settings (migration 021 creates the tables):

- `MFA_ENCRYPTION_KEY` — 64 hex characters (32 bytes) used to encrypt the
  authenticator secrets at rest. Generate once with
  `node -p "require('crypto').randomBytes(32).toString('hex')"`, keep it in
  the secret manager, and back it up with the database: without it, enrolled
  users cannot sign in. Changing it invalidates every enrolment.
- `MFA_REQUIRED_ROLES` — comma-separated roles that must use MFA, for
  example `super_admin,administrator`. Empty (the default) means available
  but not enforced. When set, an unenrolled user of those roles can sign in
  but can only reach the setup screen until they enrol, and cannot turn MFA
  off. The server refuses to start if enforcement is on and the key is
  missing or malformed.
- `MFA_ISSUER` — the name shown in the authenticator app (default `NiteOps`).

Roll-out: set the key, deploy, let administrators enrol, then set
`MFA_REQUIRED_ROLES`.

Lost device: a super admin resets the user
(`POST /api/auth/mfa/reset/<userId>`; this signs the user out everywhere
and is audited). If the last super admin is locked out, the database owner
can run
`DELETE FROM user_mfa WHERE user_id = (SELECT id FROM users WHERE username = '<name>');`
and the user signs in with a password only, then enrols again.

Second-step attempts are limited to 8 per account and address, and 30 per
account, per 15 minutes. Every failed code, recovery-code use, enable,
disable and reset is written to the audit log.

### 10.1 Append-only audit trail (mandatory for production)

The application only inserts into and reads `audit_logs`,
`ticket_history`, `license_history`, and `sla_events`. Migration `022_support_teams.sql`
revokes `TRUNCATE` privileges on all public tables from `niteops_runtime`. Immediately
after applying migrations in production, run this mandatory hardening script as the
migration/owner role so a compromised API process cannot `UPDATE`, `DELETE`, or
`TRUNCATE` protected audit records:

```bash
psql -h <host> -U <migration_user> -d <database> -v ON_ERROR_STOP=1 -f database/hardening/append-only-audit.sql
```

It is separated from the numbered migration sequence only so automated integration
test suites can clean up synthetic fixtures cleanly via the test role. In production,
purging or archiving historical audit records must be performed exclusively through
the privileged owner/maintenance role during approved windows. Automated CI checks
this script against a disposable database via `tests/append-only-audit-integration.js`.

### 10.2 Multi-team isolation and workflow rules

Migration `022_support_teams.sql` introduces `support_teams` and enforces:

- Every non-`super_admin` user and every ticket belongs to a support team within its organization.
- Every active support team must maintain exactly one active Team Lead (`administrator`).
- Cross-team user transfers, cross-team ticket rerouting, and cross-team ticket assignments are blocked at both service and PostgreSQL trigger levels.
- Suspending or deactivating an active `team_member` atomically revokes their sessions and reassigns non-resolved/non-closed tickets to the team's active Team Lead.
- Completed tickets (`resolved`) support Team Lead review and rework (`POST /api/tickets/:id/review`) and Team Lead-only final closure (`POST /api/tickets/:id/close`). Clients may reopen resolved tickets prior to final closure, and closed tickets are terminal.

### 10.3 Other limits

- `MAX_CONCURRENT_DOWNLOADS` (default 16, range 1–500): attachment
  downloads in flight per process. Over the limit the API answers
  `503 DOWNLOAD_BUSY` with `Retry-After`.
- Passwords of 12 or more characters are refused when they are repeated
  characters, a keyboard or counting run, or one of a short list of
  well-known passwords. This is a floor, not a breached-password check.
- The dashboard's `vercel.json` sets a Content-Security-Policy and
  related headers. If you serve the dashboard from another host, apply the
  same headers there.

## 11. Operational Monitoring

Monitor:

- Application availability.
- Database connections.
- Database query failures.
- Authentication failures.
- HTTP error rates.
- Request latency.
- Storage availability.
- Scanner availability.
- Background worker failures.
- Recovery backlog.
- Disk and database growth.
- Backup completion.

## 12. Production Acceptance

Before exposing the application to users:

- Verify HTTPS and secure cookies.
- Verify frontend origin and proxy configuration.
- Verify production database TLS and permissions.
- Verify live S3 connectivity and access restrictions.
- Verify actual ClamAV detection and availability.
- Verify backup restoration.
- Verify startup and graceful shutdown.
- Review dependency vulnerabilities.
- Verify CI execution.
- Perform production capacity validation.
- Obtain company deployment approval.