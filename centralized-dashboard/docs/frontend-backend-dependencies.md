# NiteOps V2 — Frontend-to-Backend Dependency Handover

This document records the backend capabilities, fields, and authorization policies identified during the Phase 3 UI/UX frontend revision that are not yet supported or differ from the current backend API contracts. Frontend changes alone cannot enable or alter these items without breaking backend authorization or fabricating data.

---

## 1. Department Field
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketDetails.jsx`, `centralized-dashboard/src/components/tickets/TicketTable.jsx`
- **Current API behaviour:** Ticket objects returned by `GET /api/tickets` and `GET /api/tickets/:id` do not include a `department` or `department_name` field.
- **Required endpoint or response field:** Add `department` (or `department_name` / `department_id`) to ticket detail and ticket list responses (and optionally `department` on ticket creation / requester user records).
- **Required permissions:** Readable by `super_admin`, `administrator`, assigned `team_member`, and ticket-owning `client` within tenant/team isolation rules.
- **Expected frontend behaviour:** Render `Department` alongside Organization and Category in `TicketDetails` metadata and optionally as a column/filter in ticket tables.
- **Business approval required:** Yes (schema/domain addition and requester directory mapping).

## 2. Appointment Information
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketDetails.jsx`, `centralized-dashboard/src/pages/DashboardPage.jsx`
- **Current API behaviour:** No appointment or scheduled callback resource or ticket field (`appointment_at`, `appointment_status`, `/api/tickets/:id/appointments`) is returned by the ticket or dashboard endpoints.
- **Required endpoint or response field:** Either ticket-level appointment fields (`appointment_at`, `appointment_location` / `appointment_mode`, `appointment_status`) on `GET /api/tickets/:id`, or a dedicated `/api/tickets/:id/appointments` resource.
- **Required permissions:** Read access for ticket-scoped `administrator`, assigned `team_member`, and owning `client`; create/update access restricted to authorized `administrator` / `team_member`.
- **Expected frontend behaviour:** Display scheduled appointment date/time and status in the Client portal and `TicketDetails` sidebar without fabricating schedule records.
- **Business approval required:** Yes (requires schema migration and workflow rules).

## 3. Technician Time Tracking
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketActions.jsx`, `centralized-dashboard/src/components/tickets/TicketDetails.jsx`, `centralized-dashboard/src/modules/service-desk/TechnicianWorkspace.jsx`
- **Current API behaviour:** No time-entry or work-log fields or endpoints (e.g., `time_spent_minutes`, `/api/tickets/:id/time-logs`) exist on the backend.
- **Required endpoint or response field:** `POST /api/tickets/:id/time-logs` and `GET /api/tickets/:id/time-logs` (or `total_time_minutes` summary on `GET /api/tickets/:id`).
- **Required permissions:** Log/edit own time entries for assigned `team_member` and team `administrator`; read access restricted to internal staff (`administrator`, `team_member`, `super_admin` read-only) — excluded from `client` responses.
- **Expected frontend behaviour:** Allow Technicians to log time spent during investigation/work and surface total logged effort on `TicketDetails`.
- **Business approval required:** Yes (new table/endpoints and billing/audit policy).

## 4. Manual Escalation
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketActions.jsx`, `centralized-dashboard/src/modules/service-desk/TechnicianWorkspace.jsx`
- **Current API behaviour:** No manual escalation endpoint or action (e.g., `POST /api/tickets/:id/escalate`) is implemented; only automatic SLA deadline tracking exists.
- **Required endpoint or response field:** `POST /api/tickets/:id/escalate` accepting an escalation reason/target and recording an audit history entry + notification.
- **Required permissions:** Authorized `team_member` (on assigned tickets) and `administrator` (on team tickets), blocked on read-only licenses or closed tickets.
- **Expected frontend behaviour:** Provide an explicit "Escalate" action with reason prompt in `TicketActions` and update ticket SLA/escalation indicators immediately.
- **Business approval required:** Yes (defines escalation routing targets and SLA/notification side effects).

