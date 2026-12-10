CREATE TABLE organizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(200) NOT NULL,
    email VARCHAR(254) NOT NULL,
    phone VARCHAR(30),
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'suspended', 'inactive')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES organizations(id),
    name VARCHAR(150) NOT NULL,
    username VARCHAR(100) NOT NULL,
    email VARCHAR(254) NOT NULL,
    password_hash TEXT NOT NULL,
    role VARCHAR(20) NOT NULL
        CHECK (role IN ('super_admin', 'administrator', 'client')),
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'inactive', 'suspended')),
    must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT valid_role_organization CHECK (
        (role = 'super_admin' AND organization_id IS NULL)
        OR
        (role IN ('administrator', 'client')
         AND organization_id IS NOT NULL)
    ),

    UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX users_username_unique
    ON users (LOWER(username));

CREATE UNIQUE INDEX users_email_unique
    ON users (LOWER(email));

CREATE UNIQUE INDEX one_administrator_per_organization
    ON users (organization_id)
    WHERE role = 'administrator';

CREATE INDEX users_organization_idx
    ON users (organization_id, status);

CREATE TABLE organization_licenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL UNIQUE
        REFERENCES organizations(id),
    license_code UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    starts_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
    max_users INTEGER CHECK (max_users > 0),
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT valid_license_period
        CHECK (expires_at > starts_at)
);

CREATE INDEX licenses_expiry_idx
    ON organization_licenses (expires_at);

CREATE TABLE license_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    license_id UUID NOT NULL
        REFERENCES organization_licenses(id),
    performed_by UUID NOT NULL REFERENCES users(id),
    action VARCHAR(30) NOT NULL
        CHECK (action IN (
            'created', 'renewed', 'suspended',
            'reactivated', 'modified'
        )),
    previous_values JSONB,
    new_values JSONB,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX license_history_lookup_idx
    ON license_history (license_id, created_at DESC);

CREATE TABLE sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT valid_session_period
        CHECK (expires_at > created_at)
);

CREATE INDEX sessions_user_idx
    ON sessions (user_id);

CREATE INDEX sessions_expiry_idx
    ON sessions (expires_at);

CREATE VIEW organization_license_status AS
SELECT
    id,
    organization_id,
    license_code,
    starts_at,
    expires_at,
    max_users,
    CASE
        WHEN is_suspended THEN 'suspended'
        WHEN NOW() < starts_at THEN 'scheduled'
        WHEN NOW() >= expires_at THEN 'expired'
        WHEN expires_at <= NOW() + INTERVAL '7 days'
            THEN 'expiring_soon'
        ELSE 'active'
    END AS license_status,
    GREATEST(
        0,
        CEIL(EXTRACT(EPOCH FROM (expires_at - NOW())) / 86400)
    )::INTEGER AS remaining_days
FROM organization_licenses;
