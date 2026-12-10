# NiteOps V2 - Database Backup and Recovery

## 1. Database Configuration

Local application database:

    niteops_v2

Isolated performance testing database:

    niteops_loadtest_v2

Runtime database role:

    niteops_runtime

Local migration database role:

    niteops_app

Production database names and credentials must be approved
by the company.

## 2. Database Security

The runtime account has restricted application permissions.

Verified restrictions include:

- No superuser privileges.
- No database creation privileges.
- No role creation privileges.
- No replication privileges.
- No row-level security bypass privileges.
- No application table ownership.
- No application table truncation privileges.
- Read-only access to the migration ledger.
- Read-only access to the license status view.

The application enforces organization isolation through
its authorization and business logic.

Audit and history tables currently retain runtime write
permissions. Tamper-resistant audit storage is not established.

## 3. Backup Procedure

Before applying database migrations:

1. Identify the approved database.
2. Verify the database server and account.
3. Stop application writes or arrange an approved backup window.
4. Create a PostgreSQL custom-format backup.
5. Verify the archive inventory.
6. Generate a SHA256 checksum.
7. Store the backup in a protected location.
8. Record the migration version and backup timestamp.

Example command:

    pg_dump -h localhost -p 5432 -U niteops_app -d niteops_v2 -Fc -f backup.dump

Archive inventory verification:

    pg_restore --list backup.dump

PowerShell checksum verification:

    Get-FileHash backup.dump -Algorithm SHA256

Use secure credential handling. Do not include passwords
in command arguments or committed scripts.

## 4. Restore Procedure

Restore verification must first use a separate database.

1. Verify the backup checksum.
2. Create an isolated restore database.
3. Configure required database roles.
4. Restore the backup into the isolated database.
5. Verify schema objects and migration history.
6. Verify expected record counts and data integrity.
7. Verify runtime permissions.
8. Verify application compatibility.
9. Obtain approval before any production restoration.

Example for an approved isolated restore database:

    pg_restore --exit-on-error --single-transaction -h localhost -p 5432 -U niteops_app -d niteops_restore_verification backup.dump

Do not overwrite or delete the active application database
without an approved recovery procedure.

## 5. Migration Safety

The migration runner verifies the existing migration
sequence and checksums.

Applied migrations must not be modified.

New migrations must use the next sequential migration
number.

Migration 018 was successfully applied to the normal local
application database.

Migration repeatability was verified.

## 6. Attachment Recovery

Database backups do not include physical attachment objects.

Attachment storage requires its own backup, retention and
recovery procedures.

The recovery worker uses durable upload tracking,
ownership tokens and recovery leases.

Successful cleanup schedules delayed rechecks.

Failed cleanup schedules retries with bounded backoff.

Existing registered attachments are excluded from recovery
claims.

Recovery tracking records currently have no final retention
expiry. A company-approved retention policy is required.

## 7. Backup Limitations

Database archives do not automatically include:

- PostgreSQL cluster-wide roles.
- External attachment objects.
- Environment files.
- External service credentials.
- Infrastructure configuration.

Backup encryption, access control, off-site retention,
recovery objectives and disaster recovery procedures must
be established by the company.

## 8. Local Verification

The latest pre-migration backup was created successfully.

Its archive inventory and SHA256 checksum were verified.

Migration 018 preserved the reported application record
counts.

A previous local backup restore exercise was completed.
The latest pre-018 archive has not been independently
restored during this checkpoint.