## 5. Explicit `Escalated` SLA State
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketSLA.jsx`, `centralized-dashboard/src/components/tickets/ticketUtils.js`, `centralized-dashboard/src/components/tickets/TicketTable.jsx`, `centralized-dashboard/src/modules/service-desk/TechnicianWorkspace.jsx`
- **Current API behaviour:** Ticket list and dashboard SLA metrics expose `on_track`, `at_risk`, `breached`, `paused`, `met`, `completed_late`, `overdue`, and `not_configured` (derived from `first_response_due_at`, `resolution_due_at`, `sla_paused_at`, and `sla_warning_percentage`). There is no backend `escalated` boolean/timestamp or `sla_status: 'escalated'` state.
- **Required endpoint or response field:** `sla_escalated` / `escalated_at` field and explicit `'escalated'` enum value in `sla_status` and `GET /api/dashboard/sla`.
- **Required permissions:** Same visibility as `sla_status` across `super_admin`, `administrator`, `team_member`, and `client`.
- **Expected frontend behaviour:** Render an authoritative `Escalated` badge in ticket headers, ticket tables, and SLA breakdown cards rather than inferring escalation on the client.
- **Business approval required:** Yes (tied to automatic/manual escalation rules).

## 6. Technician Unassigned Queue Access
- **Affected frontend component:** `centralized-dashboard/src/modules/service-desk/TechnicianWorkspace.jsx`, `centralized-dashboard/src/pages/TicketsPage.jsx`, `centralized-dashboard/src/components/tickets/TicketFilters.jsx`
- **Current API behaviour:** `GET /api/tickets?queue=unassigned` returns `403 Forbidden` for `team_member` (Technicians); unassigned tickets are restricted to `administrator` (`Service Desk Admin`) and `super_admin`.
- **Required endpoint or response field:** If Technicians are expected to pull/claim tickets from their team's unassigned queue, allow `team_member` on `GET /api/tickets?queue=unassigned` scoped to their `team_id` (plus optional claim endpoint).
- **Required permissions:** `team_member` scoped strictly to their own `team_id` and active organization license.
- **Expected frontend behaviour:** Surface an "Authorized Unassigned Queue" tab/counter on the Technician dashboard and ticket filter bar without triggering `403` errors.
- **Business approval required:** Yes (material change to established RBAC / Service Desk Admin assignment model).

## 7. Technician Assignment Permissions
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketActions.jsx`, `centralized-dashboard/src/pages/TicketsPage.jsx`
- **Current API behaviour:** `PATCH /api/tickets/:id/assign` is restricted to `administrator` (`Service Desk Admin`). `team_member` requests return `403 Forbidden`.
- **Required endpoint or response field:** Update authorization on `PATCH /api/tickets/:id/assign` (or introduce `POST /api/tickets/:id/claim`) if Technicians should self-assign or reassign within their team.
- **Required permissions:** `team_member` scoped to tickets inside their own `team_id` (self-assign from unassigned or peer reassignment if approved).
- **Expected frontend behaviour:** Enable assignment controls in `TicketActions` for Technicians based on authoritative capability flags or role policy.
- **Business approval required:** Yes (material change to ticket assignment authority).

