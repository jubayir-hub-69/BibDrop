export interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Bespoke BibDrop mark: race-bib silhouette with corner safety-pin holes
 * and a signal-coral camera shutter aperture at center.
 */
export function BrandMark({ size = 28, className }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2"
        y="4.5"
        width="28"
        height="23"
        rx="5"
        fill="var(--bg-surface)"
        stroke="var(--text-primary)"
        strokeWidth="1.9"
      />
      <circle cx="7.5" cy="9.5" r="1.35" fill="var(--text-muted)" />
      <circle cx="24.5" cy="9.5" r="1.35" fill="var(--text-muted)" />
      <circle cx="7.5" cy="22.5" r="1.35" fill="var(--text-muted)" />
      <circle cx="24.5" cy="22.5" r="1.35" fill="var(--text-muted)" />
      <circle cx="16" cy="16" r="5.5" fill="var(--accent)" />
      <circle cx="16" cy="16" r="2.1" fill="var(--bg-surface)" />
    </svg>
  );
}
