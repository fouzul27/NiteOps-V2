import React, { useEffect, useRef } from 'react';

export default function ConfirmDialog({
    open,
    title,
    message,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    danger = false,
    busy = false,
    onConfirm,
    onCancel
}) {
    const dialogRef = useRef(null);
    const cancelRef = useRef(onCancel);
    const busyRef = useRef(busy);
    cancelRef.current = onCancel;
    busyRef.current = busy;

    useEffect(() => {
        if (!open) return undefined;
        const previousFocus = document.activeElement;
        const dialog = dialogRef.current;
        const focusable = () => Array.from(
            dialog.querySelectorAll('button:not([disabled])')
        );
        focusable()[0]?.focus();

        function handleKeyDown(event) {
            if (!dialog.contains(document.activeElement)) return;
            if (event.key === 'Escape') {
                if (!busyRef.current) cancelRef.current();
                return;
            }
            if (event.key !== 'Tab') return;

            const items = focusable();
            if (!items.length) {
                event.preventDefault();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            previousFocus?.focus?.();
        };
    }, [open]);

    if (!open) return null;

    return (
        <div
            className="management-dialog-overlay management-confirm-overlay"
            onMouseDown={event => {
                if (event.target === event.currentTarget && !busy) onCancel();
            }}
        >
            <section
                ref={dialogRef}
                className="management-dialog management-confirm-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="management-confirm-title"
                aria-describedby="management-confirm-message"
            >
                <h2 id="management-confirm-title">{title}</h2>
                <p id="management-confirm-message">{message}</p>
                <div className="management-dialog-actions">
                    <button
                        type="button"
                        className="management-button secondary"
                        onClick={onCancel}
                        disabled={busy}
                    >
                        {cancelLabel}
                    </button>
                    <button
                        type="button"
                        className={`management-button ${danger ? 'danger' : 'primary'}`}
                        onClick={onConfirm}
                        disabled={busy}
                    >
                        {busy ? 'Working...' : confirmLabel}
                    </button>
                </div>
            </section>
        </div>
    );
}
