import React from 'react';
import { Check, Clock, Minus, RotateCcw } from 'lucide-react';
import TicketStatusBadge from './TicketStatusBadge.jsx';
import { buildStageModel, formatTicketDate } from './ticketUtils.js';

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
        stateCallout = 'Progress is paused while awaiting a response or clarification from the Client (Pending User).';
    } else if (ticket.status === 'waiting_internal') {
        stateTone = 'warning';
        stateCallout = 'Progress is paused internally while support staff coordinate an internal dependency.';
    } else if (ticket.status === 'reopened') {
        stateTone = 'warning';
        stateCallout = ticket.review_status === 'rework_requested'
            ? 'This ticket was returned for rework and requires updated resolution work.'
            : 'This ticket was reopened and returned to active support progress.';
    } else if (ticket.status === 'resolved') {
        stateTone = 'cyan';
        stateCallout = ticket.review_status === 'approved'
            ? 'Resolution is approved and awaiting final Service Desk Admin closure.'
            : 'Resolution submitted and awaiting Service Desk Admin approval. Clients may still reopen before final closure.';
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
                        Live status across the Service Desk lifecycle.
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
                                ) : stage.state === 'skipped' ? (
                                    <Minus size={14} strokeWidth={2.2} />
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
                                        stages[idx + 1].state !== 'pending' && stages[idx + 1].state !== 'skipped'
                                            ? 'active'
                                            : ''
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
