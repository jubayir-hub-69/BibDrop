import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

function walkSourceFiles(relRoot: string): string[] {
  const absRoot = path.join(REPO_ROOT, relRoot);
  if (!existsSync(absRoot)) {
    return [];
  }
  const results: string[] = [];
  const stack = [absRoot];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'build' || entry === '.git') {
        continue;
      }
      const full = path.join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        stack.push(full);
      } else if (stat.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry))) {
        results.push(full);
      }
    }
  }
  return results.sort();
}

function relPath(absPath: string): string {
  return path.relative(REPO_ROOT, absPath).replace(/\\/g, '/');
}

/**
 * Strips line comments (`// ...`) and block comments (`/* ... *\/`) while preserving
 * string literals and line numbers so static assertions check executable code accurately.
 */
function stripCommentsPreservingLines(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  let state: 'code' | 'single' | 'double' | 'template' | 'lineComment' | 'blockComment' = 'code';

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : '';

    if (state === 'lineComment') {
      if (ch === '\n') {
        out += '\n';
        state = 'code';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }

    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        out += '  ';
        i += 2;
        state = 'code';
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    if (state === 'single' || state === 'double' || state === 'template') {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (
        (state === 'single' && ch === "'") ||
        (state === 'double' && ch === '"') ||
        (state === 'template' && ch === '`')
      ) {
        state = 'code';
      }
      i += 1;
      continue;
    }

    // state === 'code'
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      state = 'lineComment';
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      state = 'blockComment';
      continue;
    }
    if (ch === "'") {
      state = 'single';
    } else if (ch === '"') {
      state = 'double';
    } else if (ch === '`') {
      state = 'template';
    }
    out += ch;
    i += 1;
  }

  return out;
}

function findPatternViolations(
  files: readonly string[],
  patterns: ReadonlyArray<{ name: string; regex: RegExp; rawSource?: boolean }>,
  allowLine?: (fileRel: string, line: string) => boolean,
): string[] {
  const violations: string[] = [];
  for (const abs of files) {
    const rel = relPath(abs);
    const raw = readFileSync(abs, 'utf8');
    const stripped = stripCommentsPreservingLines(raw);
    const rawLines = raw.split(/\r?\n/);
    const strippedLines = stripped.split(/\r?\n/);

    for (const pat of patterns) {
      const lines = pat.rawSource ? rawLines : strippedLines;
      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx]!;
        if (pat.regex.test(line)) {
          if (allowLine?.(rel, line)) {
            continue;
          }
          violations.push(`${rel}:${idx + 1} [${pat.name}]: ${rawLines[idx]!.trim()}`);
        }
      }
    }
  }
  return violations;
}

