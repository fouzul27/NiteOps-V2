-- Multi-factor login (TOTP) for administrators (finding L8).
--
-- user_mfa holds one authenticator enrolment per user. The shared secret is
-- stored encrypted (AES-256-GCM, key from MFA_ENCRYPTION_KEY), never in clear
-- text. A row with enabled_at NULL is an enrolment that was started but not
-- confirmed, and does not affect login.
--
-- last_used_step is the 30-second step of the last accepted code. A code is
-- only accepted for a later step, so a captured code cannot be replayed.
--
-- user_mfa_recovery_codes keeps single-use recovery codes as SHA-256 hashes.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS user_mfa (
    user_id UUID PRIMARY KEY
        REFERENCES users(id) ON DELETE CASCADE,
    secret_encrypted TEXT NOT NULL,
    enabled_at TIMESTAMPTZ,
    last_used_step BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    code_hash CHAR(64) NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT user_mfa_recovery_codes_unique
        UNIQUE (user_id, code_hash)
);

CREATE INDEX IF NOT EXISTS user_mfa_recovery_codes_user_idx
    ON user_mfa_recovery_codes (user_id)
    WHERE used_at IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE
ON user_mfa, user_mfa_recovery_codes
TO niteops_runtime;
