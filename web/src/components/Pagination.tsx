import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  pageSize?: number;
  onPageChange: (nextPage: number) => void;
  disabled?: boolean;
  itemLabel?: string;
}

export function Pagination({
  page,
  totalPages,
  total,
  pageSize,
  onPageChange,
  disabled = false,
  itemLabel = 'items',
}: PaginationProps) {
  const safeTotalPages = Math.max(1, totalPages);
  const canPrev = page > 1 && !disabled;
  const canNext = page < safeTotalPages && !disabled;

  const start = total === 0 ? 0 : pageSize ? (page - 1) * pageSize + 1 : undefined;
  const end = total === 0 ? 0 : pageSize ? Math.min(total, page * pageSize) : undefined;

  return (
    <nav className="pagination no-print" aria-label="Pagination">
      <div className="pagination-info">
        {total === 0 ? (
          `0 ${itemLabel}`
        ) : start !== undefined && end !== undefined ? (
          `Showing ${start}–${end} of ${total} ${itemLabel}`
        ) : (
          `Page ${page} of ${safeTotalPages} · ${total} ${itemLabel}`
        )}
      </div>

      <div className="pagination-controls">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={!canPrev}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          aria-label="Previous page"
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>Previous</span>
        </button>

        <span className="pagination-info" style={{ paddingInline: 6 }}>
          {page} / {safeTotalPages}
        </span>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={!canNext}
          onClick={() => onPageChange(Math.min(safeTotalPages, page + 1))}
          aria-label="Next page"
        >
          <span>Next</span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
