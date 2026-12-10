import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function Pagination({ pagination, onPageChange }) {
    if (!pagination) return null;

    const { page, totalPages, total, hasPreviousPage, hasNextPage } = pagination;

    return (
        <nav className="management-pagination" aria-label="Pagination">
            <span>
                Page {page} of {Math.max(totalPages, 1)} · {total} records
            </span>
            <div>
                <button
                    type="button"
                    className="management-button secondary compact"
                    onClick={() => onPageChange(page - 1)}
                    disabled={!hasPreviousPage}
                    aria-label="Previous page"
                >
                    <ChevronLeft size={16} />
                    Previous
                </button>
                <button
                    type="button"
                    className="management-button secondary compact"
                    onClick={() => onPageChange(page + 1)}
                    disabled={!hasNextPage}
                    aria-label="Next page"
                >
                    Next
                    <ChevronRight size={16} />
                </button>
            </div>
        </nav>
    );
}
