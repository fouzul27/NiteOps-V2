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

Canonical persisted statuses and permitted transitions:
- `open` -> `assigned` (Team Lead self-assigns or assigns within team)
- `assigned` -> `in_progress`, `waiting_for_client`, `waiting_internally`, `resolving`, `resolved`
- `in_progress` <-> `waiting_for_client` / `waiting_internally` / `resolving` -> `resolved` (Completed / Awaiting Team Lead Review)
- `resolved` -> `reopened` (Team Lead returns for rework with mandatory reason, OR Client reopens before final closure)
- `resolved` -> `closed` (Team Lead only; terminal state)
- `reopened` -> `in_progress`, `resolving`, `resolved`, `waiting_for_client`, `waiting_internally`

Clients are rejected (`403`) on any attempt to close a ticket. Closed tickets remain terminal. Optimistic concurrency via `version` prevents lost concurrent updates (`409`).

## 4. Multi-Team Database Architecture & Migrations (001–022)

- Historical migrations `001`–`021` are preserved unmodified.
- Migration `022_support_teams.sql` introduces `support_teams`, adds `team_id` and review columns to `users` and `tickets`, performs strict preflight validation (aborting safely if any organization lacks a single unambiguous active Team Lead), backfills existing organizations into default teams preserving IDs/records, enforces `validate_operational_team_lead()` (`DEFERRABLE INITIALLY DEFERRED` trigger), enforces cross-team/cross-org FK integrity, prevents unsafe team/user team transfers or lead suspension while active, and revokes `TRUNCATE` from `niteops_runtime`.
- Production append-only immutability for `audit_logs`, `ticket_history`, `license_history`, and `sla_events` is enforced by executing `centralized-dashboard/backend/database/hardening/append-only-audit.sql` after migrations using the migration/owner role.

## 5. Environment Configuration, Startup & Backup

- Required production variables: see `centralized-dashboard/backend/.env.production.example` and `docs/deployment-guide.md`.
- Backup & recovery procedures: see `docs/database-backup-recovery.md`.
- Isolated local demonstration startup: run `centralized-dashboard/backend/scripts/start-local-demo.ps1` (initializes an isolated local PostgreSQL cluster on port `55440`, applies migrations `001`–`022`, seeds Super Admin, Team Alpha, Team Beta, Team Leads, Team Member, and Client with CSPRNG temporary credentials stored outside Git at `%LOCALAPPDATA%\NiteOps\demo-credentials.txt`, launches backend on `127.0.0.1:5000` and Vite on `127.0.0.1:3030`, verifies `/api/health` and `/api/ready`, and stops all processes cleanly on exit).
- API overview & multi-team endpoints: see `docs/service-desk-api.md`.

## 6. Security Controls & Known Limitations

- Session cookies (`niteops_session`, `HttpOnly`, `SameSite=Lax`, `Secure` in production), MFA (AES-256-GCM TOTP secrets + hashed single-use recovery codes + challenge tokens), mandatory first-login password change, CSRF `Origin` validation, rate limiting, license enforcement, parameterized SQL, internal note isolation, and verified local/S3 attachment storage + ClamAV scanning hooks.
- Known limitations: Profile self-edit in `AccountSettings` is intentionally unsupported in this release; cross-team ticket/user transfer is intentionally disabled; Windows dev/test sandboxes without `SeCreateSymbolicLinkPrivilege` skip the two symlink checks in `storage-security.js` (`fs.link` hard-link protection requires running outside sandbox restrictions).

