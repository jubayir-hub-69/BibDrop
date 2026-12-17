import type { CSSProperties } from 'react';

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  radius?: string | number;
  className?: string;
  style?: CSSProperties;
}

export function Skeleton({
  width = '100%',
  height = 16,
  radius,
  className,
  style,
}: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`skeleton${className ? ` ${className}` : ''}`}
      style={{
        width,
        height,
        borderRadius: radius,
        ...style,
      }}
    />
  );
}

export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  return (
    <div className="card card-body stack" aria-hidden="true">
      <Skeleton width="42%" height={18} />
      {Array.from({ length: lines }, (_, idx) => (
        <Skeleton
          key={idx}
          width={idx === lines - 1 ? '68%' : '100%'}
          height={13}
        />
      ))}
    </div>
  );
}

export function SkeletonTableRows({
  rows = 5,
  columns = 5,
}: {
  rows?: number;
  columns?: number;
}) {
  return (
    <>
      {Array.from({ length: rows }, (_, rowIdx) => (
        <tr key={rowIdx} aria-hidden="true">
          {Array.from({ length: columns }, (_, colIdx) => (
            <td key={colIdx}>
              <Skeleton width={colIdx === 0 ? '60%' : '82%'} height={14} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}
