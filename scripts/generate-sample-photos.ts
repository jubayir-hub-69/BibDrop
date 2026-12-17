#!/usr/bin/env tsx
/**
 * Generates crisp, rights-cleared procedural race finish-line sample JPEG photos
 * into gitignored `data/sample-source/` plus `manifest.json`
 * (`[{ file, bibNumber, photoCode, title }]`).
 *
 * Each generated JPEG embeds dummy EXIF/GPS/Artist/Copyright metadata via `sharp`
 * `.withExif(...)` so `seller:pack` tests can prove GPS/EXIF is genuinely stripped.
 *
 * Usage:
 *   npx tsx scripts/generate-sample-photos.ts [--count 6] [--bibs 3] [--angles 2] [--start-bib 1001] [--out data/sample-source]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { REPO_ROOT, parseCliFlag, parsePositiveIntFlag } from './fiber/_common.js';

export interface SamplePhotoManifestEntry {
  file: string;
  bibNumber: string;
  photoCode: string;
  title: string;
}

interface Palette {
  skyTop: string;
  skyBottom: string;
  sun: string;
  hillFar: string;
  hillNear: string;
  gantry: string;
  accent: string;
  jersey: string;
  shorts: string;
  skin: string;
}

const PALETTES: readonly Palette[] = [
  {
    skyTop: '#0f2942',
    skyBottom: '#f29f67',
    sun: '#ffe3a3',
    hillFar: '#3a4f66',
    hillNear: '#233240',
    gantry: '#141b24',
    accent: '#ff5a36',
    jersey: '#00c2a8',
    shorts: '#161f2c',
    skin: '#d99b72',
  },
  {
    skyTop: '#164e63',
    skyBottom: '#67e8f9',
    sun: '#fef08a',
    hillFar: '#2f6f80',
    hillNear: '#1e4b57',
    gantry: '#111827',
    accent: '#f59e0b',
    jersey: '#ef4444',
    shorts: '#0f172a',
    skin: '#8d5524',
  },
  {
    skyTop: '#1e1b4b',
    skyBottom: '#fb7185',
    sun: '#fde68a',
    hillFar: '#4c3a6e',
    hillNear: '#2e2247',
    gantry: '#18181b',
    accent: '#22d3ee',
    jersey: '#facc15',
    shorts: '#18181b',
    skin: '#e0ac69',
  },
  {
    skyTop: '#0c4a6e',
    skyBottom: '#bae6fd',
    sun: '#fffbeb',
    hillFar: '#3b82a6',
    hillNear: '#1f5470',
    gantry: '#0f172a',
    accent: '#10b981',
    jersey: '#6366f1',
    shorts: '#111827',
    skin: '#c68642',
  },
];

const ANGLE_LABELS = [
  'Finish Arch Sprint',
  'Tape Break Wide',
  'Final 50m Side',
  'Medal Smile Close',
  'Victory Stride',
  'Chute Celebration',
] as const;

function angleCode(index: number): string {
  if (index < 26) {
    return String.fromCharCode(97 + index);
  }
  return `a${index + 1}`;
}

function formatRaceClock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildFinishPhotoSvg(params: {
  width: number;
  height: number;
  bibNumber: string;
  bibIndex: number;
  angleIdx: number;
  angleLabel: string;
}): string {
  const { width, height, bibNumber, bibIndex, angleIdx, angleLabel } = params;
  const p = PALETTES[(bibIndex + angleIdx) % PALETTES.length]!;
  const clockText = formatRaceClock(2472 + bibIndex * 37 + angleIdx * 2);

  // Subtle horizontal framing shift per angle so each shot is visually distinct.
  const runnerShiftX = angleIdx % 2 === 0 ? -24 : 58;
  const runnerScale = angleIdx % 3 === 1 ? 0.92 : angleIdx % 3 === 2 ? 1.08 : 1.0;
  const sunX = 180 + ((bibIndex * 190 + angleIdx * 230) % (width - 360));
  const sunY = 140 + ((bibIndex * 40 + angleIdx * 35) % 90);
  const horizonY = Math.round(height * 0.56);
  const rx = Math.round(width * 0.5 + runnerShiftX);
  const ry = Math.round(height * 0.62);

  // Procedural spectator silhouettes along both barricades.
  const crowdDots: string[] = [];
  for (let i = 0; i < 28; i++) {
    const cx = 24 + i * ((width - 48) / 27);
    if (cx > width * 0.3 && cx < width * 0.7) continue;
    const hVar = 22 + ((i * 17 + bibIndex * 7 + angleIdx * 5) % 18);
    const col = i % 3 === 0 ? '#111827' : i % 3 === 1 ? '#1f2937' : '#334155';
    crowdDots.push(
      `<circle cx="${cx.toFixed(1)}" cy="${horizonY - hVar}" r="11" fill="${col}" opacity="0.88"/>` +
        `<rect x="${(cx - 14).toFixed(1)}" y="${horizonY - hVar + 10}" width="28" height="${hVar + 8}" rx="8" fill="${col}" opacity="0.88"/>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${p.skyTop}"/>
      <stop offset="100%" stop-color="${p.skyBottom}"/>
    </linearGradient>
    <linearGradient id="road" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#334155"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <linearGradient id="tape" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${p.accent}" stop-opacity="0.7"/>
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="${p.accent}" stop-opacity="0.7"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#000000" flood-opacity="0.35"/>
    </filter>
  </defs>

  <!-- Sky & sun -->
  <rect width="${width}" height="${horizonY}" fill="url(#sky)"/>
  <circle cx="${sunX}" cy="${sunY}" r="74" fill="${p.sun}" opacity="0.24"/>
  <circle cx="${sunX}" cy="${sunY}" r="42" fill="${p.sun}" opacity="0.82"/>

  <!-- Distant hills / city ridges -->
  <path d="M0 ${horizonY} L0 ${horizonY - 95} Q${width * 0.22} ${horizonY - 175} ${width * 0.45} ${horizonY - 90} T${width} ${horizonY - 120} L${width} ${horizonY} Z" fill="${p.hillFar}" opacity="0.8"/>
  <path d="M0 ${horizonY} L0 ${horizonY - 55} Q${width * 0.3} ${horizonY - 110} ${width * 0.62} ${horizonY - 45} T${width} ${horizonY - 70} L${width} ${horizonY} Z" fill="${p.hillNear}"/>

  <!-- Crowd silhouettes -->
  ${crowdDots.join('\n  ')}

  <!-- Asphalt finish chute -->
  <rect x="0" y="${horizonY}" width="${width}" height="${height - horizonY}" fill="url(#road)"/>
  <polygon points="${width * 0.33},${horizonY} ${width * 0.67},${horizonY} ${width * 0.96},${height} ${width * 0.04},${height}" fill="#1e293b"/>

  <!-- Perspective lane stripes -->
  <line x1="${width * 0.44}" y1="${horizonY}" x2="${width * 0.32}" y2="${height}" stroke="#cbd5e1" stroke-width="4" stroke-dasharray="22 18" opacity="0.45"/>
  <line x1="${width * 0.56}" y1="${horizonY}" x2="${width * 0.68}" y2="${height}" stroke="#cbd5e1" stroke-width="4" stroke-dasharray="22 18" opacity="0.45"/>

  <!-- Finish line strip -->
  <rect x="${width * 0.16}" y="${height - 132}" width="${width * 0.68}" height="22" fill="#f8fafc" opacity="0.88"/>
  <rect x="${width * 0.16}" y="${height - 132}" width="${width * 0.68}" height="11" fill="${p.accent}" opacity="0.45"/>

  <!-- Side barricades -->
  <polygon points="${width * 0.29},${horizonY - 8} ${width * 0.33},${horizonY - 8} ${width * 0.04},${height} 0,${height} 0,${height - 56}" fill="${p.accent}" opacity="0.85"/>
  <polygon points="${width * 0.67},${horizonY - 8} ${width * 0.71},${horizonY - 8} ${width},${height - 56} ${width},${height} ${width * 0.96},${height}" fill="${p.accent}" opacity="0.85"/>

  <!-- Finish gantry truss -->
  <rect x="${width * 0.25}" y="${horizonY - 260}" width="26" height="275" fill="${p.gantry}"/>
  <rect x="${width * 0.75 - 26}" y="${horizonY - 260}" width="26" height="275" fill="${p.gantry}"/>
  <rect x="${width * 0.23}" y="${horizonY - 295}" width="${width * 0.54}" height="82" rx="10" fill="${p.gantry}" filter="url(#shadow)"/>
  <rect x="${width * 0.23}" y="${horizonY - 221}" width="${width * 0.54}" height="8" fill="${p.accent}"/>
  <text x="${width * 0.5}" y="${horizonY - 252}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="30" font-weight="800" letter-spacing="4" fill="#f8fafc">BIBDROP CITY 10K · FINISH</text>
  <rect x="${width * 0.5 - 92}" y="${horizonY - 332}" width="184" height="44" rx="8" fill="#090d16" stroke="${p.accent}" stroke-width="2.5"/>
  <text x="${width * 0.5}" y="${horizonY - 302}" text-anchor="middle" font-family="DejaVu Sans Mono, Consolas, monospace" font-size="26" font-weight="700" fill="#fde047">${clockText}</text>

  <!-- Runner ground shadow -->
  <ellipse cx="${rx}" cy="${ry + 178 * runnerScale}" rx="${78 * runnerScale}" ry="${18 * runnerScale}" fill="#020617" opacity="0.55"/>

  <!-- Stylized runner with crisp pinned bib -->
  <g transform="translate(${rx}, ${ry}) scale(${runnerScale})" filter="url(#shadow)">
    <!-- Back leg & front leg -->
    <path d="M-18 52 L-62 150" stroke="${p.skin}" stroke-width="28" stroke-linecap="round"/>
    <path d="M22 52 L66 154" stroke="${p.skin}" stroke-width="28" stroke-linecap="round"/>
    <ellipse cx="-68" cy="158" rx="26" ry="12" fill="${p.accent}"/>
    <ellipse cx="74" cy="162" rx="26" ry="12" fill="${p.accent}"/>
    <!-- Shorts -->
    <path d="M-48 16 L48 16 L54 78 L10 78 L0 48 L-10 78 L-54 78 Z" fill="${p.shorts}"/>
    <!-- Arms -->
    <path d="M-46 -98 L-106 -140" stroke="${p.skin}" stroke-width="24" stroke-linecap="round"/>
    <path d="M46 -98 L106 -140" stroke="${p.skin}" stroke-width="24" stroke-linecap="round"/>
    <!-- Torso / jersey -->
    <path d="M-56 -112 Q0 -128 56 -112 L64 24 L-64 24 Z" fill="${p.jersey}"/>
    <path d="M-56 -112 L0 -76 L56 -112 L56 -88 L0 -52 L-56 -88 Z" fill="#ffffff" opacity="0.22"/>
    <!-- Head & headband -->
    <circle cx="0" cy="-164" r="38" fill="${p.skin}"/>
    <rect x="-37" y="-182" width="74" height="14" rx="6" fill="${p.accent}"/>
    <!-- Pinned race bib card -->
    <rect x="-50" y="-76" width="100" height="72" rx="6" fill="#ffffff" stroke="#0f172a" stroke-width="2.5"/>
    <rect x="-50" y="-76" width="100" height="16" rx="4" fill="${p.accent}"/>
    <text x="0" y="-64" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="10" font-weight="800" letter-spacing="1.5" fill="#ffffff">BIBDROP</text>
    <text x="0" y="-20" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="36" font-weight="900" fill="#0f172a">${escapeXml(bibNumber)}</text>
    <circle cx="-42" cy="-68" r="2.2" fill="#e2e8f0"/>
    <circle cx="42" cy="-68" r="2.2" fill="#e2e8f0"/>
    <circle cx="-42" cy="-12" r="2.2" fill="#94a3b8"/>
    <circle cx="42" cy="-12" r="2.2" fill="#94a3b8"/>
  </g>

  <!-- Finish tape -->
  <path d="M${width * 0.14} ${ry + 18} Q${rx} ${ry - 26} ${width * 0.86} ${ry + 18}" fill="none" stroke="url(#tape)" stroke-width="10" opacity="0.9"/>

  <!-- Subtle corner shot tag (proves unique procedural sample) -->
  <rect x="24" y="${height - 54}" width="318" height="32" rx="6" fill="#020617" opacity="0.62"/>
  <text x="38" y="${height - 33}" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#e2e8f0">Bib #${escapeXml(bibNumber)} · ${escapeXml(angleLabel)} · Sample</text>
</svg>`;
}

export async function generateSamplePhotos(options: {
  bibs: number;
  angles: number;
  count?: number;
  startBib: number;
  outDir: string;
  width: number;
  height: number;
}): Promise<SamplePhotoManifestEntry[]> {
  const { bibs, angles, count, startBib, outDir, width, height } = options;
  mkdirSync(outDir, { recursive: true });

  const total = count ?? bibs * angles;
  const manifest: SamplePhotoManifestEntry[] = [];

  for (let i = 0; i < total; i++) {
    const bibIndex = Math.floor(i / angles);
    const angleIdx = i % angles;
    const bibNumber = String(startBib + bibIndex);
    const code = angleCode(angleIdx);
    const photoCode = `${bibNumber}-${code}`;
    const file = `${photoCode}.jpg`;
    const angleLabel = ANGLE_LABELS[angleIdx % ANGLE_LABELS.length]!;
    const title = `Bib #${bibNumber} — ${angleLabel}`;

    const svg = buildFinishPhotoSvg({
      width,
      height,
      bibNumber,
      bibIndex,
      angleIdx,
      angleLabel,
    });

    // Embed dummy EXIF/GPS/Artist/Copyright metadata so `seller:pack` stripping can be proven.
    const jpegBuf = await sharp(Buffer.from(svg, 'utf8'))
      .withExif({
        IFD0: {
          Artist: 'BibDrop Sample Photographer',
          Copyright: 'Copyright 2026 BibDrop Demo (Rights-Cleared Procedural)',
          Make: 'BibDropCam',
          Model: 'Demo-R1',
          Software: 'BibDrop Sample Generator v1',
          ImageDescription: `Sample finish-line photo for bib ${bibNumber} (${photoCode})`,
        },
        IFD2: {
          DateTimeOriginal: '2026:12:17 08:41:18',
          UserComment: `DEMO_EXIF_MUST_BE_STRIPPED:${photoCode}`,
        },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '37/1 46/1 2999/100',
          GPSLongitudeRef: 'W',
          GPSLongitude: '122/1 25/1 984/100',
          GPSAltitudeRef: '0',
          GPSAltitude: '15/1',
        },
      })
      .jpeg({ quality: 88 })
      .toBuffer();

    writeFileSync(path.join(outDir, file), jpegBuf);
    manifest.push({ file, bibNumber, photoCode, title });
  }

  const manifestPath = path.join(outDir, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/generate-sample-photos.ts');
if (isMain) {
  const argv = process.argv.slice(2);
  (async () => {
    const angles = parsePositiveIntFlag(parseCliFlag(argv, 'angles'), 2, 'angles');
    const countRaw = parseCliFlag(argv, 'count');
    const count = countRaw !== undefined ? parsePositiveIntFlag(countRaw, 6, 'count') : undefined;
    const defaultBibs = count !== undefined ? Math.ceil(count / angles) : 3;
    const bibs = parsePositiveIntFlag(parseCliFlag(argv, 'bibs'), defaultBibs, 'bibs');
    const startBib = parsePositiveIntFlag(parseCliFlag(argv, 'start-bib'), 1001, 'start-bib');
    const width = parsePositiveIntFlag(parseCliFlag(argv, 'width'), 1200, 'width');
    const height = parsePositiveIntFlag(parseCliFlag(argv, 'height'), 800, 'height');
    const outFlag = parseCliFlag(argv, 'out') ?? path.join('data', 'sample-source');
    const outDir = path.resolve(REPO_ROOT, outFlag);

    if (bibs > 500 || angles > 26 || (count !== undefined && count > 2500)) {
      throw new Error('Requested sample photo count exceeds generator safety limits');
    }

    const started = Date.now();
    const manifest = await generateSamplePhotos({
      bibs,
      angles,
      count,
      startBib,
      outDir,
      width,
      height,
    });
    const relOut = path.relative(REPO_ROOT, outDir) || outDir;
    console.log(
      `[generate-sample-photos] Generated ${manifest.length} JPEG(s) (${width}x${height}, with dummy EXIF/GPS/Artist/Copyright) + manifest.json in ${relOut} (${Date.now() - started}ms)`,
    );
  })().catch((err) => {
    console.error(
      `[generate-sample-photos] ERROR: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
