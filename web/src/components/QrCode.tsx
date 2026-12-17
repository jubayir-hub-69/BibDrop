import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

export interface QrCodeProps {
  value: string;
  size?: number;
  label?: string;
  className?: string;
}

/**
 * Generates an async vector QR code using `qrcode.toString(..., { type: 'svg' })`
 * rendered via an `image/svg+xml` data URI (zero `dangerouslySetInnerHTML`) inside
 * a guaranteed high-contrast white quiet-zone container for reliable scanning in dark mode.
 */
export function QrCode({
  value,
  size = 168,
  label = 'QR code',
  className,
}: QrCodeProps) {
  const [svgDataUrl, setSvgDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    if (!value) {
      setSvgDataUrl(null);
      return;
    }

    QRCode.toString(value, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#111318',
        light: '#ffffff',
      },
    })
      .then((svgMarkup) => {
        if (cancelled) {
          return;
        }
        setSvgDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`);
      })
      .catch(() => {
        if (!cancelled) {
          setError('Unable to render QR code');
          setSvgDataUrl(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <div
      className={`qr-frame${className ? ` ${className}` : ''}`}
      style={{ width: size + 24, height: size + 24 }}
    >
      {error ? (
        <span className="text-xs" style={{ color: '#dc2626', textAlign: 'center' }}>
          {error}
        </span>
      ) : svgDataUrl ? (
        <img
          src={svgDataUrl}
          alt={label}
          width={size}
          height={size}
          decoding="async"
          style={{ width: size, height: size }}
        />
      ) : (
        <div
          className="skeleton"
          aria-hidden="true"
          style={{ width: size, height: size, borderRadius: 6 }}
        />
      )}
    </div>
  );
}