describe('BibDrop static hygiene, security & zero-mock guardrails', () => {
  const productionRoots = [
    'packages/shared/src',
    'api/src',
    'seller/src',
    'web/src',
    'scripts',
  ] as const;

  const allProdFiles = productionRoots.flatMap((r) => walkSourceFiles(r));
  const webSourceFiles = walkSourceFiles('web/src');

  it('discovers non-empty production source trees across all packages', () => {
    for (const root of productionRoots) {
      expect(walkSourceFiles(root).length, `expected source files under ${root}`).toBeGreaterThan(0);
    }
  });

  it('contains ZERO mock, fake, stub, fixture, or simulated payment adapters or hardcoded credentials in non-test source files', () => {
    // 1. Disallow mock/fake/stub/fixture/simulate payment identifiers or modes across all production code.
    const mockAndFakePatterns = [
      {
        name: 'mock/fake/stub/fixture/simulate identifier or mode',
        regex:
          /\b(?:mock(?:ed|ing|s)?|fake(?:d|s)?|stub(?:bed|s)?|fixture(?:s)?|simulat(?:e|ed|ing|ion)|inmemoryfiber|dummy_?payment|demo_?mode|use_?mock|payment_?mock)\b/i,
      },
      {
        name: 'hardcoded secret or password default',
        regex:
          /(?:SPONSOR_SEAL_KEY|SELLER_SEAL_KEY|SPONSOR_SESSION_SECRET|SPONSOR_ADMIN_PASSWORD|SELLER_ADMIN_TOKEN|SELLER_STAGING_API_KEY)\s*(?:\?\?|\|\||=)\s*['"`](?!CHANGE_ME|)[A-Za-z0-9+/=_-]{16,}['"`]/,
      },
      {
        name: 'hardcoded static 64-hex private key / seal key literal',
        regex:
          /\b(?:sealKey|sessionSecret|privateKey|paymentPreimage|adminPassword|apiKey)\s*[:=]\s*['"`](?:0x)?[0-9a-f]{64}['"`]/i,
      },
    ];

    const violations = findPatternViolations(allProdFiles, mockAndFakePatterns);
    expect(violations).toEqual([]);

    // 2. Also forbid any "demo" payment shortcuts / demo toggles in runtime service/UI code
    //    (scripts/generate-sample-photos.ts & scripts/live-demo-stack.ts are CLI scripts, not fake payment adapters).
    const runtimeFiles = [
      ...walkSourceFiles('packages/shared/src'),
      ...walkSourceFiles('api/src'),
      ...walkSourceFiles('seller/src'),
      ...walkSourceFiles('web/src'),
    ];
    const demoPaymentViolations = findPatternViolations(runtimeFiles, [
      {
        name: 'demo payment shortcut',
        regex: /\b(?:demoPayment|demoMode|isDemo|fakePreimage|mockPreimage|bypassPayment)\b/i,
      },
    ]);
    expect(demoPaymentViolations).toEqual([]);
  });

  it('contains ZERO dangerouslySetInnerHTML, innerHTML, eval(, or new Function( in web/src', () => {
    const violations = findPatternViolations(webSourceFiles, [
      { name: 'dangerouslySetInnerHTML', regex: /\bdangerouslySetInnerHTML\b/ },
      { name: 'innerHTML', regex: /\.innerHTML\b|\bouterHTML\b/ },
      { name: 'eval()', regex: /\beval\s*\(/ },
      { name: 'new Function()', regex: /\bnew\s+Function\s*\(/ },
    ]);
    expect(violations).toEqual([]);
  });

  it('forbids localStorage, sessionStorage, and document.cookie in web/src except bibdrop_theme inside web/src/lib/theme.tsx', () => {
    const violations: string[] = [];

    for (const abs of webSourceFiles) {
      const rel = relPath(abs);
      const raw = readFileSync(abs, 'utf8');
      const stripped = stripCommentsPreservingLines(raw);
      const lines = stripped.split(/\r?\n/);

      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx]!;
        if (/\bsessionStorage\b/.test(line) && !/>[^<]*sessionStorage/.test(line)) {
          violations.push(`${rel}:${idx + 1} [sessionStorage]: ${line.trim()}`);
        }
        if (/\bdocument\.cookie\b/.test(line)) {
          violations.push(`${rel}:${idx + 1} [document.cookie]: ${line.trim()}`);
        }
        if (/\blocalStorage\b/.test(line) && !/>[^<]*localStorage/.test(line)) {
          if (rel !== 'web/src/lib/theme.tsx') {
            violations.push(`${rel}:${idx + 1} [localStorage outside theme.tsx]: ${line.trim()}`);
          } else {
            // Inside web/src/lib/theme.tsx, every localStorage access must be keyed strictly by THEME_STORAGE_KEY ('bibdrop_theme').
            if (!line.includes('THEME_STORAGE_KEY')) {
              violations.push(
                `${rel}:${idx + 1} [localStorage key must be THEME_STORAGE_KEY]: ${line.trim()}`,
              );
            }
          }
        }
      }
    }

    // Confirm THEME_STORAGE_KEY in web/src/lib/theme.tsx is literally 'bibdrop_theme'.
    const themeSrc = readFileSync(path.join(REPO_ROOT, 'web/src/lib/theme.tsx'), 'utf8');
    expect(themeSrc).toMatch(/export\s+const\s+THEME_STORAGE_KEY\s*=\s*['"]bibdrop_theme['"]/);
    expect(violations).toEqual([]);
  });

  it('contains ZERO node: built-in imports in web/src or packages/shared/dist/browser.js', () => {
    const nodeImportRegex =
      /(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:|import\s+['"]node:)/;

    const webViolations = findPatternViolations(webSourceFiles, [
      { name: 'node: import in web/src', regex: nodeImportRegex },
    ]);
    expect(webViolations).toEqual([]);

    const sharedBrowserDist = path.join(REPO_ROOT, 'packages/shared/dist/browser.js');
    expect(existsSync(sharedBrowserDist), 'packages/shared/dist/browser.js must exist').toBe(true);
    const browserBundle = readFileSync(sharedBrowserDist, 'utf8');
    expect(browserBundle).not.toMatch(nodeImportRegex);
    expect(browserBundle).not.toMatch(/['"]node:[a-z]+['"]/);

    // Also inspect any relative re-exports from browser.js (e.g. hex.js, shannons.js, errors.js, types.js)
    const reExportMatches = [...browserBundle.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)];
    for (const match of reExportMatches) {
      const target = path.resolve(path.dirname(sharedBrowserDist), match[1]!);
      expect(existsSync(target), `browser.js export target missing: ${target}`).toBe(true);
      const targetSrc = readFileSync(target, 'utf8');
      expect(targetSrc, `${relPath(target)} must not import node: built-ins`).not.toMatch(
        nodeImportRegex,
      );
    }
  });

  it('configures .gitignore to ignore .env, .env.local, .fiber-data/, data/, and *.db', () => {
    const gitignorePath = path.join(REPO_ROOT, '.gitignore');
    expect(existsSync(gitignorePath)).toBe(true);
    const lines = readFileSync(gitignorePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    const has = (pattern: string) => lines.includes(pattern);

    expect(has('.env')).toBe(true);
    expect(has('.env.local') || has('.env.*')).toBe(true);
    expect(has('.fiber-data/')).toBe(true);
    expect(has('data/')).toBe(true);
    expect(has('*.db')).toBe(true);
  });
});
