import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  size?: 'sm' | 'md';
  variant?: 'secondary' | 'ghost';
  iconOnly?: boolean;
  className?: string;
  onCopied?: () => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy execCommand copy below.
    }
  }
  if (typeof document === 'undefined') {
    return false;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

export function CopyButton({
  text,
  label = 'Copy',
  copiedLabel = 'Copied',
  size = 'sm',
  variant = 'secondary',
  iconOnly = false,
  className,
  onCopied,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      return;
    }
    setCopied(true);
    onCopied?.();
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1800);
  };

  const sizeClass = iconOnly ? 'btn-icon' : size === 'sm' ? 'btn-sm' : '';
  const variantClass = variant === 'ghost' ? 'btn-ghost' : 'btn-secondary';

  return (
    <button
      type="button"
      className={`btn ${variantClass} ${sizeClass}${className ? ` ${className}` : ''}`}
      onClick={() => void handleCopy()}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
    >
      {copied ? (
        <Check size={14} style={{ color: 'var(--success)' }} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      {!iconOnly ? <span>{copied ? copiedLabel : label}</span> : null}
    </button>
  );
}