## 8. Technician Priority Permissions
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketActions.jsx`
- **Current API behaviour:** `PATCH /api/tickets/:id` (subject, description, category, priority updates) rejects `team_member` with `403 Forbidden`; only `administrator` (on team tickets) can update priority.
- **Required endpoint or response field:** Authorize `team_member` on `PATCH /api/tickets/:id` (specifically `priority`, or dedicated `PATCH /api/tickets/:id/priority`) for assigned tickets, and recompute SLA targets if policy dictates.
- **Required permissions:** `team_member` assigned to the ticket within active team/organization scope.
- **Expected frontend behaviour:** Expose the Priority selector in `TicketActions` for assigned Technicians.
- **Business approval required:** Yes (changing priority impacts SLA deadlines and reporting).

## 9. Native `Pending Approval` Lifecycle State
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/ticketUtils.js`, `centralized-dashboard/src/components/tickets/TicketStatusBadge.jsx`, `centralized-dashboard/src/components/tickets/TicketProgressTracker.jsx`, `centralized-dashboard/src/components/tickets/TicketActions.jsx`, `centralized-dashboard/src/pages/ResolutionReviewPage.jsx`
- **Current API behaviour:** The backend uses `new`, `assigned`, `in_progress`, `resolving`, `waiting_client`, `waiting_internal`, `resolved`, `reopened`, and `closed` with a separate `review_status` (`pending_review`, `approved`, `rework_requested`). Frontend currently presents `resolved` + `pending_review` as `Pending Approval` and hides `resolving` by labeling it `In Progress` in active UI while preserving backend enum values in API requests.
- **Required endpoint or response field:** Dedicated `pending_approval` workflow status (and deprecation/migration of `resolving`) across ticket schema, transition rules, validators, and dashboard summaries if native backend alignment is desired.
- **Required permissions:** Transition into approval by `team_member` / `administrator`; approval/closure or rework transition restricted to `administrator`; client reopen rules explicitly defined.
- **Expected frontend behaviour:** Map 1:1 to `OPEN → ASSIGNED → IN PROGRESS → PENDING USER → PENDING APPROVAL → RESOLVED → CLOSED` without aliasing `resolving` or combining `resolved` + `review_status`.
- **Business approval required:** Yes (database enum/check constraint migration and workflow transition change).

## 10. Technician Pending Approval Counts
- **Affected frontend component:** `centralized-dashboard/src/modules/service-desk/TechnicianWorkspace.jsx`, `centralized-dashboard/src/pages/TicketsPage.jsx`
- **Current API behaviour:** `GET /api/tickets?queue=pending_review` returns `403 Forbidden` for `team_member`. However, `GET /api/dashboard/summary` returns `reviews.pendingReview` scoped to the Technician's assigned tickets.
- **Required endpoint or response field:** Allow `team_member` to filter `GET /api/tickets?queue=pending_review` (scoped to their own `assigned_to_user_id`) so the "Pending Approval" dashboard metric can drill down directly into a matching filtered ticket list.
- **Required permissions:** `team_member` scoped to tickets where `assigned_to = req.user.id`.
- **Expected frontend behaviour:** Clicking the Technician "Pending Approval" highlight opens the pre-filtered list of their tickets awaiting closure review.
- **Business approval required:** Yes (or minor authorization policy adjustment matching `GET /api/dashboard/summary` scoping).

## 11. Authoritative SLA Status in Ticket Details
- **Affected frontend component:** `centralized-dashboard/src/components/tickets/TicketSLA.jsx`, `centralized-dashboard/src/components/tickets/TicketDetails.jsx`
- **Current API behaviour:** `GET /api/tickets` (list endpoint) computes and returns `sla_status`, whereas `GET /api/tickets/:id` (detail endpoint) returns raw timestamps (`first_response_due_at`, `resolution_due_at`, `first_responded_at`, `resolved_at`, `sla_paused_at`, `sla_paused_seconds`, `sla_warning_percentage`) without an authoritative precomputed `sla_status` string. Frontend derives detail view badges strictly from those backend timestamps and warning threshold.
- **Required endpoint or response field:** Include `sla_status` (and ideally `first_response_sla_state` / `resolution_sla_state` + `remaining_minutes`) directly in `GET /api/tickets/:id` using the same backend calculation as `GET /api/tickets` and `GET /api/dashboard/sla`.
- **Required permissions:** Identical to `GET /api/tickets/:id`.
- **Expected frontend behaviour:** Render backend-authoritative `sla_status` in `TicketDetails` header and `TicketSLA` panel without client-side clock drift.
- **Business approval required:** No (read-only response parity improvement; no business-rule change).

