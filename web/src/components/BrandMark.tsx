export interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Official BibDrop brand mark (white B with drop cutout + electric blue D on midnight navy).
 * Uses pre-rendered transparent PNG assets generated directly from the official BibDrop artwork
 * so the logo stays pixel-identical across Light, System, and Dark themes.
 */
export function BrandMark({ size = 28, className }: BrandMarkProps) {
  const src = size <= 64 ? '/bibdrop-logo-128.png' : '/bibdrop-logo.png';
  const classes = className ? `brand-mark ${className}` : 'brand-mark';

  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      draggable={false}
      className={classes}
    />
  );
}
