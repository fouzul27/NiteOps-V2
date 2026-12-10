import React, { useEffect, useRef, useState } from 'react';
import Pagination from '../management/Pagination.jsx';
import {
    downloadAttachment,
    listAttachments,
    listMessages,
    uploadAttachments
} from '../../api/tickets.js';
import {
    formatBytes,
    formatTicketDate,
    formatTicketError
} from './ticketUtils.js';

const pageSize = 20;
const maxFileBytes = 10 * 1024 * 1024;
const maxBatchBytes = 25 * 1024 * 1024;
const maxFilesPerUpload = 5;
const maxAttachmentsPerTicket = 20;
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
const previewableImageTypes = new Set([
    'image/png',
    'image/jpeg',
    'image/webp'
]);
const uploadableStatuses = [
    'new',
    'assigned',
    'in_progress',
    'resolving',
    'waiting_client',
    'waiting_internal',
    'reopened'
];

export default function TicketAttachments({
    ticket,
    user,
    readOnly,
    busy: workspaceBusy = false,
    refreshKey,
    onMutation
}) {
    const [page, setPage] = useState(1);
    const [attachments, setAttachments] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [selectedFiles, setSelectedFiles] = useState([]);
    const [visibility, setVisibility] = useState('public');
    const [messageId, setMessageId] = useState('');
    const [ownMessages, setOwnMessages] = useState([]);
    const [associationError, setAssociationError] = useState('');
    const [uploading, setUploading] = useState(false);
    const uploadingRef = useRef(false);
    const fileInputRef = useRef(null);
    const downloadControllerRef = useRef(null);
    const [uploadError, setUploadError] = useState('');
    const [downloadError, setDownloadError] = useState('');
    const [previewError, setPreviewError] = useState('');
    const [preview, setPreview] = useState(null);
    const [previewLoadingId, setPreviewLoadingId] = useState('');
    const [notice, setNotice] = useState('');
    const [downloadingId, setDownloadingId] = useState('');
    const previewControllerRef = useRef(null);
    const previewRef = useRef(null);

    useEffect(() => () => {
        const controller = downloadControllerRef.current;
        downloadControllerRef.current = null;
        controller?.abort();
        const previewController = previewControllerRef.current;
        previewControllerRef.current = null;
        previewController?.abort();
        if (previewRef.current) {
            URL.revokeObjectURL(previewRef.current.url);
            previewRef.current = null;
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        clearPreview();
        setLoading(true);
        setLoadError('');

        listAttachments(
            ticket.id,
            { page, limit: pageSize, sortOrder: 'asc' },
            controller.signal
        ).then(response => {
            const data = response?.data;
            if (!Array.isArray(data?.attachments) || !data.pagination) {
                throw new Error('The attachment service returned an invalid response.');
            }
            const rows = data.attachments;
            const restrictToPublic = user.role === 'client' ||
                (user.role === 'administrator' && (!ticket.team_id || ticket.team_id !== user.teamId));
            setAttachments(restrictToPublic
                ? rows.filter(item => item.visibility === 'public')
                : rows);
            const received = data.pagination;
            setPagination(received ? {
                ...received,
                hasPreviousPage: received.page > 1,
                hasNextPage: received.page < received.totalPages
            } : null);
        }).catch(requestError => {
            if (requestError.name !== 'AbortError') {
                setLoadError(formatTicketError(requestError));
            }
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });

        return () => controller.abort();
    }, [ticket.id, ticket.team_id, page, refreshKey, user.role, user.teamId]);

    useEffect(() => {
        const controller = new AbortController();
        setAssociationError('');
        const isOwningTeamLead = user.role === 'administrator' &&
            Boolean(ticket.team_id && ticket.team_id === user.teamId);
        const allowUploadFetch = isOwningTeamLead ||
            (user.role === 'team_member' && ticket.assigned_to === user.id) ||
            (user.role === 'client' && ticket.created_by === user.id);
        if (user.role === 'super_admin' || !allowUploadFetch) {
            setOwnMessages([]);
            return () => controller.abort();
        }
        listMessages(
            ticket.id,
            { page: 1, limit: 100, sortOrder: 'desc' },
            controller.signal
        ).then(response => {
            const rows = response?.data?.messages;
            if (!Array.isArray(rows)) {
                throw new Error('The conversation service returned an invalid response.');
            }
            setOwnMessages(rows.filter(item => item.author_id === user.id));
        }).catch(error => {
            if (error.name !== 'AbortError') {
                setOwnMessages([]);
                setAssociationError(formatTicketError(error));
            }
        });

        return () => controller.abort();
    }, [ticket.id, ticket.team_id, ticket.assigned_to, ticket.created_by, user.id, user.role, user.teamId, refreshKey]);

    const totalAttachments = Number(pagination?.total || 0);
    const isOwningTeamLead = user.role === 'administrator' &&
        Boolean(ticket.team_id && ticket.team_id === user.teamId);
    const canUpload = !readOnly &&
        uploadableStatuses.includes(ticket.status) &&
        (isOwningTeamLead ||
            (user.role === 'team_member' && ticket.assigned_to === user.id) ||
            (user.role === 'client' && ticket.created_by === user.id));
    const eligibleMessages = ownMessages.filter(
        item => item.visibility === visibility
    );

    function validateFiles(files) {
        if (files.length === 0) return 'Choose at least one file.';
        if (files.length > maxFilesPerUpload) {
            return `You can upload at most ${maxFilesPerUpload} files at a time.`;
        }
        if (totalAttachments + files.length > maxAttachmentsPerTicket) {
            return `A ticket can have at most ${maxAttachmentsPerTicket} attachments.`;
        }

        let totalBytes = 0;
        for (const file of files) {
            const extension = `.${file.name.split('.').pop().toLowerCase()}`;
            if (!allowedExtensions.has(extension)) {
                return `${file.name} has an unsupported file type.`;
            }
            if (file.size === 0) return `${file.name} is empty.`;
            if (file.size > maxFileBytes) {
                return `${file.name} exceeds the 10 MiB per-file limit.`;
            }
            totalBytes += file.size;
        }
        if (totalBytes > maxBatchBytes) {
            return 'The selected files exceed the 25 MiB upload-batch limit.';
        }
        return '';
    }

    function onFilesSelected(event) {
        if (workspaceBusy) return;
        const files = Array.from(event.target.files || []);
        setUploadError(validateFiles(files));
        setNotice('');
        setSelectedFiles(files);
    }

    async function submitUpload(event) {
        event.preventDefault();
        if (uploadingRef.current || workspaceBusy) return;

        const validationError = validateFiles(selectedFiles);
        if (validationError) {
            setUploadError(validationError);
            return;
        }

        uploadingRef.current = true;
        setUploading(true);
        setUploadError('');
        setNotice('');
        try {
            const result = await uploadAttachments(
                ticket.id,
                selectedFiles,
                {
                    visibility,
                    ...(messageId ? { messageId } : {})
                }
            );
            const data = result?.data;
            setSelectedFiles([]);
            setMessageId('');
            if (fileInputRef.current) fileInputRef.current.value = '';
            onMutation();
            if (
                !Number.isInteger(data?.uploadedCount) ||
                !Array.isArray(data?.attachments)
            ) {
                setUploadError('The upload completed, but the service returned an invalid response. The attachment list has been refreshed.');
                return;
            }
            setNotice(`${data.uploadedCount} attachment(s) uploaded.`);
        } catch (error) {
            setUploadError(formatTicketError(error));
        } finally {
            uploadingRef.current = false;
            setUploading(false);
        }
    }

    async function download(item) {
        if (downloadControllerRef.current) return;
        const controller = new AbortController();
        downloadControllerRef.current = controller;
        setDownloadError('');
        setDownloadingId(item.id);
        try {
            const blob = await downloadAttachment(
                ticket.id,
                item.id,
                controller.signal
            );
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = item.original_filename;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            if (error.name !== 'AbortError') {
                setDownloadError(formatTicketError(error));
            }
        } finally {
            if (downloadControllerRef.current === controller) {
                downloadControllerRef.current = null;
                setDownloadingId('');
            }
        }
    }

    function clearPreview() {
        const controller = previewControllerRef.current;
        previewControllerRef.current = null;
        controller?.abort();
        if (previewRef.current) {
            URL.revokeObjectURL(previewRef.current.url);
            previewRef.current = null;
        }
        setPreview(null);
        setPreviewLoadingId('');
    }

    async function togglePreview(item) {
        if (previewRef.current?.id === item.id) {
            clearPreview();
            return;
        }
        if (previewLoadingId) return;

        const mimeType = String(item.mime_type || '').toLowerCase();
        if (!previewableImageTypes.has(mimeType)) return;

        clearPreview();
        const controller = new AbortController();
        previewControllerRef.current = controller;
        setPreviewError('');
        setPreviewLoadingId(item.id);
        try {
            const blob = await downloadAttachment(
                ticket.id,
                item.id,
                controller.signal
            );
            if (controller.signal.aborted) return;

            const url = URL.createObjectURL(
                new Blob([blob], { type: mimeType })
            );
            if (controller.signal.aborted) {
                URL.revokeObjectURL(url);
                return;
            }

            const activePreview = {
                id: item.id,
                url,
                filename: item.original_filename
            };
            previewRef.current = activePreview;
            setPreview(activePreview);
        } catch (error) {
            if (error.name !== 'AbortError') {
                setPreviewError(formatTicketError(error));
            }
        } finally {
            if (previewControllerRef.current === controller) {
                previewControllerRef.current = null;
                setPreviewLoadingId('');
            }
        }
    }

    return (
        <section className="ticket-panel" aria-labelledby="ticket-attachments-heading">
            <div className="ticket-section-heading">
                <div>
                    <h2 id="ticket-attachments-heading">Attachments</h2>
                    <p className="ticket-panel-description">
                        {totalAttachments} of {maxAttachmentsPerTicket} ticket attachments.
                    </p>
                </div>
            </div>
            {loadError && <p className="ticket-error" role="alert">{loadError}</p>}
            {downloadError && <p className="ticket-error" role="alert">{downloadError}</p>}
            {previewError && <p className="ticket-error" role="alert">{previewError}</p>}
            {loading ? (
                <div className="niteops-skeleton-group" role="status" aria-label="Loading attachments" style={{ marginTop: '14px' }}>
                    <span className="niteops-skeleton h-md w-70" />
                    <span className="niteops-skeleton h-md w-50" />
                </div>
            ) : attachments.length === 0 ? (
                <p className="ticket-empty">No attachments are available.</p>
            ) : (
                <ul className="ticket-attachment-list">
                    {attachments.map(item => (
                        <li className="ticket-attachment-row" key={item.id}>
                            <div className="ticket-attachment-info">
                                <strong>{item.original_filename}</strong>
                                <small>
                                    {formatBytes(Number(item.size_bytes))} · {item.mime_type} · Uploaded by {item.uploader_name || 'user'} · {formatTicketDate(item.created_at)}
                                </small>
                                {user.role !== 'client' && (
                                    <small>{item.visibility === 'internal' ? 'Internal attachment' : 'Public attachment'}</small>
                                )}
                            </div>
                            <div className="ticket-attachment-actions">
                                {previewableImageTypes.has(
                                    String(item.mime_type || '').toLowerCase()
                                ) && (
                                    <button
                                        type="button"
                                        className="management-button secondary compact"
                                        onClick={() => togglePreview(item)}
                                        disabled={Boolean(previewLoadingId) && previewLoadingId !== item.id}
                                    >
                                        {previewLoadingId === item.id
                                            ? 'Loading preview…'
                                            : preview?.id === item.id
                                                ? 'Hide preview'
                                                : 'Preview'}
                                    </button>
                                )}
                            <button
                                type="button"
                                className="management-button secondary compact"
                                onClick={() => download(item)}
                                disabled={downloadingId === item.id}
                            >
                                {downloadingId === item.id ? 'Downloading…' : 'Download'}
                            </button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {preview && attachments.some(item => item.id === preview.id) && (
                <div className="ticket-attachment-preview">
                    <div className="ticket-section-heading">
                        <strong>Preview: {preview.filename}</strong>
                        <button
                            type="button"
                            className="management-button secondary compact"
                            onClick={clearPreview}
                        >
                            Close preview
                        </button>
                    </div>
                    <img src={preview.url} alt={`Preview of ${preview.filename}`} />
                </div>
            )}
            {!loading && pagination && pagination.totalPages > 1 && (
                <Pagination pagination={pagination} onPageChange={setPage} />
            )}
            {canUpload && (
                <form className="ticket-message-form" onSubmit={submitUpload}>
                    <div className="ticket-upload-drop">
                        <label className="management-field" htmlFor="ticket-upload-files">
                            <span>Add attachments</span>
                            <input
                                ref={fileInputRef}
                                id="ticket-upload-files"
                                type="file"
                                accept=".png,.jpg,.jpeg,.webp,.pdf,.txt,.csv,.log"
                                multiple
                                onChange={onFilesSelected}
                                disabled={uploading || workspaceBusy || totalAttachments >= maxAttachmentsPerTicket}
                            />
                        </label>
                        <p className="ticket-upload-hint">
                            PNG, JPG/JPEG, WEBP, PDF, TXT, CSV or LOG. Up to 10 MiB each, 5 files and 25 MiB per upload, 20 per ticket. Files are scanned by the server.
                        </p>
                    </div>
                    {(user.role === 'administrator' || user.role === 'team_member') && (
                        <label className="management-field" htmlFor="ticket-upload-visibility">
                            <span>Attachment visibility</span>
                            <select
                                id="ticket-upload-visibility"
                                value={visibility}
                                onChange={event => {
                                    setVisibility(event.target.value);
                                    setMessageId('');
                                }}
                                disabled={uploading || workspaceBusy}
                            >
                                <option value="public">Public</option>
                                <option value="internal">Internal</option>
                            </select>
                        </label>
                    )}
                    <label className="management-field" htmlFor="ticket-upload-message">
                        <span>Associate with your message <small>(optional)</small></span>
                        <select
                            id="ticket-upload-message"
                            value={messageId}
                            onChange={event => setMessageId(event.target.value)}
                            disabled={uploading || workspaceBusy}
                        >
                            <option value="">No message association</option>
                            {eligibleMessages.map(item => (
                                <option key={item.id} value={item.id}>
                                    {new Date(item.created_at).toLocaleString()} — {item.message.slice(0, 100)}
                                </option>
                            ))}
                        </select>
                    </label>
                    {associationError && (
                        <p className="ticket-inline-hint" role="status">
                            Could not load messages for association: {associationError} Uploads can still be added without a message association.
                        </p>
                    )}
                    {selectedFiles.length > 0 && (
                        <p className="ticket-upload-summary">
                            {selectedFiles.length} file(s) selected · {formatBytes(
                                selectedFiles.reduce((sum, file) => sum + file.size, 0)
                            )}
                        </p>
                    )}
                    {uploadError && <p className="ticket-error" role="alert">{uploadError}</p>}
                    {notice && <p className="ticket-success" role="status">{notice}</p>}
                    <div className="ticket-message-form-actions">
                        <span />
                        <button
                            type="submit"
                            className="management-button primary"
                            disabled={uploading || workspaceBusy || selectedFiles.length === 0 || totalAttachments >= maxAttachmentsPerTicket}
                        >
                            {uploading ? 'Uploading and scanning…' : 'Upload attachments'}
                        </button>
                    </div>
                </form>
            )}
            {readOnly && (
                <p className="ticket-inline-hint">Uploads are disabled while the organization is read-only.</p>
            )}
            {workspaceBusy && !readOnly && (
                <p className="ticket-inline-hint">Uploads are temporarily disabled while ticket details refresh.</p>
            )}
        </section>
    );
}
