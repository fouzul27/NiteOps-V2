CREATE TABLE api_rate_limits (
    bucket_key VARCHAR(200) PRIMARY KEY,
    total_hits BIGINT NOT NULL CHECK (total_hits >= 0),
    reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX api_rate_limits_reset_idx
    ON api_rate_limits (reset_at);
