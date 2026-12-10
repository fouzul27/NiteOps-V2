CREATE SEQUENCE ticket_number_seq START WITH 1001;

CREATE TABLE tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),

    ticket_number BIGINT NOT NULL UNIQUE
        DEFAULT nextval('ticket_number_seq'),

    created_by UUID NOT NULL,
    assigned_to UUID,

    subject VARCHAR(250) NOT NULL,
    description TEXT NOT NULL,
    category VARCHAR(100),

    priority VARCHAR(20) NOT NULL DEFAULT 'medium'
        CHECK (priority IN (
            'low', 'medium', 'high', 'critical'
        )),

    impact VARCHAR(20) NOT NULL DEFAULT 'medium'
        CHECK (impact IN ('low', 'medium', 'high')),

    status VARCHAR(30) NOT NULL DEFAULT 'new'
        CHECK (status IN (
            'new',
            'assigned',
            'in_progress',
            'waiting_client',
            'waiting_internal',
            'resolved',
            'reopened',
            'closed'
        )),

    resolution TEXT,
    first_response_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,

    reopen_count INTEGER NOT NULL DEFAULT 0
        CHECK (reopen_count >= 0),

    version INTEGER NOT NULL DEFAULT 1
        CHECK (version > 0),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (organization_id, id),

    FOREIGN KEY (organization_id, created_by)
        REFERENCES users (organization_id, id),

    FOREIGN KEY (organization_id, assigned_to)
        REFERENCES users (organization_id, id)
);

CREATE INDEX tickets_org_status_idx
    ON tickets (organization_id, status, created_at DESC);

CREATE INDEX tickets_org_priority_idx
    ON tickets (organization_id, priority);

CREATE INDEX tickets_creator_idx
    ON tickets (organization_id, created_by, created_at DESC);

CREATE INDEX tickets_assignee_idx
    ON tickets (organization_id, assigned_to, status);

CREATE INDEX tickets_updated_idx
    ON tickets (organization_id, updated_at DESC);

CREATE INDEX tickets_search_idx
    ON tickets USING GIN (
        to_tsvector(
            'simple',
            subject || ' ' || description
        )
    );

CREATE TABLE ticket_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    ticket_id UUID NOT NULL,
    author_id UUID NOT NULL REFERENCES users(id),

    message TEXT NOT NULL
        CHECK (LENGTH(TRIM(message)) > 0),

    visibility VARCHAR(20) NOT NULL DEFAULT 'public'
        CHECK (visibility IN ('public', 'internal')),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (organization_id, ticket_id, id),

    FOREIGN KEY (organization_id, ticket_id)
        REFERENCES tickets (organization_id, id)
);

CREATE INDEX ticket_messages_lookup_idx
    ON ticket_messages (
        organization_id, ticket_id, created_at
    );

CREATE TABLE ticket_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    ticket_id UUID NOT NULL,
    performed_by UUID NOT NULL REFERENCES users(id),

    action VARCHAR(50) NOT NULL,
    previous_values JSONB,
    new_values JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    FOREIGN KEY (organization_id, ticket_id)
        REFERENCES tickets (organization_id, id)
);

CREATE INDEX ticket_history_lookup_idx
    ON ticket_history (
        organization_id, ticket_id, created_at DESC
    );

CREATE TABLE attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    ticket_id UUID NOT NULL,
    message_id UUID,
    uploaded_by UUID NOT NULL REFERENCES users(id),

    original_filename VARCHAR(255) NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    mime_type VARCHAR(150) NOT NULL,

    size_bytes BIGINT NOT NULL
        CHECK (size_bytes > 0),

    visibility VARCHAR(20) NOT NULL DEFAULT 'public'
        CHECK (visibility IN ('public', 'internal')),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    FOREIGN KEY (organization_id, ticket_id)
        REFERENCES tickets (organization_id, id),

    FOREIGN KEY (organization_id, ticket_id, message_id)
        REFERENCES ticket_messages (
            organization_id, ticket_id, id
        )
);

CREATE INDEX attachments_ticket_idx
    ON attachments (organization_id, ticket_id);

CREATE INDEX attachments_message_idx
    ON attachments (organization_id, ticket_id, message_id);
