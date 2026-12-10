import React, { useEffect, useState } from 'react';
import {
    deriveOverallSlaState,
    formatDurationMinutes,
    formatRemainingMs,
    formatTicketDate,
    getMilestoneState,
    SLA_STATE_LABELS
} from './ticketUtils.js';

function stateLabel(state) {
    return SLA_STATE_LABELS[state] || 'Unknown';
}

export default function TicketSLA({ ticket, compact = false, badgeOnly = false }) {
    const [now, setNow] = useState(() => Date.now());
    const shouldTick = Boolean(
        !compact &&
        !badgeOnly &&
        ticket?.sla_policy_id &&
        !ticket?.sla_paused_at &&
        !['resolved', 'closed'].includes(ticket?.status)
    );

    useEffect(() => {
        if (!shouldTick) return undefined;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
    }, [shouldTick, ticket?.id, ticket?.version]);

    if (compact || badgeOnly) {
        const state = deriveOverallSlaState(ticket);
        return (
            <span className={`ticket-sla-state ${state}`}>
                {stateLabel(state)}
            </span>
        );
    }

    const overallState = deriveOverallSlaState(ticket, now);
    const firstResponse = getMilestoneState(
        ticket,
        ticket.first_response_due_at,
        ticket.first_response_at,
        Number(ticket.sla_first_response_minutes),
        now
    );
    const resolution = getMilestoneState(
        ticket,
        ticket.resolution_due_at,
        ticket.resolved_at,
        Number(ticket.sla_resolution_minutes),
        now
    );
    const pauseOnWaiting = ticket.sla_pause_on_waiting_client === true;

    return (
        <section className="ticket-panel" aria-labelledby="ticket-sla-heading">
            <div className="ticket-section-heading">
                <div>
                    <h2 id="ticket-sla-heading">Service levels (SLA)</h2>
                    <p className="ticket-panel-description">
                        Policy targets and milestone tracking for this ticket.
                    </p>
                </div>
                <span className={`ticket-sla-state ${overallState}`}>
                    {stateLabel(overallState)}
                </span>
            </div>

            {!ticket.sla_policy_id ? (
                <p className="ticket-empty" style={{ marginTop: '14px' }}>
                    No active SLA policy was configured when this ticket was created.
                </p>
            ) : (
                <div className="ticket-sla-list">
                    <SlaItem
                        title="Response target"
                        state={firstResponse.state}
                        remainingMs={firstResponse.remainingMs}
                        deadline={ticket.first_response_due_at}
                        completedAt={ticket.first_response_at}
                        targetMinutes={Number(ticket.sla_first_response_minutes)}
                    />
                    <SlaItem
                        title="Resolution target"
                        state={resolution.state}
                        remainingMs={resolution.remainingMs}
                        deadline={ticket.resolution_due_at}
                        completedAt={ticket.resolved_at}
                        targetMinutes={Number(ticket.sla_resolution_minutes)}
                    />
                </div>
            )}

            {ticket.sla_paused_at && (
                <p className="ticket-sla-pause" role="status">
                    SLA clock paused since {formatTicketDate(ticket.sla_paused_at)}.
                    {pauseOnWaiting ? ' Policy pauses automatically while Pending User.' : ''}
                </p>
            )}
            {Number(ticket.sla_paused_seconds) > 0 && !ticket.sla_paused_at && (
                <p className="ticket-panel-description" style={{ marginTop: '10px' }}>
                    Total paused duration: {formatDurationMinutes(Number(ticket.sla_paused_seconds) / 60)}
                </p>
            )}
        </section>
    );
}

function SlaItem({
    title,
    state,
    remainingMs,
    deadline,
    completedAt,
    targetMinutes
}) {
    return (
        <div className={`ticket-sla-item ${state}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <strong style={{ margin: 0 }}>{title}</strong>
                <span className={`ticket-sla-state ${state}`}>
                    {stateLabel(state)}
                </span>
            </div>
            {Number.isFinite(targetMinutes) && targetMinutes > 0 && (
                <small>Target window: {formatDurationMinutes(targetMinutes)}</small>
            )}
            {completedAt ? (
                <small>Completed: {formatTicketDate(completedAt)}</small>
            ) : (
                <>
                    <small>Due: {formatTicketDate(deadline)}</small>
                    {remainingMs !== null && (
                        <small style={{ fontWeight: 600 }}>
                            {state === 'paused'
                                ? `Paused (${formatRemainingMs(remainingMs)} when paused)`
                                : formatRemainingMs(remainingMs)}
                        </small>
                    )}
                </>
            )}
        </div>
    );
}
