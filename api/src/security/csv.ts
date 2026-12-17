export type CsvCellValue = string | number | bigint | boolean | null | undefined;

export interface CsvEscapeOptions {
  /**
   * When `true`, plain signed integer strings (e.g. `"-100000000"`) are left unprefixed.
   * Defaults to `false` (strictly prefixes every leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'`).
   */
  allowSignedIntegers?: boolean;
}

const FORMULA_TRIGGER_RE = /^(?:[=+\-@\t\r]|[ \t\r\n]+[=+\-@])/;
const SIGNED_INT_RE = /^[+-](?:0|[1-9][0-9]*)$/;
const NEEDS_QUOTING_RE = /[,"\r\n]/;

/**
 * Escapes a single CSV cell per RFC 4180 with spreadsheet formula-injection neutralization
 * (prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` — and formula triggers preceded by
 * whitespace — with a single quote `'`).
 */
export function escapeCsvCell(value: CsvCellValue, options?: CsvEscapeOptions): string {
  let text: string;
  if (value === null || value === undefined) {
    text = '';
  } else if (typeof value === 'bigint') {
    text = value.toString(10);
  } else if (typeof value === 'boolean') {
    text = value ? 'true' : 'false';
  } else {
    text = String(value);
  }

  if (text.length > 0 && FORMULA_TRIGGER_RE.test(text)) {
    const allowSigned = options?.allowSignedIntegers === true && SIGNED_INT_RE.test(text);
    if (!allowSigned) {
      text = `'${text}`;
    }
  }

  if (NEEDS_QUOTING_RE.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Formats an array of CSV cells joined by commas (no trailing CRLF).
 */
export function formatCsvRow(cells: readonly CsvCellValue[], options?: CsvEscapeOptions): string {
  return cells.map((cell) => escapeCsvCell(cell, options)).join(',');
}

/**
 * Formats an RFC-4180 CSV line terminated with `\r\n`.
 */
export function formatCsvLine(cells: readonly CsvCellValue[], options?: CsvEscapeOptions): string {
  return `${formatCsvRow(cells, options)}\r\n`;
}

/**
 * Formats a complete RFC-4180 CSV document (header + rows, CRLF line endings).
 */
export function formatCsvDocument(
  headers: readonly string[],
  rows: Iterable<readonly CsvCellValue[]>,
  options?: CsvEscapeOptions,
): string {
  const lines: string[] = [formatCsvRow(headers, options)];
  for (const row of rows) {
    lines.push(formatCsvRow(row, options));
  }
  return `${lines.join('\r\n')}\r\n`;
}
