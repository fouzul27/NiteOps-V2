# NiteOps V2 - Backend Handover

## 1. Project Overview

NiteOps V2 is a centralized, multi-organization service desk
platform developed for NSK Groups - NitechSpark Division.

The platform provides centralized administration, organization
management, license management, customer support, ticket
management, SLA monitoring and notifications.

Version: 2.0.0
Development branch: niteops-v2

## 2. Technology Stack

- Node.js
- Express.js
- PostgreSQL
- JWT authentication
- bcrypt password hashing
- Zod request validation
- Helmet HTTP security
- AWS S3-compatible attachment storage
- ClamAV malware scanning

## 3. User Roles

### Super Admin

- Manage the entire platform.
- Register and manage organizations.
- Manage organization licenses.
- Manage authorized user accounts.
- Monitor tickets across organizations.
- Access centralized dashboard and reporting.
- Monitor SLA performance.

### Administrator

- Manage authorized organization users.
- Manage organization support tickets.
- Assign and update tickets.
- Communicate with clients.
- Add internal support notes.
- Resolve support requests.
- Manage organization SLA policies.
- Access organization-level reporting.

### Client

- Submit support requests.
- View authorized personal tickets.
- Communicate with support administrators.
- Upload permitted attachments.
- Track ticket progress.
- Reopen or close eligible resolved tickets.
- Receive notifications.

## 4. Backend Modules

### Authentication and Authorization

- Single login system.
- Role-based access control.
- Password hashing and validation.
- Mandatory password change support.
- Session management and revocation.
- HTTP-only authentication cookies.
- Organization-level access restrictions.
- Login rate limiting.
- CSRF protection.

### Organization Management

- Organization registration.
- Organization details and status management.
- Organization-level user isolation.
- Centralized organization monitoring.

### License Management

- Organization license assignment.
- License validity monitoring.
- License renewal.
- License suspension and reactivation.
- User limit management.
- License history.
- License expiration notifications.
- Read-only restrictions for applicable expired licenses.

### User Management

- Role-based account management.
- Organization user management.
- Account activation and deactivation.
- Password reset.
- Profile management.
- License-based user limits.
- `POST /api/users/organization/:organizationId` is restricted to active Organization Administrators creating clients in their own organization. Super Admin and Client requests receive HTTP 403. The endpoint continues to enforce organization and license access, user capacity, and client-creation audit logging. The request body contains `name`, `username`, `email`, and `password`; role, status, organization association, and initial password-change requirement are controlled by the backend.

### Ticket Management

- Ticket creation.
- Ticket listing and filtering.
- Ticket assignment.
- Priority and impact management.
- Ticket updates.
- Public communication.
- Internal support notes.
- Ticket history.
- Ticket resolution.
- Ticket reopening.
- Ticket closure.
- Optimistic concurrency protection.

Ticket write permissions are role-scoped at both the route and service
layers. Super Admins may monitor tickets across organizations, including
authorized conversations, internal notes, attachments and activity history,
but cannot create or modify tickets. Organization Administrators may manage
tickets only within their own organization. Clients may create and access
their own tickets, send public replies, upload public attachments, and reopen
or close resolved tickets where the lifecycle permits. Only Organization
Administrators may assign tickets, edit ticket fields, change status, resolve
tickets, create internal notes, or upload internal attachments. Unauthorized
write requests return `403 ACCESS_DENIED`.

## 5. Ticket Lifecycle

Supported ticket states:

- new
- assigned
- in_progress
- waiting_client
- waiting_internal
- resolved
- reopened
- closed

Ticket transitions are controlled by role permissions,
current ticket status and version checks.

Closed tickets are terminal.

## 6. SLA Management

- Organization-specific SLA policies.
- Priority-based response deadlines.
- Resolution deadlines.
- SLA warning events.
- SLA breach events.
- SLA monitoring.
- Notification deduplication.
- SLA reporting.

## 7. Attachment Management

- Attachment upload and download.
- File type and size restrictions.
- Maximum individual file size: 10 MiB.
- Maximum upload batch: five files and 25 MiB.
- Maximum attachments per ticket: 20.
- SHA256 integrity verification.
- Public and internal attachment visibility.
- Organization and ticket access validation.
- Malware scanner integration.
- Durable upload tracking.
- Recovery ownership tokens.
- Recovery leases and retry scheduling.
- Storage outage protection.

Local attachment storage is supported for development.

Production requires S3-compatible storage and ClamAV scanning.

## 8. Notifications

- Ticket-related notifications.
- License expiration notifications.
- SLA warning and breach notifications.
- Read and unread notification management.
- Notification deduplication.

## 9. Dashboard and Reporting

- Dashboard summary.
- Ticket trends.
- SLA reporting.
- Performance reporting.
- Organization reporting.
- Role-based data visibility.

## 10. Database Architecture

PostgreSQL is the primary database.

The backend currently contains 18 sequential database
migrations and 16 application tables.

Application tables:

- api_rate_limits
- attachment_upload_tracking
- attachments
- audit_logs
- license_history
- notifications
- organization_licenses
- organizations
- schema_migrations
- sessions
- sla_events
- sla_policies
- ticket_history
- ticket_messages
- tickets
- users

Database view:

- organization_license_status

Database runtime and migration credentials are separated.

## 11. Background Services

The backend contains four background services:

- License notification worker.
- SLA monitoring worker.
- Rate-limit cleanup worker.
- Attachment recovery worker.

Workers include concurrency protection and shutdown handling.

Attachment recovery processes up to 20 records per cycle,
with a maximum cleanup concurrency of two.

## 12. Application Structure

- src/config: Application configuration.
- src/routes: API route definitions.
- src/middleware: Authentication and security middleware.
- src/services: Business logic.
- src/workers: Background processing.
- src/utils: Shared utilities.
- database/migrations: Database schema migrations.
- tests: Backend verification scripts.
- scripts: Administrative utilities.
- docs: Backend documentation.

## 13. Development Scope

The V2 backend focuses on service desk functionality.

External monitoring integrations are not part of the current
service desk development scope.

Frontend integration and production deployment are separate
delivery activities.