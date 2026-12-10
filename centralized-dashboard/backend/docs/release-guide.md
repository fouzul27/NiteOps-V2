# NiteOps V2 — Release Overview and Operational Guide

## 1. Project Overview

NiteOps V2 is a centralized, multi-organization, multi-team service desk platform (`centralized-dashboard` frontend + `centralized-dashboard/backend` Express/PostgreSQL API).

## 2. Persisted Roles and Permissions

Four persisted user roles exist in the database (`users.role`); no additional persisted roles exist:

| Persisted Role | UI Display Label | Scope & Responsibilities |
|---|---|---|
| `super_admin` | Super Admin | Platform-wide management: creates organizations, creates support teams, registers Team Leads and Team Members, manages organization licenses/capacities, inspects platform reports/audits, read-only oversight of tickets and internal notes. |
| `administrator` | Team Lead | Single support team management: registers Team Members and Clients within own team, views own-team queue, self-assigns or assigns tickets within own team, reviews completed resolutions, returns work for rework, performs final ticket closure, manages permitted team SLA policies, views team reports. |
| `team_member` | Team Member | Single support team execution: views only tickets currently assigned to them, progresses assigned tickets, adds public replies, internal notes, and permitted attachments, submits completed work for Team Lead review. Cannot assign tickets, manage users, or close tickets. |
| `client` | Client | Registered to one organization & team: creates tickets (auto-routed to their registered team), views only personal tickets and public replies/attachments, reopens resolved tickets before final closure. Cannot view internal notes/attachments or close tickets. |

## 3. Complete Service Desk Ticket Lifecycle

Canonical persisted statuses (`019_team_roles.sql`) and permitted transitions (`src/utils/ticket-lifecycle.js`):
- `new` -> `assigned` (Team Lead claims unassigned ticket or assigns within team)
- `assigned` -> `in_progress`
- `in_progress` <-> `resolving` / `waiting_client` / `waiting_internal` -> `resolved` (Completed with resolution notes; `review_status = 'pending_review'`)
- `waiting_client` / `waiting_internal` -> `in_progress`, `resolving`, `resolved`
- `resolved` -> `reopened` (Team Lead returns for rework via `POST /api/tickets/:id/review` with mandatory reason -> `review_status = 'rework_requested'`, OR Client reopens via `POST /api/tickets/:id/reopen` before final closure)
- `resolved` -> `closed` (Team Lead only via `POST /api/tickets/:id/close` or `POST /api/tickets/:id/review` with `close: true`; terminal state)
- `reopened` -> `in_progress`

Clients are rejected (`403`) on any attempt to close a ticket. Closed tickets remain terminal. Optimistic concurrency via `version` prevents lost concurrent updates (`409`).

## 4. Multi-Team Database Architecture & Migrations (001–023)

- Historical migrations `001`–`022` are preserved unmodified.
- Migration `022_support_teams.sql` introduces `support_teams`, adds `team_id` and review columns to `users` and `tickets`, performs strict preflight validation (aborting safely if any organization lacks a single unambiguous active Team Lead), backfills existing organizations into default teams preserving IDs/records, enforces `validate_operational_team_lead()` (`DEFERRABLE INITIALLY DEFERRED` trigger), enforces cross-team/cross-org FK integrity, prevents unsafe team/user team transfers or lead suspension while active, and revokes `TRUNCATE` from `niteops_runtime`.
- Migration `023_shared_ticket_queue.sql` introduces the organization-wide shared queue and immutable team ownership after assignment.
- Production append-only immutability for `audit_logs`, `ticket_history`, `license_history`, and `sla_events` is enforced by executing `centralized-dashboard/backend/database/hardening/append-only-audit.sql` after migrations using the migration/owner role.

## 5. Environment Configuration, Startup & Backup

