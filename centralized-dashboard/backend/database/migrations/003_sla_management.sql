CREATE TABLE sla_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    organization_id UUID NOT NULL
        REFERENCES organizations(id),

    priority VARCHAR(20) NOT NULL
        CHECK (priority IN (
            'low', 'medium', 'high', 'critical'
        )),

    first_response_minutes INTEGER NOT NULL
        CHECK (first_response_minutes > 0),

    resolution_minutes INTEGER NOT NULL
        CHECK (resolution_minutes > 0),

    warning_percentage INTEGER NOT NULL DEFAULT 80
        CHECK (warning_percentage BETWEEN 1 AND 99),

    pause_on_waiting_client BOOLEAN NOT NULL DEFAULT TRUE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        resolution_minutes >= first_response_minutes
    ),

    UNIQUE (organization_id, priority),
    UNIQUE (organization_id, id)
);

ALTER TABLE tickets
    ADD COLUMN sla_policy_id UUID,
    ADD COLUMN first_response_due_at TIMESTAMPTZ,
    ADD COLUMN resolution_due_at TIMESTAMPTZ,
    ADD COLUMN sla_paused_at TIMESTAMPTZ,
    ADD COLUMN sla_paused_seconds BIGINT
        NOT NULL DEFAULT 0
        CHECK (sla_paused_seconds >= 0),
    ADD COLUMN sla_first_response_minutes INTEGER
        CHECK (sla_first_response_minutes > 0),
    ADD COLUMN sla_resolution_minutes INTEGER
        CHECK (sla_resolution_minutes > 0),
    ADD COLUMN sla_warning_percentage INTEGER
        CHECK (sla_warning_percentage BETWEEN 1 AND 99),
    ADD COLUMN sla_pause_on_waiting_client BOOLEAN,

    ADD CONSTRAINT tickets_sla_policy_fk
        FOREIGN KEY (organization_id, sla_policy_id)
        REFERENCES sla_policies (organization_id, id);

CREATE INDEX tickets_response_due_idx
    ON tickets (
        organization_id,
        first_response_due_at
    )
    WHERE first_response_at IS NULL
        AND first_response_due_at IS NOT NULL
        AND status NOT IN ('resolved', 'closed');

CREATE INDEX tickets_resolution_due_idx
    ON tickets (
        organization_id,
        resolution_due_at
    )
    WHERE status NOT IN ('resolved', 'closed')
        AND resolution_due_at IS NOT NULL;

CREATE TABLE sla_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    organization_id UUID NOT NULL,
    ticket_id UUID NOT NULL,

    sla_type VARCHAR(30) NOT NULL
        CHECK (sla_type IN (
            'first_response',
            'resolution'
        )),

    event_type VARCHAR(30) NOT NULL
        CHECK (event_type IN (
            'warning',
            'breached',
            'met',
            'paused',
            'resumed',
            'recalculated'
        )),

    deadline_at TIMESTAMPTZ,
    details JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    FOREIGN KEY (organization_id, ticket_id)
        REFERENCES tickets (organization_id, id)
);

CREATE INDEX sla_events_ticket_idx
    ON sla_events (
        organization_id,
        ticket_id,
        created_at DESC
    );

CREATE INDEX sla_events_reporting_idx
    ON sla_events (
        organization_id,
        event_type,
        created_at DESC
    );

CREATE UNIQUE INDEX sla_events_deadline_unique
    ON sla_events (
        ticket_id,
        sla_type,
        event_type,
        deadline_at
    )
    WHERE event_type IN ('warning', 'breached', 'met')
        AND deadline_at IS NOT NULL;
