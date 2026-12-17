import { useEffect, useState } from 'react';
import { isApiClientError } from '../../api/http';
import type { ExplicitBatchPassItem, MintedPassDto } from '../../api/types';

/**
 * Derives a clean URL-safe slug preview matching Sponsor API slug validation
 * (`/^[a-z0-9][a-z0-9-]{0,127}$/`).
 */
export function deriveSlugPreview(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

/**
 * Masks the raw fragment pass token inside a claim URL for on-screen display
 * while preserving the origin/path and final 4 characters for visual reference.
 */
export function maskClaimUrl(claimUrl: string): string {
  const hashIdx = claimUrl.indexOf('#');
  if (hashIdx === -1) {
    return claimUrl;
  }
  const base = claimUrl.slice(0, hashIdx + 1);
  const token = claimUrl.slice(hashIdx + 1);
  if (token.length <= 6) {
    return `${base}••••••`;
  }
  return `${base}••••••••${token.slice(-4)}`;
}

const FORMULA_PREFIX_RE = /^[\u0000-\u0020]*[=+\-@\t\r]/;

/**
 * Escapes a CSV cell per RFC-4180 and neutralizes spreadsheet formula injection
 * (`=`, `+`, `-`, `@`, `\t`, `\r` prefixes) so exported pass sheets open safely
 * in Excel, LibreOffice Calc, and Google Sheets.
 */
export function escapeCsvCell(raw: string | null | undefined): string {
  let value = raw ?? '';
  if (value.length > 0 && FORMULA_PREFIX_RE.test(value)) {
    value = `'${value}`;
  }
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function buildPassesCsv(passes: readonly MintedPassDto[]): string {
  const lines: string[] = ['bibNumber,runnerLabel,claimUrl,expiresAt'];
  for (const pass of passes) {
    const expiresIso = Number.isFinite(pass.expiresAtMs)
      ? new Date(pass.expiresAtMs).toISOString()
      : '';
    lines.push(
      [
        escapeCsvCell(pass.bibNumber),
        escapeCsvCell(pass.runnerLabel ?? ''),
        escapeCsvCell(pass.claimUrl),
        escapeCsvCell(expiresIso),
      ].join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Parses multi-line `bibNumber,runnerLabel` (or tab-separated) input for
 * explicit batch pass generation (1..2000 items).
 */
export function parseExplicitPassesInput(raw: string): {
  items: ExplicitBatchPassItem[];
  errors: string[];
} {
  const items: ExplicitBatchPassItem[] = [];
  const errors: string[] = [];
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? '';
    if (line.length === 0) {
      continue;
    }

    // Split on first comma or tab so runner labels may contain commas cleanly
    const sepIdx = line.search(/[,\t]/);
    let bibNumber: string;
    let runnerLabel: string | undefined;

    if (sepIdx === -1) {
      bibNumber = line.trim();
    } else {
      bibNumber = line.slice(0, sepIdx).trim();
      const rest = line.slice(sepIdx + 1).trim();
      runnerLabel = rest.length > 0 ? rest : undefined;
    }

    // Skip an optional header row like "bib,label" or "bibNumber,runnerLabel"
    if (
      items.length === 0 &&
      /^(bib|bib_?number)$/i.test(bibNumber) &&
      runnerLabel !== undefined &&
      /^(label|runner_?label|name)$/i.test(runnerLabel)
    ) {
      continue;
    }

    if (bibNumber.length === 0) {
      errors.push(`Line ${i + 1}: bib number is required.`);
      continue;
    }
    if (bibNumber.length > 64) {
      errors.push(`Line ${i + 1}: bib number exceeds 64 characters.`);
      continue;
    }
    if (runnerLabel !== undefined && runnerLabel.length > 160) {
      errors.push(`Line ${i + 1}: runner label exceeds 160 characters.`);
      continue;
    }

    items.push(runnerLabel !== undefined ? { bibNumber, runnerLabel } : { bibNumber });
  }

  if (items.length > 2000) {
    errors.push(`Maximum 2,000 passes per batch (found ${items.length}).`);
  }

  return { items, errors };
}

export function formatApiError(err: unknown, fallback = 'Request failed'): string {
  if (isApiClientError(err)) {
    if (err.status === 429 && err.retryAfterSeconds !== undefined) {
      return `${err.message} (retry in ${err.retryAfterSeconds}s)`;
    }
    if (
      err.code === 'VALIDATION_ERROR' &&
      typeof err.details === 'object' &&
      err.details !== null &&
      'issues' in err.details &&
      Array.isArray((err.details as { issues?: unknown[] }).issues)
    ) {
      const issues = (err.details as { issues: Array<{ path?: string; message?: string }> }).issues;
      const first = issues[0];
      if (first?.message) {
        return first.path ? `${first.path}: ${first.message}` : first.message;
      }
    }
    return err.message || fallback;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

export function isAuthExpiredError(err: unknown): boolean {
  return isApiClientError(err) && err.status === 401;
}

export function shannonsSign(val: string | null | undefined): 'pos' | 'neg' | 'zero' {
  if (!val) {
    return 'zero';
  }
  try {
    const n = BigInt(val.trim());
    if (n > 0n) {
      return 'pos';
    }
    if (n < 0n) {
      return 'neg';
    }
    return 'zero';
  } catch {
    return 'zero';
  }
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export function useNowTick(intervalMs = 15_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);

  return nowMs;
}
