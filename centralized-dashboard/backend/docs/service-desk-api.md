# NiteOps V2 - Service Desk & Multi-Team REST API

## Configuration

- Local backend: `http://127.0.0.1:5000`
- Local frontend: `http://127.0.0.1:3030` (Vite `/api` proxy -> `http://127.0.0.1:5000`)

Authentication uses the HTTP-only `niteops_session` cookie.
Frontend requests must include `credentials: 'same-origin'` (or `include`).
State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require an approved `Origin` matching `FRONTEND_ORIGIN`.

## Roles

- `super_admin` (**Super Admin**): Platform administration, organizations, support teams, Team Leads, licenses, platform-wide read-only ticket & report visibility.
- `administrator` (**Team Lead**): Manages exactly one support team, Team Members & Clients within that team, ticket assignment/reassignment, progress and resolution (including tickets assigned to a member of their team), resolution review/rework, and final closure.
- `team_member` (**Team Member**): Views and progresses currently assigned tickets, posts public replies/internal notes/attachments, submits completed work for Team Lead review, and cannot perform final closure.
- `client` (**Client**): Creates tickets (auto-routed to registered team), views own tickets and public content, reopens resolved tickets prior to closure.

Expired organization licenses restrict endpoints to read-only access. Suspended licenses or inactive/suspended teams reject access for non-`super_admin` accounts.

## Key API Endpoints

### Authentication & MFA
- `POST /api/auth/login`, `POST /api/auth/mfa/verify`, `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/change-password`
- `GET /api/auth/mfa`, `POST /api/auth/mfa/setup`, `POST /api/auth/mfa/enable`, `POST /api/auth/mfa/disable`, `POST /api/auth/mfa/recovery-codes`, `POST /api/auth/mfa/reset/:userId`

### Organizations & Licenses (`super_admin` / staff read)
- `GET /api/organizations`, `POST /api/organizations` (optional `teamName` creates initial team), `GET /api/organizations/summary`, `GET /api/organizations/:id`, `PATCH /api/organizations/:id`
- `GET /api/licenses/:organizationId`, `GET /api/licenses/:organizationId/history`, `PATCH /api/licenses/:organizationId/renew`, `PATCH /api/licenses/:organizationId/suspend`, `PATCH /api/licenses/:organizationId/reactivate`, `PATCH /api/licenses/:organizationId/user-limit`

### Support Teams (`/api/teams`) & Users (`/api/users`)
- `GET /api/teams`, `POST /api/teams` (`super_admin` atomic team + initial Team Lead), `GET /api/teams/:id`, `PATCH /api/teams/:id`, `PATCH /api/teams/:id/status` (`super_admin`)
- `GET /api/teams/:id/members`, `GET /api/teams/:id/assignment-candidates`, `GET /api/teams/:id/workload`
- `POST /api/teams/:id/members`, `POST /api/teams/:id/clients` (`administrator` own team only)
- `GET /api/users`, `GET /api/users/me`, `GET /api/users/:id`, `GET /api/users/organization/:organizationId`
- `POST /api/users/team-leads` (`super_admin`), `POST /api/users/organization/:organizationId/team-members`, `POST /api/users/organization/:organizationId` (`administrator` client registration)
- `PATCH /api/users/:id`, `PATCH /api/users/:id/status` (auto-reassigns active tickets to Team Lead when suspending/deactivating a `team_member`), `PATCH /api/users/:id/reset-password`

### Tickets & SLA (`/api/tickets`, `/api/sla`)
- `GET /api/tickets`, `GET /api/tickets/organization/:organizationId`, `GET /api/tickets/team/:teamId`
- `POST /api/tickets`, `GET /api/tickets/:id`, `PATCH /api/tickets/:id`, `PATCH /api/tickets/:id/assign`, `PATCH /api/tickets/:id/status`
- `POST /api/tickets/:id/resolve`, `POST /api/tickets/:id/review` (`decision: 'approve'|'rework'`, `close?`, `reason?`), `POST /api/tickets/:id/reopen`, `POST /api/tickets/:id/close` (`administrator` only)
- Use the dedicated `POST /api/tickets/:id/resolve` endpoint (not the generic status endpoint) with required `resolution` and `version`; optional `publicRemark` is client-visible and optional `internalNote` is staff-only.
- `GET /api/tickets/:id/messages`, `POST /api/tickets/:id/messages`, `POST /api/tickets/:id/internal-notes`, `GET /api/tickets/:id/history`, `GET /api/tickets/:id/attachments`, `POST /api/tickets/:id/attachments`, `GET /api/tickets/:id/attachments/:attachmentId/download`
- `GET /api/sla/:organizationId/policies`, `PUT /api/sla/:organizationId/policies/:priority`

### Dashboards & Notifications (`/api/dashboard`, `/api/notifications`)
- `GET /api/dashboard/summary`, `GET /api/dashboard/trends`, `GET /api/dashboard/sla`, `GET /api/dashboard/performance`, `GET /api/dashboard/organizations`, `GET /api/dashboard/team`, `GET /api/dashboard/teams`
- `GET /api/notifications`, `GET /api/notifications/unread-count`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/read-all`

## Request Validation & Attachment Limits
- Ticket lifecycle mutations enforce optimistic locking (`version`). `409 VERSION_CONFLICT` requires refreshing ticket details.
- Attachments: max `10 MiB` per file, `5` files per upload, `25 MiB` batch, `20` attachments per ticket; allowed extensions `.png`, `.jpg`, `.jpeg`, `.webp`, `.pdf`, `.txt`, `.log`, `.csv`.
