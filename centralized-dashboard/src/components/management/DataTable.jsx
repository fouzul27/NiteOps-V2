import React from 'react';

export default function DataTable({
    columns,
    rows,
    rowKey = 'id',
    loading = false,
    emptyMessage = 'No records found.',
    onRowClick,
    getRowLabel
}) {
    return (
        <div className="management-table-wrap">
            <table className="management-table">
                <thead>
                    <tr>
                        {columns.map(column => (
                            <th key={column.key} scope="col">
                                {column.label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {loading ? (
                        [0, 1, 2, 3].map(rowIdx => (
                            <tr key={`skeleton-${rowIdx}`} aria-hidden="true">
                                {columns.map((column, colIdx) => (
                                    <td key={`${column.key}-${rowIdx}`}>
                                        <span
                                            className={`niteops-skeleton h-sm ${colIdx % 2 === 0 ? 'w-90' : 'w-70'}`}
                                        />
                                    </td>
                                ))}
                            </tr>
                        ))
                    ) : rows.length === 0 ? (
                        <tr>
                            <td colSpan={columns.length}>
                                <span className="management-empty">{emptyMessage}</span>
                            </td>
                        </tr>
                    ) : rows.map((row, index) => (
                        <tr
                            key={row[rowKey] || index}
                            tabIndex={onRowClick ? 0 : undefined}
                            aria-label={onRowClick ? getRowLabel?.(row) : undefined}
                            className={onRowClick ? 'management-table-row-clickable' : undefined}
                            onClick={onRowClick ? () => onRowClick(row) : undefined}
                            onKeyDown={onRowClick ? event => {
                                if (
                                    event.target === event.currentTarget &&
                                    (event.key === 'Enter' || event.key === ' ')
                                ) {
                                    event.preventDefault();
                                    onRowClick(row);
                                }
                            } : undefined}
                        >
                            {columns.map(column => (
                                <td key={column.key}>
                                    {column.render
                                        ? column.render(row)
                                        : row[column.key] ?? '—'}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
