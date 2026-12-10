import React from 'react';
import { Check, Clock, RotateCcw } from 'lucide-react';
import TicketStatusBadge from './TicketStatusBadge.jsx';
import { formatTicketDate, formatTicketStatus } from './ticketUtils.js';

const TRACKER_STAGES = [
    { key: 'new', label: 'New' },
    { key: 'assigned', label: 'Assigned' },
    { key: 'in_progress', label: 'In Progress' },
    { key: 'resolving', label: 'Resolving' },
    { key: 'resolved', label: 'Resolved' },
    { key: 'closed', label: 'Closed' }
];

const STAGE_INDEX = Object.freeze({
    new: 0,
    assigned: 1,
    in_progress: 2,
    resolving: 3,
    resolved: 4,
    closed: 5
});

function buildStageModel(ticket, timeline) {
    const events = Array.isArray(timeline) ? timeline : [];
    let lastReopenIndex = -1;
    for (let index = events.length - 1; index >= 0; index--) {
        if (events[index]?.action === 'ticket_reopened') {
            lastReopenIndex = index;
            break;
        }
    }

    const currentCycle = lastReopenIndex >= 0
        ? events.slice(lastReopenIndex + 1)
        : events;

    const assignedEvent = events.find(event => event.action === 'ticket_assigned');
    const inProgressEvent = currentCycle.find(event => event.status === 'in_progress');
    const resolvingEvent = currentCycle.find(event => event.status === 'resolving');

    let lastWorkStage = 'in_progress';
    for (const event of currentCycle) {
        if (event.status === 'in_progress' || event.status === 'resolving') {
            lastWorkStage = event.status;
        }
    }

    const hasAssigned = Boolean(
        ticket.assigned_at || ticket.assigned_to || ticket.team_id || assignedEvent
    );

    const timestamps = {
        new: ticket.created_at || null,
        assigned: ticket.assigned_at || assignedEvent?.created_at || null,
        in_progress: inProgressEvent?.created_at || null,
        resolving: resolvingEvent?.created_at || null,
        resolved: ticket.resolved_at || null,
        closed: ticket.closed_at || null
    };

    const status = ticket.status;
    let mode = 'normal';
    let activeIndex = STAGE_INDEX[status] ?? 0;

    if (status === 'reopened') {
        mode = 'rework';
        activeIndex = 2;
    } else if (status === 'waiting_client' || status === 'waiting_internal') {
        mode = 'paused';
        activeIndex = lastWorkStage === 'resolving' ? 3 : 2;
    }

    return TRACKER_STAGES.map((stage, index) => {
        let state = 'pending';
        let subLabel = 'Pending';

        if (status === 'closed') {
            state = 'completed';
            subLabel = index === 5 ? 'Finalized' : 'Completed';
        } else if (mode === 'rework') {
            if (index === 0 || (index === 1 && hasAssigned)) {
                state = 'completed';
                subLabel = 'Completed';
            } else if (index === 2) {
                state = 'rework';
                subLabel = ticket.review_status === 'rework_requested'
                    ? 'Rework requested'
                    : 'Reopened';
            }
        } else if (mode === 'paused') {
            if (index < activeIndex) {
                state = (index === 1 && !hasAssigned) ? 'pending' : 'completed';
                subLabel = state === 'completed' ? 'Completed' : 'Pending';
            } else if (index === activeIndex) {
                state = 'paused';
                subLabel = formatTicketStatus(status);
            }
        } else if (index < activeIndex) {
            state = 'completed';
            subLabel = 'Completed';
        } else if (index === activeIndex) {
            state = 'current';
            subLabel = status === 'resolved'
                ? formatTicketStatus(status, ticket.review_status)
                : 'Current stage';
        }

        const timestamp = state === 'pending' ? null : timestamps[stage.key];

        return {
            ...stage,
            index,
            state,
            subLabel,
            timestamp
        };
    });
}

function getLatestPublicUpdate(ticket, timeline) {
    const events = Array.isArray(timeline) ? timeline : [];
    for (let index = events.length - 1; index >= 0; index--) {
        const entry = events[index];
        if (entry?.public_remark) {
            return {
                text: entry.public_remark,
                createdAt: entry.created_at
            };
        }
    }
    if (ticket.review_reason && ticket.status === 'reopened') {
        return {
            text: ticket.review_reason,
            createdAt: ticket.reviewed_at || ticket.updated_at
        };
    }
    return null;
}

