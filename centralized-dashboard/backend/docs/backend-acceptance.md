# NiteOps V2 - Backend Development Acceptance

Date: 8 December 2026

## 1. Acceptance Scope

This document records local backend development verification.

It does not certify production deployment readiness,
independent security compliance or company approval.

## 2. Completed Development Areas

- Authentication and session management.
- Role-based authorization.
- Organization management.
- License management.
- User management.
- Ticket management and lifecycle.
- Public replies and internal notes.
- Ticket history.
- SLA management.
- Notifications.
- Attachment management.
- Attachment recovery.
- Dashboard reporting.
- Database migrations and permissions.
- Background worker lifecycle management.
- Production environment templates.
- Configurable server binding.

## 3. Database Verification

- Database migrations: 18 of 18.
- Application tables verified: 16 of 16.
- Migration repeatability: passed.
- Runtime role restrictions: passed.
- Migration ledger protection: passed.
- Database backup checksum: passed.

Normal local database counts after migration:

- Users: 14.
- Organizations: 13.
- Tickets: 0.
- Recovery records: 71.
- Session records: 31.

Session records are not necessarily active sessions.

## 4. Storage and Scanner Verification

Successful local checks: 19.

Verified:

- Attachment storage and retrieval.
- File integrity.
- Overwrite protection.
- Unsafe path rejection.
- Production storage restrictions.
- Production scanner restrictions.
- Simulated scanner responses.
- Scanner timeout handling.

Actual production S3 connectivity and ClamAV detection
remain unverified.

## 5. Background Services Verification

Successful checks: 22.

Verified:

- Worker execution and lifecycle.
- License and SLA distributed locking.
- Rate-limit cleanup.
- Recovery batch and concurrency limits.
- Storage outage cooldown.
- Active recovery shutdown handling.
- Database connection cleanup.

Isolated database preservation:

- Tickets: 1180.
- Users: 164.
- Recovery records: 71.

License and SLA cycles found no eligible records during
the latest lifecycle verification.

Attachment recovery used synthetic dependencies.

Long-duration combined worker reliability remains unverified.

## 6. Application Startup Verification

- Backend source syntax: 62 files passed before binding change.
- Modified server source syntax: passed.
- Direct runtime dependencies installed: 13.
- Actual backend startup: passed.
- Loopback-only binding: passed.
- HTTP operational checks: 22 passed.
- Unauthorized endpoint checks: seven passed.
- Health endpoint: passed.
- Readiness endpoint: passed.
- HTTP security headers: passed.
- CORS protection: passed.
- CSRF protection: passed.
- Invalid request handling: passed.

Server listener closure was confirmed.

Complete graceful shutdown logs, process exit status and
temporary startup storage cleanup were not independently
confirmed in the latest output.

## 7. Performance Verification

Previous isolated workload verification included:

- Up to 150 simulated authenticated users.
- 50,986 sustained read-workload requests.
- Zero reported failures in those read workloads.
- 13,068 requests in a five-minute mixed workload.
- Zero reported failures in that mixed workload.
- Database connection and deadlock monitoring.
- Database index and query optimization.
- Message retrieval performance verification.

Simulated users are not equivalent to 150 simultaneous
in-flight requests.

Mixed workflow writes were concentrated near the beginning
of the workload.

Sustained mixed-write performance remains unverified.

The experimental database pool size of 15 is provisional.
The production template uses a conservative pool size of 10.

Final capacity depends on the selected infrastructure.

## 8. Outstanding Requirements

Before production acceptance:

- Company hosting and domain approval.
- Live S3 configuration and verification.
- Live ClamAV configuration and verification.
- HTTPS and production cookie verification.
- Database TLS and production credential isolation.
- Dependency vulnerability assessment.
- CI pipeline verification.
- Agent signing-key rotation confirmation.
- Backup encryption and retention policies.
- Production backup restoration exercise.
- Recovery record retention policy.
- Audit log tamper-resistance review.
- Sustained mixed-write capacity verification.
- Complete production shutdown verification.
- Frontend integration and end-to-end acceptance.

## 9. Development Status

Core service desk backend functionality is implemented.

Local development verification has passed within the
documented scope and limitations.

Final repository checkpoint and company review are pending.

Production deployment requires separate approval and
environment-specific acceptance.