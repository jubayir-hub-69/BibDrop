import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FiberRpcClient } from '@bibdrop/api/fiber';
import {
  ValidationError,
  formatCkb,
  parseCkbToShannons,
} from '@bibdrop/shared';
import { MAX_SQLITE_INT, loadSellerConfig } from './config.js';
import { startGalleryServer } from './index.js';
import { packBatchFromDirectory, repairStagedOffer } from './pack.js';
import { SponsorStageClient } from './stage-client.js';
import { SellerStore, toPublicSellerOffer } from './store.js';

function printUsage(): void {
  console.log(
    [
      'BibDrop Seller CLI',
      '',
      'Usage:',
      '  pack   --dir <path> [--manifest <path>] [--event-id <id>] [--photographer-id <id>]',
      '         [--price-ckb 1] [--expiry 3600] [--concurrency 4] [--skip-existing] [--stage|--no-stage] [--overwrite]',
      '  repair --offer-id <id>',
      '  list   [--event-id <id>] [--bib <bib>] [--page 1] [--limit 50] [--json]',
      '  serve',
    ].join('\n'),
  );
}

interface ParsedArgs {
  flags: Map<string, string | boolean>;
  positionals: string[];
}

function parseFlags(argv: readonly string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  const booleanFlags = new Set([
    'skip-existing',
    'stage',
    'no-stage',
    'overwrite',
    'json',
    'help',
    'h',
  ]);

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx >= 0) {
        flags.set(body.slice(0, eqIdx), body.slice(eqIdx + 1));
      } else if (booleanFlags.has(body)) {
        flags.set(body, true);
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new ValidationError(`Flag --${body} requires a value`);
        }
        flags.set(body, next);
        i += 1;
      }
    } else if (token === '-h') {
      flags.set('help', true);
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function getStringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new ValidationError(`Flag --${name} must be a non-empty string`);
  }
  return val.trim();
}

function getPositiveIntFlag(
  flags: Map<string, string | boolean>,
  name: string,
): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) {
    return undefined;
  }
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new ValidationError(`Flag --${name} must be a positive integer`);
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num)) {
    throw new ValidationError(`Flag --${name} exceeds safe integer range`);
  }
  return num;
}

function buildFiberClient(url: string, timeoutMs: number, bearerToken?: string): FiberRpcClient {
  return bearerToken !== undefined
    ? new FiberRpcClient({ url, timeoutMs, bearerToken })
    : new FiberRpcClient({ url, timeoutMs });
}

/**
 * Resolves a CLI path relative to `INIT_CWD` (set by npm workspaces to the caller's original
 * directory before changing cwd to `seller/`), falling back to `process.cwd()`.
 */