export default function TicketProgressTracker({ ticket, timeline }) {
    const stages = buildStageModel(ticket, timeline);
    const latestPublic = getLatestPublicUpdate(ticket, timeline);

    let stateCallout = '';
    let stateTone = 'info';

    if (ticket.status === 'waiting_client') {
        stateTone = 'warning';
        stateCallout = 'Progress is paused awaiting a response or additional details from you.';
    } else if (ticket.status === 'waiting_internal') {
        stateTone = 'warning';
        stateCallout = 'Progress is temporarily paused while the support team resolves an internal dependency.';
    } else if (ticket.status === 'reopened') {
        stateTone = 'warning';
        stateCallout = ticket.review_status === 'rework_requested'
            ? 'This ticket was returned for rework and requires updated resolution work.'
            : 'This ticket was reopened and returned to active support progress.';
    } else if (ticket.status === 'resolved') {
        stateTone = 'cyan';
        stateCallout = ticket.review_status === 'approved'
            ? 'Resolution has been approved and is awaiting final closure.'
            : 'Work has been completed and submitted for Team Lead review.';
    } else if (ticket.status === 'closed') {
        stateTone = 'cyan';
        stateCallout = 'This ticket has completed final closure.';
    }

    return (
        <section
            className="ticket-panel ticket-tracker-panel"
            aria-labelledby="ticket-progress-tracker-heading"
        >
            <div className="ticket-tracker-header">
                <div>
                    <h2 id="ticket-progress-tracker-heading">Ticket progress</h2>
                    <p className="ticket-panel-description">
                        Live status across the service desk lifecycle.
                    </p>
                </div>
                <div className="ticket-tracker-meta">
                    <TicketStatusBadge
                        status={ticket.status}
                        reviewStatus={ticket.review_status}
                    />
                    <span className="ticket-tracker-updated">
                        Last updated {formatTicketDate(ticket.updated_at)}
                    </span>
                </div>
            </div>

            <ol className="ticket-tracker-steps" aria-label="Ticket lifecycle stages">
                {stages.map((stage, idx) => (
                    <li
                        key={stage.key}
                        className={`ticket-tracker-step state-${stage.state}`}
                        aria-current={stage.state !== 'pending' && stage.state !== 'completed' ? 'step' : undefined}
                    >
                        <div className="ticket-tracker-node-row">
                            <span className="ticket-tracker-circle" aria-hidden="true">
                                {stage.state === 'completed' ? (
                                    <Check size={14} strokeWidth={2.5} />
                                ) : stage.state === 'paused' ? (
                                    <Clock size={14} strokeWidth={2.2} />
                                ) : stage.state === 'rework' ? (
                                    <RotateCcw size={14} strokeWidth={2.2} />
                                ) : (
                                    <span>{idx + 1}</span>
                                )}
                            </span>
                            {idx < stages.length - 1 && (
                                <span
                                    className={`ticket-tracker-connector ${
                                        stages[idx + 1].state !== 'pending' ? 'active' : ''
                                    }`}
                                    aria-hidden="true"
                                />
                            )}
                        </div>
                        <div className="ticket-tracker-copy">
                            <strong>{stage.label}</strong>
                            <span className="ticket-tracker-sublabel">{stage.subLabel}</span>
                            {stage.timestamp && (
                                <time dateTime={stage.timestamp}>
                                    {formatTicketDate(stage.timestamp)}
                                </time>
                            )}
                        </div>
                    </li>
                ))}
            </ol>

            {stateCallout && (
                <div className={`ticket-tracker-callout tone-${stateTone}`} role="status">
                    <span>{stateCallout}</span>
                    {latestPublic && (
                        <p className="ticket-tracker-remark">
                            <strong>Latest public update:</strong> {latestPublic.text}
                        </p>
                    )}
                </div>
            )}
            {!stateCallout && latestPublic && (
                <div className="ticket-tracker-callout tone-info">
                    <p className="ticket-tracker-remark">
                        <strong>Latest public update:</strong> {latestPublic.text}
                    </p>
                </div>
            )}
        </section>
    );
}

