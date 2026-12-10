-- Scale hardening (security and scalability assessment, findings M2, M3, M4).
--
-- M2  Idle timeout for sessions: record when a session was last used so the
--     API can expire idle sessions without forcing everyone to log in again
--     each hour. Existing rows start "seen now".
-- M3  An index for the session cleanup worker.
-- M4  Rate-limit counters are disposable, so stop writing them to the WAL and
--     make the hot-row updates cheaper.

ALTER TABLE sessions
    ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW();

-- Cleanup scans expired and revoked rows; both predicates are covered.
CREATE INDEX IF NOT EXISTS sessions_revoked_idx
    ON sessions (revoked_at)
    WHERE revoked_at IS NOT NULL;

-- Counters are rebuilt on demand and may be lost in a crash without harm.
ALTER TABLE api_rate_limits SET UNLOGGED;

-- Leave room on each page for HOT updates of the same counter row and let
-- autovacuum keep up with the churn.
ALTER TABLE api_rate_limits SET (
    fillfactor = 70,
    autovacuum_vacuum_scale_factor = 0.01,
    autovacuum_vacuum_threshold = 200,
    autovacuum_analyze_scale_factor = 0.05
);