- Prerequisites: Node.js 20+, PostgreSQL 14+/18+, PowerShell 5.1+ (Windows demo launcher), and .NET 8.0 SDK (`winget install Microsoft.DotNet.SDK.8`) for building/testing the Monitoring Agent (`net8.0;net462;net48` and xUnit `net8.0` tests).
- Required production variables: see `centralized-dashboard/backend/.env.production.example` and `docs/deployment-guide.md`.
- Backup & recovery procedures: see `docs/database-backup-recovery.md`.
- Migration & test commands: run `npm run db:migrate` (`DB_MIGRATION_MODE=true`), `npm run verify:isolated -- --repeat` (self-contained ephemeral PostgreSQL cluster on port `55445` with dedicated `niteops_..._test_<32 hex>` databases), `npm run lint`, and `npm run build` in `centralized-dashboard`. On Windows, run `npm run test:storage` outside restricted sandboxes (`fs.link` hard-link tests).
- Isolated local demonstration startup: run `.\scripts\start-local-demo.ps1` from `centralized-dashboard\backend`. It creates an isolated PostgreSQL cluster on port `55440`, applies migrations `001`–`023`, initializes idempotent organizations, teams, users, licenses, SLA policies, ticket lifecycle records, conversations, history, and notifications (`npm run demo:init`), launches the backend on `127.0.0.1:5000` and Vite on `127.0.0.1:3030`, verifies `/api/health` and `/api/ready`, and stops all processes cleanly on exit.
- PostgreSQL startup reliability & recovery: `start-local-demo.ps1` inspects `postmaster.pid` (PID, data directory, and configured port), only issues `pg_ctl stop -m fast` when a live PostgreSQL instance matches that data directory/port, preserves active lock files without modification, backs up confirmed stale lock files to `postmaster.pid.stale-<timestamp>.bak`, and refuses to touch unrelated clusters. If recovery fails manually, inspect `%LOCALAPPDATA%\NiteOps\logs\demo-postgres.log` and run `pg_ctl -D "<dataDir>" stop -m fast` before retrying.
- The initializer is production-safe by design: it requires `DEMO_ENV_ENABLED=true`, a localhost database, a database name containing `demo`, no TLS, and no migration credentials. It refuses `NODE_ENV=production`, and never overwrites existing passwords or other user data.
- Generated credentials are stored outside Git at `%LOCALAPPDATA%\NiteOps\demo-credentials.txt`. The primary demo accounts are `demo.super@niteops.local`, `lead.alpha@niteops.local`, `lead.beta@niteops.local`, `member.alpha@niteops.local`, and `client.alpha@niteops.local`.
- Re-running the launcher or `npm run demo:init` is safe. Existing demo records are reused and duplicate records are not inserted.
- API overview & multi-team endpoints: see `docs/service-desk-api.md`.

## 6. Security Controls, Supported Functionality & Known Limitations

- Session cookies (`niteops_session`, `HttpOnly`, `SameSite=Lax`, `Secure` in production), MFA (AES-256-GCM TOTP secrets + hashed single-use recovery codes + challenge tokens), mandatory first-login password change for production accounts, CSRF `Origin` validation, rate limiting, license enforcement, parameterized SQL, internal note isolation, and verified local/S3 attachment storage + ClamAV scanning hooks. Demo accounts are explicitly initialized with `must_change_password=false`; authentication, session validation, MFA, and production password-change enforcement remain unchanged.
- Phase 3 Frontend Compatibility Notes & Known Limitations:
  - Supported backend features: ticket creation/listing/filtering, Team Lead assignment, Team Lead ticket metadata/priority updates, status transitions, comments & internal notes, attachments, ticket history/timeline, SLA policies & compliance computation, organizations, support teams, user management, notifications, MFA, and license governance.
  - Known gaps vs Phase 3 UI/UX report (require backend schema/business rule approval before enabling in UI): no `department`, `appointment`, or `time_tracking` entities/endpoints; no manual ticket escalation action beyond automated SLA breach monitoring; `team_member` is restricted by RBAC to assigned tickets only (cannot view shared unassigned queue, change priority, or assign tickets); `getTicketDetails` does not include the computed `sla_status` string computed in `listTickets`; backend lifecycle stores `new`, `waiting_client`, `waiting_internal`, `resolving`, `resolved` (`review_status = 'pending_review'`) rather than `open`, `pending_user`, or pre-resolution `pending_approval`.
  - Operational limitations: Profile self-edit in `AccountSettings` is intentionally disabled (`PATCH /api/users/:id` is management-only); cross-team ticket/user transfer is intentionally disabled; Windows dev/test sandboxes without `SeCreateSymbolicLinkPrivilege` skip the two symlink checks in `storage-security.js` (`fs.link` hard-link protection requires running outside sandbox restrictions); Monitoring Agent verification requires installing .NET 8.0 SDK (`Microsoft.DotNet.SDK.8`).

