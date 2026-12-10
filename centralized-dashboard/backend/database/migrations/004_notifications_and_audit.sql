CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    organization_id UUID REFERENCES organizations(id),
    user_id UUID NOT NULL REFERENCES users(id),
    ticket_id UUID,

    notification_type VARCHAR(50) NOT NULL
        CHECK (notification_type IN (
            'ticket_created',
            'ticket_assigned',
            'ticket_updated',
            'ticket_reply',
            'ticket_resolved',
            'ticket_reopened',
            'ticket_closed',
            'sla_warning',
            'sla_breached',
            'license_expiring',
            'license_expired',
            'license_renewed',
            'system'
        )),

    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,

    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    read_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        (is_read = FALSE AND read_at IS NULL)
        OR
        (is_read = TRUE AND read_at IS NOT NULL)
    ),

    CHECK (
        ticket_id IS NULL OR organization_id IS NOT NULL
    ),

    FOREIGN KEY (organization_id, ticket_id)
        REFERENCES tickets (organization_id, id)
);

CREATE INDEX notifications_user_idx
    ON notifications (user_id, created_at DESC);

CREATE INDEX notifications_unread_idx
    ON notifications (user_id, created_at DESC)
    WHERE is_read = FALSE;

CREATE INDEX notifications_org_idx
    ON notifications (organization_id, created_at DESC);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    organization_id UUID REFERENCES organizations(id),
    actor_id UUID REFERENCES users(id),

    action VARCHAR(100) NOT NULL,
    resource_type VARCHAR(100) NOT NULL,
    resource_id UUID,

    outcome VARCHAR(20) NOT NULL DEFAULT 'success'
        CHECK (outcome IN (
            'success', 'failure', 'denied'
        )),

    previous_values JSONB,
    new_values JSONB,
    metadata JSONB,

    ip_address INET,
    user_agent TEXT,
    request_id UUID,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX audit_logs_org_idx
    ON audit_logs (organization_id, created_at DESC);

CREATE INDEX audit_logs_actor_idx
    ON audit_logs (actor_id, created_at DESC);

CREATE INDEX audit_logs_resource_idx
    ON audit_logs (resource_type, resource_id, created_at DESC);

CREATE INDEX audit_logs_action_idx
    ON audit_logs (action, created_at DESC);

CREATE INDEX audit_logs_request_idx
    ON audit_logs (request_id);

CREATE INDEX audit_logs_created_idx
    ON audit_logs (created_at DESC);
