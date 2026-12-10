import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export default function FormDialog({
    open,
    title,
    onClose,
    children,
    busy = false,
    className = ''
}) {
    const dialogRef = useRef(null);
    const closeRef = useRef(onClose);
    const busyRef = useRef(busy);
    closeRef.current = onClose;
    busyRef.current = busy;

    useEffect(() => {
        if (!open) return undefined;

        const previousFocus = document.activeElement;
        const dialog = dialogRef.current;
        const focusable = () => Array.from(
            dialog.querySelectorAll(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
        );

        focusable()[0]?.focus();

        function handleKeyDown(event) {
            if (!dialog.contains(document.activeElement)) return;

            if (event.key === 'Escape') {
                if (!busyRef.current) closeRef.current();
                return;
            }

            if (event.key !== 'Tab') return;

            const items = focusable();
            if (items.length === 0) {
                event.preventDefault();
                return;
            }

            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (
                !event.shiftKey &&
                document.activeElement === last
            ) {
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
            className="management-dialog-overlay"
            onMouseDown={event => {
                if (event.target === event.currentTarget && !busy) onClose();
            }}
        >
            <section
                ref={dialogRef}
                className={`management-dialog ${className}`.trim()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="management-dialog-title"
            >
                <header className="management-dialog-header">
                    <h2 id="management-dialog-title">{title}</h2>
                    <button
                        type="button"
                        className="management-icon-button"
                        aria-label="Close dialog"
                        onClick={onClose}
                        disabled={busy}
                    >
                        <X size={18} />
                    </button>
                </header>
                {children}
            </section>
        </div>
    );
}