export function resolveCliPath(
  rawPath: string,
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string {
  if (path.isAbsolute(rawPath)) {
    return path.normalize(rawPath);
  }
  const initCwd = env['INIT_CWD'];
  const baseDir = initCwd !== undefined && initCwd.trim().length > 0 ? initCwd : cwd;
  return path.resolve(baseDir, rawPath);
}

async function runPack(argv: readonly string[]): Promise<number> {
  const { flags } = parseFlags(argv);
  if (flags.get('help')) {
    printUsage();
    return 0;
  }

  const rawDir = getStringFlag(flags, 'dir');
  if (!rawDir) {
    throw new ValidationError('pack requires --dir <path>');
  }
  const dir = resolveCliPath(rawDir);
  if (flags.get('stage') === true && flags.get('no-stage') === true) {
    throw new ValidationError('Cannot specify both --stage and --no-stage');
  }

  const config = loadSellerConfig();
  const stage = flags.get('no-stage') === true ? false : true;
  const skipExisting = flags.get('skip-existing') === true;
  const overwrite = flags.get('overwrite') === true;
  const rawManifestPath = getStringFlag(flags, 'manifest');
  const manifestPath = rawManifestPath !== undefined ? resolveCliPath(rawManifestPath) : undefined;
  const priceCkb = getStringFlag(flags, 'price-ckb');
  const priceShannons =
    priceCkb !== undefined
      ? parseCkbToShannons(priceCkb, { label: '--price-ckb', allowZero: false, max: MAX_SQLITE_INT })
      : config.defaultPriceShannons;
  const expirySeconds = getPositiveIntFlag(flags, 'expiry') ?? config.defaultInvoiceExpirySeconds;
  const concurrency = getPositiveIntFlag(flags, 'concurrency') ?? config.packConcurrency;
  if (concurrency < 1 || concurrency > 16) {
    throw new ValidationError('--concurrency must be between 1 and 16');
  }

  const stageClient = new SponsorStageClient({
    baseUrl: config.sponsorApiUrl,
    apiKey: config.stagingApiKey,
  });

  let eventId = getStringFlag(flags, 'event-id');
  let photographerId = getStringFlag(flags, 'photographer-id');
  if (!eventId || !photographerId) {
    if (!stage) {
      throw new ValidationError('--event-id and --photographer-id are required when using --no-stage');
    }
    const health = await stageClient.checkHealth();
    eventId = eventId ?? health.eventId;
    photographerId = photographerId ?? health.photographerId;
  }

  const fiberClient = buildFiberClient(
    config.fiberRpcUrl,
    config.fiberRpcTimeoutMs,
    config.fiberRpcBearerToken,
  );
  const store = new SellerStore({ dataDir: config.dataDir, dbPath: config.dbPath });

  try {
    console.log(
      `Packing from ${path.resolve(dir)} (event=${eventId}, photographer=${photographerId}, price=${formatCkb(priceShannons, { includeUnit: true })}, expiry=${expirySeconds}s, concurrency=${concurrency}, stage=${stage}, skipExisting=${skipExisting})`,
    );

    const batchInput: Parameters<typeof packBatchFromDirectory>[0] = {
      dir,
      eventId,
      photographerId,
      priceShannons,
      expirySeconds,
      currency: config.currency,
      sellerSealKey: config.sealKey,
      fiberClient,
      stageClient: stage ? stageClient : null,
      store,
      concurrency,
      skipExisting,
      overwrite,
      stage,
      maxUploadBytes: config.maxUploadBytes,
      onProgress: (p) => {
        const prefix = `[${p.completed}/${p.total}]`;
        if (p.item.status === 'failed') {
          console.error(`${prefix} FAILED ${p.item.file} (${p.item.photoCode}): ${p.item.error}`);
        } else if (p.item.status === 'skipped') {
          console.log(`${prefix} SKIP   ${p.item.file} (${p.item.photoCode}, bib=${p.item.bibNumber})`);
        } else {
          console.log(
            `${prefix} OK     ${p.item.file} -> ${p.item.offer?.offerId ?? ''} (bib=${p.item.bibNumber}, hash=${p.item.offer?.paymentHashMasked ?? ''}, staged=${String(p.item.offer?.stagedRemote ?? false)})`,
          );
        }
      },
    };
    if (manifestPath !== undefined) {
      batchInput.manifestPath = manifestPath;
    }

    const summary = await packBatchFromDirectory(batchInput);
    console.log(
      `Done: total=${summary.total} packed=${summary.packed} skipped=${summary.skipped} failed=${summary.failed}`,
    );
    return summary.failed === 0 ? 0 : 1;
  } finally {
    store.close();
  }
}

async function runRepair(argv: readonly string[]): Promise<number> {
  const { flags } = parseFlags(argv);
  if (flags.get('help')) {
    printUsage();
    return 0;
  }
  const offerId = getStringFlag(flags, 'offer-id');
  if (!offerId) {
    throw new ValidationError('repair requires --offer-id <id>');
  }

  const config = loadSellerConfig();
  const stageClient = new SponsorStageClient({
    baseUrl: config.sponsorApiUrl,
    apiKey: config.stagingApiKey,
  });
  const store = new SellerStore({ dataDir: config.dataDir, dbPath: config.dbPath });

  try {
    const res = await repairStagedOffer({
      offerId,
      sellerSealKey: config.sealKey,
      stageClient,
      store,
    });
    console.log(
      JSON.stringify(
        {
          repaired: true,
          offerId: res.offer.offerId,
          paymentHashMasked: res.offer.paymentHashMasked,
          previousCiphertextSha256: res.previousCiphertextSha256,
          ciphertextSha256: res.offer.ciphertextSha256,
          ciphertextBytes: res.offer.ciphertextBytes,
        },
        null,
        2,
      ),
    );
    return 0;
  } finally {
    store.close();
  }
}

function runList(argv: readonly string[]): number {
  const { flags } = parseFlags(argv);
  if (flags.get('help')) {
    printUsage();
    return 0;
  }
  const config = loadSellerConfig();
  const store = new SellerStore({ dataDir: config.dataDir, dbPath: config.dbPath });

  try {
    const eventId = getStringFlag(flags, 'event-id');
    const bibNumber = getStringFlag(flags, 'bib');
    const page = getPositiveIntFlag(flags, 'page') ?? 1;
    const limit = getPositiveIntFlag(flags, 'limit') ?? 50;
    const asJson = flags.get('json') === true;

    const filter: { eventId?: string; bibNumber?: string; page: number; limit: number } = {
      page,
      limit,
    };
    if (eventId !== undefined) {
      filter.eventId = eventId;
    }
    if (bibNumber !== undefined) {
      filter.bibNumber = bibNumber;
    }

    const { items, total } = store.listOffers(filter);
    const publicItems = items.map(toPublicSellerOffer);

    if (asJson) {
      console.log(JSON.stringify({ total, page, limit, items: publicItems }, null, 2));
      return 0;
    }

    console.log(`Offers: showing ${publicItems.length} of ${total} (page ${page}, limit ${limit})`);
    for (const item of publicItems) {
      const priceCkb = formatCkb(BigInt(item.priceShannons), { includeUnit: true });
      const expiresIso = new Date(item.invoiceExpiresAtMs).toISOString();
      console.log(
        `  ${item.offerId}  bib=${item.bibNumber}  code=${item.photoCode}  price=${priceCkb}  staged=${item.stagedRemote}  hash=${item.paymentHashMasked}  expires=${expiresIso}`,
      );
    }
    return 0;
  } finally {
    store.close();
  }
}

export async function runCli(argv: readonly string[]): Promise<number> {
  if (argv.length === 0) {
    printUsage();
    return 1;
  }
  const first = argv[0]!;
  if (first === 'help' || first === '--help' || first === '-h') {
    printUsage();
    return 0;
  }
  if (first === 'pack') {
    return runPack(argv.slice(1));
  }
  // Support `npm run pack -w @bibdrop/seller -- --dir <path>` seamlessly.
  if (first.startsWith('--') && argv.some((a) => a === '--dir' || a.startsWith('--dir='))) {
    return runPack(argv);
  }
  if (first === 'repair') {
    return runRepair(argv.slice(1));
  }
  if (first === 'list') {
    return runList(argv.slice(1));
  }
  if (first === 'serve') {
    const running = await startGalleryServer();
    await running.waitUntilClosed;
    return 0;
  }

  console.error(`Unknown subcommand: ${first}`);
  printUsage();
  return 1;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Error: ${msg}`);
      process.exitCode = 1;
    });
}
