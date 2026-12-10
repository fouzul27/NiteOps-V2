import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { formatBytes, formatTicketError } from './ticketUtils.js';

const priorities = ['low', 'medium', 'high', 'critical'];
const impacts = ['low', 'medium', 'high'];
const maxFileBytes = 10 * 1024 * 1024;
const maxBatchBytes = 25 * 1024 * 1024;
const maxFilesPerBatch = 5;
const allowedExtensions = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.pdf',
    '.txt',
    '.csv',
    '.log'
]);
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const acceptedFileTypes = '.png,.jpg,.jpeg,.webp,.pdf,.txt,.csv,.log';

function validateFiles(files) {
    if (files.length > maxFilesPerBatch) {
        return `You can attach at most ${maxFilesPerBatch} files.`;
    }

    let totalBytes = 0;
    for (const file of files) {
        const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
        if (!allowedExtensions.has(extension)) {
            return `${file.name} has an unsupported file type.`;
        }
        if (file.size === 0) {
            return `${file.name} is empty.`;
        }
        if (file.size > maxFileBytes) {
            return `${file.name} exceeds the 10 MiB per-file limit.`;
        }
        totalBytes += file.size;
    }

    if (totalBytes > maxBatchBytes) {
        return 'The selected files exceed the 25 MiB total limit.';
    }

    return '';
}

function getTicketFieldErrors(form) {
    const errors = {};
    const subjectLength = form.subject.trim().length;
    const descriptionLength = form.description.trim().length;
    const categoryLength = form.category.trim().length;

    if (subjectLength < 3 || subjectLength > 250) {
        errors.subject = 'Subject must contain 3–250 characters.';
    }
    if (descriptionLength < 10 || descriptionLength > 20000) {
        errors.description = 'Description must contain 10–20,000 characters.';
    }
    if (categoryLength > 100) {
        errors.category = 'Category must not exceed 100 characters.';
    }
    if (!priorities.includes(form.priority)) {
        errors.priority = 'Select a valid priority.';
    }
    if (!impacts.includes(form.impact)) {
        errors.impact = 'Select a valid impact.';
    }

    return errors;
}

