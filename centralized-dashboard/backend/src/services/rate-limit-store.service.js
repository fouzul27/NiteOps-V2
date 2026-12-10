import pool from '../config/database.js';
import { createHash } from 'node:crypto';

export class PostgresRateLimitStore {
    constructor(namespace) {
        if (!/^[a-z0-9_-]{1,50}$/.test(namespace)) {
            throw new Error('Invalid rate limit namespace');
        }

        this.namespace = namespace;
        this.localKeys = false;
    }

    init(options) {
        this.windowMs = options.windowMs;

        if (
            !Number.isSafeInteger(this.windowMs) ||
            this.windowMs <= 0
        ) {
            throw new Error('Invalid rate limit window');
        }
    }

    key(value) {
        const hash = createHash('sha256')
            .update(String(value))
            .digest('hex');

        return `${this.namespace}:${hash}`;
    }

    async increment(value) {
        const result = await pool.query(`
            INSERT INTO api_rate_limits (
                bucket_key,
                total_hits,
                reset_at
            )
            VALUES (
                $1,
                1,
                clock_timestamp()
                    + ($2::bigint * INTERVAL '1 millisecond')
            )
            ON CONFLICT (bucket_key)
            DO UPDATE SET
                total_hits = CASE
                    WHEN api_rate_limits.reset_at
                        <= clock_timestamp()
                    THEN 1
                    ELSE api_rate_limits.total_hits + 1
                END,
                reset_at = CASE
                    WHEN api_rate_limits.reset_at
                        <= clock_timestamp()
                    THEN clock_timestamp()
                        + ($2::bigint * INTERVAL '1 millisecond')
                    ELSE api_rate_limits.reset_at
                END
            RETURNING total_hits, reset_at
        `, [
            this.key(value),
            this.windowMs
        ]);

        return {
            totalHits: Number(result.rows[0].total_hits),
            resetTime: result.rows[0].reset_at
        };
    }

    async decrement(value) {
        await pool.query(`
            UPDATE api_rate_limits
            SET total_hits = GREATEST(total_hits - 1, 0)
            WHERE bucket_key = $1
              AND reset_at > clock_timestamp()
        `, [this.key(value)]);
    }

    async resetKey(value) {
        await pool.query(`
            DELETE FROM api_rate_limits
            WHERE bucket_key = $1
        `, [this.key(value)]);
    }
}

export async function cleanupRateLimits() {
    const result = await pool.query(`
        DELETE FROM api_rate_limits
        WHERE bucket_key IN (
            SELECT bucket_key
            FROM api_rate_limits
            WHERE reset_at < clock_timestamp()
                - INTERVAL '1 hour'
            ORDER BY reset_at
            LIMIT 5000
            FOR UPDATE SKIP LOCKED
        )
    `);

    return result.rowCount;
}

// Expired and revoked sessions are useless after a short grace period
// (kept for a week so recent activity can still be investigated).
export async function cleanupSessions() {
    const result = await pool.query(`
        DELETE FROM sessions
        WHERE id IN (
            SELECT id
            FROM sessions
            WHERE expires_at < clock_timestamp() - INTERVAL '7 days'
               OR revoked_at < clock_timestamp() - INTERVAL '7 days'
            LIMIT 5000
            FOR UPDATE SKIP LOCKED
        )
    `);

    return result.rowCount;
}
