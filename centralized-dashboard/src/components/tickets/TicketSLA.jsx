import React from 'react';
import { formatTicketDate } from './ticketUtils.js';

function getMilestoneState(ticket, deadline, completedAt, now) {
    if (!ticket.sla_policy_id || !deadline) return 'not_configured';

    if (completedAt) {
        return new Date(completedAt).getTime() <= new Date(deadline).getTime()
            ? 'completed_on_time'
            : 'completed_overdue';
    }

    if (ticket.sla_paused_at) return 'paused';
    return now > new Date(deadline).getTime() ? 'overdue' : 'on_track';
}

function stateLabel(state) {
    const labels = {
        completed: 'Completed',
        not_configured: 'Not configured',
        breached: 'Breached',
        paused: 'Paused',
        at_risk: 'At risk',
        on_track: 'On track',
        overdue: 'Overdue',
        completed_on_time: 'Completed on time',
        completed_overdue: 'Completed overdue'
    };
    return labels[state] || 'Unknown';
}

export default function TicketSLA({ ticket, compact = false }) {
    if (compact) {
        const state = ticket.sla_status || 'not_configured';
        return (
            <span className={`ticket-sla-state ${state}`}>
                {stateLabel(state)}
            </span>
        );
    }

    const now = Date.now();
    const firstResponseState = getMilestoneState(
        ticket,
        ticket.first_response_due_at,
        ticket.first_response_at,
        now
    );
    const resolutionState = getMilestoneState(
        ticket,
        ticket.resolution_due_at,
        ticket.resolved_at,
        now
    );
    const pauseOnWaiting = ticket.sla_pause_on_waiting_client === true;

    return (
        <section className="ticket-panel" aria-labelledby="ticket-sla-heading">
            <h2 id="ticket-sla-heading">Service levels</h2>
            <p className="ticket-panel-description">
                Deadlines and outcomes returned for this ticket.
            </p>
            <div className="ticket-sla-list">
                <SlaItem
                    title="First response"
                    state={firstResponseState}
                    deadline={ticket.first_response_due_at}
                    completedAt={ticket.first_response_at}
                    targetMinutes={ticket.sla_first_response_minutes}
                />
                <SlaItem
                    title="Resolution"
                    state={resolutionState}
                    deadline={ticket.resolution_due_at}
                    completedAt={ticket.resolved_at}
                    targetMinutes={ticket.sla_resolution_minutes}
                />
            </div>
            {ticket.sla_paused_at && (
                <p className="ticket-sla-pause" role="status">
                    SLA paused since {formatTicketDate(ticket.sla_paused_at)}.
                    {pauseOnWaiting ? ' This policy pauses while waiting for the client.' : ''}
                </p>
            )}
        </section>
    );
}

function SlaItem({
    title,
    state,
    deadline,
    completedAt,
    targetMinutes
}) {
    return (
        <div className={`ticket-sla-item ${state}`}>
            <strong>{title}</strong>
            <span className={`ticket-sla-state ${state}`}>
                {stateLabel(state)}
            </span>
            <small>Deadline: {formatTicketDate(deadline)}</small>
            {completedAt && (
                <small>Completed: {formatTicketDate(completedAt)}</small>
            )}
            {targetMinutes !== null && targetMinutes !== undefined && (
                <small>Configured target: {targetMinutes} minutes</small>
            )}
        </div>
    );
}