export default function TicketForm({
    busy,
    busyPhase = 'creating',
    onCancel,
    onComplete,
    onRetryAttachments,
    onSubmit
}) {
    const [form, setForm] = useState({
        subject: '',
        description: '',
        category: '',
        priority: 'medium',
        impact: 'medium'
    });
    const [error, setError] = useState('');
    const [touched, setTouched] = useState({});
    const [attachmentError, setAttachmentError] = useState('');
    const [partialError, setPartialError] = useState('');
    const [selectedFiles, setSelectedFiles] = useState([]);
    const [createdTicket, setCreatedTicket] = useState(null);
    const [draggingFiles, setDraggingFiles] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const fileInputRef = useRef(null);
    const selectedFilesRef = useRef([]);
    const nextFileIdRef = useRef(0);
    const submittingRef = useRef(false);
    const formLocked = Boolean(createdTicket);
    const isBusy = Boolean(busy || submitting);
    const fieldErrors = getTicketFieldErrors(form);
    const requiredFieldsValid = !fieldErrors.subject &&
        !fieldErrors.description &&
        !fieldErrors.priority &&
        !fieldErrors.impact;
    const formFieldsValid = requiredFieldsValid && !fieldErrors.category;

    useEffect(() => () => {
        selectedFilesRef.current.forEach(item => {
            if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        });
        selectedFilesRef.current = [];
    }, []);

    function update(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    function setFileItems(items) {
        selectedFilesRef.current = items;
        setSelectedFiles(items);
    }

    function addFiles(files) {
        const incoming = Array.from(files || []);
        if (incoming.length === 0) return;

        const nextFiles = [
            ...selectedFilesRef.current.map(item => item.file),
            ...incoming
        ];
        const validationError = validateFiles(nextFiles);
        setAttachmentError(validationError);
        if (validationError) return;

        const addedItems = incoming.map(file => {
            const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
            return {
                id: ++nextFileIdRef.current,
                file,
                previewUrl: imageExtensions.has(extension)
                    ? URL.createObjectURL(file)
                    : ''
            };
        });
        setFileItems([...selectedFilesRef.current, ...addedItems]);
    }

    function removeFile(id) {
        const removed = selectedFilesRef.current.find(item => item.id === id);
        if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
        setFileItems(selectedFilesRef.current.filter(item => item.id !== id));
        setAttachmentError('');
        setPartialError('');
    }

    function retainPendingFiles(files) {
        const pending = new Set(files);
        const retained = selectedFilesRef.current.filter(item => pending.has(item.file));
        selectedFilesRef.current.forEach(item => {
            if (!retained.includes(item) && item.previewUrl) {
                URL.revokeObjectURL(item.previewUrl);
            }
        });
        setFileItems(retained);
    }

    function onFileInputChange(event) {
        addFiles(event.currentTarget.files);
        event.currentTarget.value = '';
    }

    async function submit(event) {
        event.preventDefault();
        setError('');
        setAttachmentError('');

        if (submittingRef.current || busy) return;

        if (createdTicket) {
            if (selectedFilesRef.current.length === 0) {
                onComplete(createdTicket);
                return;
            }

            submittingRef.current = true;
            setSubmitting(true);
            setPartialError('');
            try {
                const result = await onRetryAttachments(
                    createdTicket,
                    selectedFilesRef.current.map(item => item.file)
                );
                if (result?.uploadError) {
                    retainPendingFiles(
                        result.pendingFiles ||
                        selectedFilesRef.current.map(item => item.file)
                    );
                    setPartialError(result.uploadError);
                } else {
                    onComplete(createdTicket);
                }
            } catch (requestError) {
                setPartialError(formatTicketError(requestError));
            } finally {
                submittingRef.current = false;
                setSubmitting(false);
            }
            return;
        }

        if (!formFieldsValid) {
            setTouched({
                subject: true,
                description: true,
                category: true,
                priority: true,
                impact: true
            });
            setError(Object.values(fieldErrors)[0]);
            return;
        }

        const subject = form.subject.trim();
        const description = form.description.trim();
        const category = form.category.trim();
        const files = selectedFilesRef.current.map(item => item.file);
        const attachmentValidationError = validateFiles(files);
        if (attachmentValidationError) {
            setAttachmentError(attachmentValidationError);
            return;
        }

        const payload = {
            subject,
            description,
            priority: form.priority,
            impact: form.impact
        };
        if (category) payload.category = category;

        submittingRef.current = true;
        setSubmitting(true);
        try {
            const result = await onSubmit(payload, files);
            if (!result?.ticket?.id || !result.ticket.ticket_number) {
                throw new Error('The ticket service did not return the created ticket details.');
            }

            setCreatedTicket(result.ticket);
            if (result.uploadError) {
                retainPendingFiles(result.pendingFiles || files);
                setPartialError(result.uploadError);
            } else {
                onComplete(result.ticket);
            }
        } catch (requestError) {
            setError(formatTicketError(requestError));
        } finally {
            submittingRef.current = false;
            setSubmitting(false);
        }
    }

    function cancel() {
        if (createdTicket) {
            onComplete(createdTicket);
        } else {
            onCancel();
        }
    }

    const selectedTotal = selectedFiles.reduce(
        (total, item) => total + item.file.size,
        0
    );

    return (
        <form
            className="management-form ticket-form"
            onSubmit={submit}
            aria-busy={isBusy}
        >
            <div className="ticket-form-content">
                {createdTicket && (
                    <div className="ticket-created-notice" role="status">
                        <strong>Ticket #{createdTicket.ticket_number} has been created.</strong>
                        <span>Retry the attachment upload below; the ticket will not be created again.</span>
                    </div>
                )}
            <label className="management-field">
                <span>Subject <small className="ticket-required-label">(required)</small></span>
                <input
                    value={form.subject}
                    onChange={event => update('subject', event.target.value)}
                    onBlur={() => setTouched(current => ({ ...current, subject: true }))}
                    minLength={3}
                    maxLength={250}
                    required
                    aria-invalid={Boolean(touched.subject && fieldErrors.subject)}
                    aria-describedby={touched.subject && fieldErrors.subject
                        ? 'create-ticket-subject-error'
                        : undefined}
                    disabled={formLocked || isBusy}
                />
                {touched.subject && fieldErrors.subject && (
                    <small id="create-ticket-subject-error" className="ticket-field-error" role="alert">
                        {fieldErrors.subject}
                    </small>
                )}
            </label>
            <label className="management-field">
                <span>Description <small className="ticket-required-label">(required)</small></span>
                <textarea
                    value={form.description}
                    onChange={event => update('description', event.target.value)}
                    onBlur={() => setTouched(current => ({ ...current, description: true }))}
                    minLength={10}
                    maxLength={20000}
                    rows={8}
                    required
                    aria-invalid={Boolean(touched.description && fieldErrors.description)}
                    aria-describedby={`create-ticket-description-count${touched.description && fieldErrors.description
                        ? ' create-ticket-description-error'
                        : ''}`}
                    disabled={formLocked || isBusy}
                />
                <small id="create-ticket-description-count">
                    {form.description.length} / 20,000 characters
                </small>
                {touched.description && fieldErrors.description && (
                    <small id="create-ticket-description-error" className="ticket-field-error" role="alert">
                        {fieldErrors.description}
                    </small>
                )}
            </label>
            <div className="ticket-form-grid">
                <label className="management-field">
                    <span>Category <small>(optional)</small></span>
                    <input
                        value={form.category}
                        onChange={event => update('category', event.target.value)}
                        onBlur={() => setTouched(current => ({ ...current, category: true }))}
                        maxLength={100}
                        aria-invalid={Boolean(touched.category && fieldErrors.category)}
                        disabled={formLocked || isBusy}
                    />
                    {touched.category && fieldErrors.category && (
                        <small className="ticket-field-error" role="alert">
                            {fieldErrors.category}
                        </small>
                    )}
                </label>
                <label className="management-field">
                    <span>Priority <small className="ticket-required-label">(required)</small></span>
                    <select
                        value={form.priority}
                        onChange={event => update('priority', event.target.value)}
                        onBlur={() => setTouched(current => ({ ...current, priority: true }))}
                        required
                        aria-invalid={Boolean(touched.priority && fieldErrors.priority)}
                        disabled={formLocked || isBusy}
                    >
                        {priorities.map(priority => (
                            <option key={priority} value={priority}>
                                {priority.charAt(0).toUpperCase() + priority.slice(1)}
                            </option>
                        ))}
                    </select>
                    {touched.priority && fieldErrors.priority && (
                        <small className="ticket-field-error" role="alert">
                            {fieldErrors.priority}
                        </small>
                    )}
                </label>
                <label className="management-field">
                    <span>Impact <small className="ticket-required-label">(required)</small></span>
                    <select
                        value={form.impact}
                        onChange={event => update('impact', event.target.value)}
                        onBlur={() => setTouched(current => ({ ...current, impact: true }))}
                        required
                        aria-invalid={Boolean(touched.impact && fieldErrors.impact)}
                        disabled={formLocked || isBusy}
                    >
                        {impacts.map(impact => (
                            <option key={impact} value={impact}>
                                {impact.charAt(0).toUpperCase() + impact.slice(1)}
                            </option>
                        ))}
                    </select>
                    {touched.impact && fieldErrors.impact && (
                        <small className="ticket-field-error" role="alert">
                            {fieldErrors.impact}
                        </small>
                    )}
                </label>
            </div>

            <section className="ticket-create-attachments" aria-labelledby="create-ticket-attachments-heading">
                <div>
                    <h3 id="create-ticket-attachments-heading">Attachments <span>(optional)</span></h3>
                    <p>Attach screenshots, photos, or supporting documents.</p>
                </div>
                <div
                    className={`ticket-create-dropzone${draggingFiles ? ' is-dragging' : ''}`}
                    onDragOver={event => {
                        event.preventDefault();
                        if (!isBusy) setDraggingFiles(true);
                    }}
                    onDragLeave={event => {
                        event.preventDefault();
                        if (!event.currentTarget.contains(event.relatedTarget)) {
                            setDraggingFiles(false);
                        }
                    }}
                    onDrop={event => {
                        event.preventDefault();
                        setDraggingFiles(false);
                        if (!isBusy) addFiles(event.dataTransfer.files);
                    }}
                    aria-label="Drop attachment files here"
                >
                    <p>Drag and drop files here, or choose them from your device.</p>
                    <label className="ticket-create-file-picker">
                        <span>Browse files</span>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept={acceptedFileTypes}
                            multiple
                            onChange={onFileInputChange}
                            disabled={isBusy}
                            aria-describedby="create-ticket-attachment-limits"
                        />
                    </label>
                </div>
                <p id="create-ticket-attachment-limits" className="ticket-create-attachment-hint">
                    PNG, JPG/JPEG, WEBP, PDF, TXT, CSV or LOG. Up to 10 MiB per file, 5 files and 25 MiB total. These attachments are public to ticket participants.
                </p>
                {selectedFiles.length > 0 && (
                    <>
                        <p className="ticket-create-attachment-summary">
                            {selectedFiles.length} of {maxFilesPerBatch} selected · {formatBytes(selectedTotal)}
                        </p>
                        <ul className="ticket-create-file-list">
                            {selectedFiles.map(item => (
                                <li key={item.id} className="ticket-create-file-item">
                                    {item.previewUrl ? (
                                        <img
                                            className="ticket-create-image-preview"
                                            src={item.previewUrl}
                                            alt={`Preview of ${item.file.name}`}
                                        />
                                    ) : (
                                        <span className="ticket-create-file-icon" aria-hidden="true">
                                            {item.file.name.split('.').pop().toUpperCase()}
                                        </span>
                                    )}
                                    <span className="ticket-create-file-meta">
                                        <strong title={item.file.name}>{item.file.name}</strong>
                                        <small>{formatBytes(item.file.size)}</small>
                                    </span>
                                    <button
                                        type="button"
                                        className="ticket-create-file-remove"
                                        onClick={() => removeFile(item.id)}
                                        disabled={isBusy}
                                        aria-label={`Remove ${item.file.name}`}
                                    >
                                        Remove
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </section>

            {attachmentError && <p className="management-error" role="alert">{attachmentError}</p>}
            {partialError && <p className="management-error" role="alert">{partialError}</p>}
            {error && <p className="management-error" role="alert">{error}</p>}
            </div>
            <footer className="ticket-form-footer">
            {!createdTicket && !formFieldsValid && !isBusy && (
                <p id="create-ticket-required-hint" className="ticket-submit-hint" role="status">
                    Complete the required fields with valid values to enable ticket creation. Category and attachments are optional.
                </p>
            )}
            {isBusy && (
                <p className="ticket-form-busy" role="status" aria-live="polite">
                    <LoaderCircle size={16} aria-hidden="true" />
                    {busyPhase === 'uploading'
                        ? 'Uploading Attachments...'
                        : 'Creating Ticket...'}
                </p>
            )}
            <div className="management-dialog-actions ticket-form-actions">
                <button
                    type="button"
                    className="management-button secondary"
                    onClick={cancel}
                    disabled={isBusy}
                >
                    {createdTicket ? 'Open ticket' : 'Cancel'}
                </button>
                <button
                    type="submit"
                    className="management-button primary ticket-create-submit"
                    disabled={isBusy || (!createdTicket && !formFieldsValid)}
                    aria-describedby={!createdTicket && !formFieldsValid
                        ? 'create-ticket-required-hint'
                        : undefined}
                >
                    <span>{isBusy
                        ? busyPhase === 'uploading'
                            ? 'Uploading Attachments...'
                            : 'Creating Ticket...'
                        : createdTicket
                            ? selectedFiles.length > 0
                                ? 'Retry attachment upload'
                                : 'Open ticket details'
                            : 'Create Ticket'}</span>
                </button>
            </div>
            </footer>
        </form>
    );
}
