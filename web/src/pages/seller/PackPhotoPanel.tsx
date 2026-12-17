import {
  AlertCircle,
  ImagePlus,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { isApiClientError } from '../../api/http';
import { packGalleryPhoto } from '../../api/seller-api';
import type { SellerOfferPublic } from '../../api/types';
import { CopyButton } from '../../components/CopyButton';
import { useToast } from '../../components/Toast';
import { formatBytes, safeParseCkbInput } from '../../lib/format';
import { isGalleryOfflineError } from './gallery-errors';

const ACCEPTED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ACCEPTED_EXT_RE = /\.(jpe?g|png|webp)$/i;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const BIB_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const PHOTO_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const EXPIRY_PRESETS = [
  { label: '15m', seconds: '900' },
  { label: '1h', seconds: '3600' },
  { label: '6h', seconds: '21600' },
  { label: '24h', seconds: '86400' },
] as const;

const BATCH_CLI_CMD = 'npm run seller:pack -- --dir data/sample-source --skip-existing';

interface FormFieldErrors {
  file?: string;
  bibNumber?: string;
  photoCode?: string;
  priceCkb?: string;
  expirySeconds?: string;
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').trim();
}

function suggestFromFilename(filename: string): { bibSuggestion: string; codeSuggestion: string } {
  const stem = stripExtension(filename);
  const firstToken = stem.split(/[-_\s]+/)[0] ?? '';
  const bibClean = firstToken.replace(/[^A-Za-z0-9-]/g, '').slice(0, 32);
  const bibSuggestion = BIB_NUMBER_RE.test(bibClean) ? bibClean : '';

  const codeRaw = stem.replace(/[^A-Za-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 128);
  const codeSuggestion = PHOTO_CODE_RE.test(codeRaw) ? codeRaw : '';
  return { bibSuggestion, codeSuggestion };
}

function isSupportedImageFile(file: File): boolean {
  if (ACCEPTED_MIME_TYPES.has(file.type)) {
    return true;
  }
  return file.type === '' && ACCEPTED_EXT_RE.test(file.name);
}

function validateFields(values: {
  file: File | null;
  bibNumber: string;
  photoCode: string;
  priceCkb: string;
  expirySeconds: string;
}): FormFieldErrors {
  const errors: FormFieldErrors = {};

  if (!values.file) {
    errors.file = 'Select a JPEG, PNG, or WebP race photo to pack.';
  } else if (!isSupportedImageFile(values.file)) {
    errors.file = 'Unsupported file format. Choose a JPEG, PNG, or WebP image.';
  } else if (values.file.size === 0) {
    errors.file = 'Selected image file is empty.';
  } else if (values.file.size > MAX_UPLOAD_BYTES) {
    errors.file = `File exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} maximum upload size.`;
  }

  const bib = values.bibNumber.trim();
  if (bib.length === 0) {
    errors.bibNumber = 'Bib number is required (e.g., 1001 or A-42).';
  } else if (!BIB_NUMBER_RE.test(bib)) {
    errors.bibNumber = 'Use 1–32 letters or digits (hyphens allowed after the first character).';
  }

  const code = values.photoCode.trim();
  if (code.length > 0 && !PHOTO_CODE_RE.test(code)) {
    errors.photoCode = 'Start with a letter/digit; allowed separators: . _ : - (max 128 chars).';
  }

  const parsedPrice = safeParseCkbInput(values.priceCkb, {
    allowZero: false,
    label: 'Price (tCKB)',
  });
  if (!parsedPrice.ok) {
    errors.priceCkb = parsedPrice.error;
  }

  const expStr = values.expirySeconds.trim();
  if (!/^[1-9][0-9]*$/.test(expStr)) {
    errors.expirySeconds = 'Enter a whole number of seconds (minimum 60).';
  } else {
    const expNum = Number(expStr);
    if (!Number.isSafeInteger(expNum) || expNum < 60) {
      errors.expirySeconds = 'Invoice expiry must be at least 60 seconds.';
    } else if (expNum > 2_592_000) {
      errors.expirySeconds = 'Invoice expiry cannot exceed 30 days (2,592,000 seconds).';
    }
  }

  return errors;
}

export interface PackPhotoPanelProps {
  onPacked: (offer: SellerOfferPublic) => void;
  onUnauthorized: () => void;
  onServerOffline: () => void;
}

export function PackPhotoPanel({
  onPacked,
  onUnauthorized,
  onServerOffline,
}: PackPhotoPanelProps) {
  const toast = useToast();

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [bibNumber, setBibNumber] = useState('');
  const [photoCode, setPhotoCode] = useState('');
  const [photoCodeCustomized, setPhotoCodeCustomized] = useState(false);
  const [title, setTitle] = useState('');
  const [priceCkb, setPriceCkb] = useState('1');
  const [expirySeconds, setExpirySeconds] = useState('3600');
  const [overwrite, setOverwrite] = useState(false);

  const [touched, setTouched] = useState<Record<keyof FormFieldErrors, boolean>>({
    file: false,
    bibNumber: false,
    photoCode: false,
    priceCkb: false,
    expirySeconds: false,
  });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bibInputRef = useRef<HTMLInputElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const priceInputRef = useRef<HTMLInputElement | null>(null);
  const expiryInputRef = useRef<HTMLInputElement | null>(null);

  const formHeadingId = useId();
  const fileId = useId();
  const fileErrId = useId();
  const bibId = useId();
  const bibErrId = useId();
  const codeId = useId();
  const codeHintId = useId();
  const codeErrId = useId();
  const titleId = useId();
  const priceId = useId();
  const priceHintId = useId();
  const priceErrId = useId();
  const expiryId = useId();
  const expiryErrId = useId();
  const overwriteId = useId();

  // Create and strictly revoke object URL for local preview thumbnail.
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const errors = validateFields({ file, bibNumber, photoCode, priceCkb, expirySeconds });
  const visibleErrors: FormFieldErrors = {
    file: submitAttempted || touched.file ? errors.file : undefined,
    bibNumber: submitAttempted || touched.bibNumber ? errors.bibNumber : undefined,
    photoCode: submitAttempted || touched.photoCode ? errors.photoCode : undefined,
    priceCkb: submitAttempted || touched.priceCkb ? errors.priceCkb : undefined,
    expirySeconds: submitAttempted || touched.expirySeconds ? errors.expirySeconds : undefined,
  };

  const parsedPricePreview = safeParseCkbInput(priceCkb, {
    allowZero: false,
    label: 'Price (tCKB)',
  });

  const applySelectedFile = (nextFile: File | null) => {
    setServerError(null);
    setTouched((prev) => ({ ...prev, file: true }));
    if (!nextFile) {
      setFile(null);
      return;
    }
    if (!isSupportedImageFile(nextFile)) {
      setFile(null);
      toast.error('Unsupported image type', 'Please select a JPEG, PNG, or WebP photo.');
      return;
    }
    if (nextFile.size > MAX_UPLOAD_BYTES) {
      setFile(null);
      toast.error(
        'Photo too large',
        `Maximum upload size is ${formatBytes(MAX_UPLOAD_BYTES)}.`,
      );
      return;
    }

    setFile(nextFile);
    const { bibSuggestion, codeSuggestion } = suggestFromFilename(nextFile.name);
    if (bibNumber.trim().length === 0 && bibSuggestion) {
      setBibNumber(bibSuggestion);
    }
    if (!photoCodeCustomized && codeSuggestion) {
      setPhotoCode(codeSuggestion);
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0] ?? null;
    applySelectedFile(selected);
    // Reset input value so re-selecting the same filename triggers onChange cleanly.
    event.target.value = '';
  };

  const handleDragOver = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragOver) {
      setDragOver(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLLabelElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragOver(false);
    const dropped = event.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      applySelectedFile(dropped);
    }
  };

  const handleBibChange = (nextBib: string) => {
    setBibNumber(nextBib);
    setServerError(null);
    if (!photoCodeCustomized && !file) {
      const trimmed = nextBib.trim();
      setPhotoCode(trimmed.length > 0 ? `${trimmed}-a` : '');
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitAttempted(true);
    setServerError(null);

    const currentErrors = validateFields({ file, bibNumber, photoCode, priceCkb, expirySeconds });
    if (Object.keys(currentErrors).length > 0) {
      if (currentErrors.file) {
        fileInputRef.current?.focus();
      } else if (currentErrors.bibNumber) {
        bibInputRef.current?.focus();
      } else if (currentErrors.photoCode) {
        codeInputRef.current?.focus();
      } else if (currentErrors.priceCkb) {
        priceInputRef.current?.focus();
      } else if (currentErrors.expirySeconds) {
        expiryInputRef.current?.focus();
      }
      return;
    }

    const parsedPrice = safeParseCkbInput(priceCkb, {
      allowZero: false,
      label: 'Price (tCKB)',
    });
    if (!file || !parsedPrice.ok) {
      return;
    }

    const parsedExpiry = Number(expirySeconds.trim());

    setSubmitting(true);
    try {
      const result = await packGalleryPhoto({
        file,
        bibNumber: bibNumber.trim(),
        photoCode: photoCode.trim() || undefined,
        title: title.trim() || undefined,
        priceShannons: parsedPrice.shannonsString,
        expirySeconds: parsedExpiry,
        stage: true,
        overwrite,
      });

      toast.success(
        result.created ? 'Photo packed & staged' : 'Staged offer updated',
        `Bib #${result.offer.bibNumber} (${result.offer.photoCode}) · Invoice ${result.offer.paymentHashMasked}`,
      );

      // Reset per-photo fields while preserving price & expiry preferences for fast race uploads.
      setFile(null);
      setBibNumber('');
      setPhotoCode('');
      setPhotoCodeCustomized(false);
      setTitle('');
      setOverwrite(false);
      setSubmitAttempted(false);
      setTouched({
        file: false,
        bibNumber: false,
        photoCode: false,
        priceCkb: false,
        expirySeconds: false,
      });

      onPacked(result.offer);
    } catch (err) {
      if (isGalleryOfflineError(err)) {
        onServerOffline();
        return;
      }
      if (isApiClientError(err)) {
        if (err.status === 401) {
          onUnauthorized();
          return;
        }
        setServerError(err.message);
        toast.error('Pack & stage failed', err.message);
      } else {
        const message = err instanceof Error ? err.message : 'Unable to pack photo';
        setServerError(message);
        toast.error('Pack & stage failed', message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <aside className="stack seller-pack-card" aria-labelledby={formHeadingId}>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 id={formHeadingId} style={{ fontSize: 'var(--text-md)', fontWeight: 700 }}>
              Pack &amp; Stage Photo
            </h2>
            <p className="text-xs text-secondary" style={{ marginTop: 3 }}>
              Encrypt master locally &amp; mint a live Fiber invoice
            </p>
          </div>
          <span className="badge badge-neutral mono">AES-256-GCM</span>
        </div>

        <div className="card-body">
          <form
            className="seller-pack-form"
            aria-labelledby={formHeadingId}
            method="post"
            encType="multipart/form-data"
            noValidate
            onSubmit={(e) => void handleSubmit(e)}
          >
            {/* File Dropzone / Local Preview */}
            <div className="field">
              <span className="field-label">
                Source Photo <span aria-hidden="true">*</span>
              </span>

              {file && previewUrl ? (
                <div className="seller-preview-box">
                  <img
                    src={previewUrl}
                    alt={`Local preview of ${file.name}`}
                    className="seller-preview-thumb"
                  />
                  <div className="seller-preview-meta">
                    <span className="seller-preview-name" title={file.name}>
                      {file.name}
                    </span>
                    <span className="text-xs text-muted tnum">
                      {formatBytes(file.size)} · {file.type || 'image'}
                    </span>
                  </div>
                  <div className="cluster-sm">
                    <label htmlFor={fileId} className="btn btn-secondary btn-sm">
                      <span>Change</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      aria-label="Remove selected photo"
                      onClick={() => {
                        setFile(null);
                        setTouched((prev) => ({ ...prev, file: true }));
                      }}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <input
                    ref={fileInputRef}
                    id={fileId}
                    name="file"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={handleFileChange}
                  />
                </div>
              ) : (
                <label
                  htmlFor={fileId}
                  className="seller-dropzone-label"
                  data-drag-over={dragOver ? 'true' : 'false'}
                  data-invalid={visibleErrors.file ? 'true' : 'false'}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                >
                  <input
                    ref={fileInputRef}
                    id={fileId}
                    name="file"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    aria-invalid={visibleErrors.file ? 'true' : 'false'}
                    aria-describedby={visibleErrors.file ? fileErrId : undefined}
                    onChange={handleFileChange}
                  />
                  <span className="seller-dropzone-icon" aria-hidden="true">
                    <ImagePlus size={20} />
                  </span>
                  <span style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                    {dragOver ? 'Drop race photo here' : 'Drop photo or click to browse'}
                  </span>
                  <span className="text-xs text-muted">
                    JPEG, PNG, or WebP · Max {formatBytes(MAX_UPLOAD_BYTES)}
                  </span>
                </label>
              )}

              {visibleErrors.file ? (
                <span id={fileErrId} className="seller-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{visibleErrors.file}</span>
                </span>
              ) : null}
            </div>

            {/* Bib Number & Photo Code */}
            <div className="seller-form-grid-2">
              <div className="field">
                <label htmlFor={bibId} className="field-label">
                  Bib Number <span aria-hidden="true">*</span>
                </label>
                <input
                  ref={bibInputRef}
                  id={bibId}
                  name="bibNumber"
                  type="text"
                  className="input seller-field-input mono"
                  value={bibNumber}
                  onChange={(e) => handleBibChange(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, bibNumber: true }))}
                  placeholder="1001"
                  required
                  maxLength={32}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="next"
                  aria-invalid={visibleErrors.bibNumber ? 'true' : 'false'}
                  aria-describedby={visibleErrors.bibNumber ? bibErrId : undefined}
                />
                {visibleErrors.bibNumber ? (
                  <span id={bibErrId} className="seller-field-error">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{visibleErrors.bibNumber}</span>
                  </span>
                ) : null}
              </div>

              <div className="field">
                <label htmlFor={codeId} className="field-label">
                  Photo Code
                </label>
                <input
                  ref={codeInputRef}
                  id={codeId}
                  name="photoCode"
                  type="text"
                  className="input seller-field-input mono"
                  value={photoCode}
                  onChange={(e) => {
                    setPhotoCode(e.target.value);
                    setPhotoCodeCustomized(e.target.value.trim().length > 0);
                    setServerError(null);
                  }}
                  onBlur={() => setTouched((prev) => ({ ...prev, photoCode: true }))}
                  placeholder="1001-finish"
                  maxLength={128}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="next"
                  aria-invalid={visibleErrors.photoCode ? 'true' : 'false'}
                  aria-describedby={
                    visibleErrors.photoCode ? `${codeHintId} ${codeErrId}` : codeHintId
                  }
                />
                <span id={codeHintId} className="field-hint">
                  Auto-suggested from file/bib
                </span>
                {visibleErrors.photoCode ? (
                  <span id={codeErrId} className="seller-field-error">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{visibleErrors.photoCode}</span>
                  </span>
                ) : null}
              </div>
            </div>

            {/* Optional Title */}
            <div className="field">
              <label htmlFor={titleId} className="field-label">
                Title <span className="text-muted text-xs">(optional)</span>
              </label>
              <input
                id={titleId}
                name="title"
                type="text"
                className="input seller-field-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Finish line sprint — City 10K"
                maxLength={240}
                enterKeyHint="next"
              />
            </div>

            {/* Price (tCKB) & Invoice Expiry */}
            <div className="seller-form-grid-2">
              <div className="field">
                <label htmlFor={priceId} className="field-label">
                  Price (tCKB) <span aria-hidden="true">*</span>
                </label>
                <input
                  ref={priceInputRef}
                  id={priceId}
                  name="priceCkb"
                  type="text"
                  inputMode="decimal"
                  className="input seller-field-input mono tnum"
                  value={priceCkb}
                  onChange={(e) => {
                    setPriceCkb(e.target.value);
                    setServerError(null);
                  }}
                  onBlur={() => setTouched((prev) => ({ ...prev, priceCkb: true }))}
                  placeholder="1"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="next"
                  aria-invalid={visibleErrors.priceCkb ? 'true' : 'false'}
                  aria-describedby={
                    visibleErrors.priceCkb ? `${priceHintId} ${priceErrId}` : priceHintId
                  }
                />
                <span id={priceHintId} className="field-hint tnum">
                  {parsedPricePreview.ok
                    ? `${BigInt(parsedPricePreview.shannonsString).toLocaleString()} shannons`
                    : 'Up to 8 decimal places'}
                </span>
                {visibleErrors.priceCkb ? (
                  <span id={priceErrId} className="seller-field-error">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{visibleErrors.priceCkb}</span>
                  </span>
                ) : null}
              </div>

              <div className="field">
                <label htmlFor={expiryId} className="field-label">
                  Invoice Expiry (s) <span aria-hidden="true">*</span>
                </label>
                <input
                  ref={expiryInputRef}
                  id={expiryId}
                  name="expirySeconds"
                  type="text"
                  inputMode="numeric"
                  className="input seller-field-input mono tnum"
                  value={expirySeconds}
                  onChange={(e) => {
                    setExpirySeconds(e.target.value);
                    setServerError(null);
                  }}
                  onBlur={() => setTouched((prev) => ({ ...prev, expirySeconds: true }))}
                  placeholder="3600"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="done"
                  aria-invalid={visibleErrors.expirySeconds ? 'true' : 'false'}
                  aria-describedby={visibleErrors.expirySeconds ? expiryErrId : undefined}
                />
                <div className="seller-expiry-presets" role="group" aria-label="Expiry presets">
                  {EXPIRY_PRESETS.map((preset) => (
                    <button
                      key={preset.seconds}
                      type="button"
                      className="seller-chip-btn"
                      aria-pressed={expirySeconds.trim() === preset.seconds}
                      onClick={() => {
                        setExpirySeconds(preset.seconds);
                        setTouched((prev) => ({ ...prev, expirySeconds: true }));
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                {visibleErrors.expirySeconds ? (
                  <span id={expiryErrId} className="seller-field-error">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{visibleErrors.expirySeconds}</span>
                  </span>
                ) : null}
              </div>
            </div>

            {/* Overwrite Toggle */}
            <div className="seller-checkbox-row">
              <input
                id={overwriteId}
                name="overwrite"
                type="checkbox"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.target.checked)}
              />
              <label htmlFor={overwriteId} className="seller-checkbox-label">
                <span>Overwrite existing photo code</span>
                <span className="text-xs text-muted" style={{ fontWeight: 400 }}>
                  Replaces an unpaid or expired staged offer with the same photo code. Paid
                  invoices are always protected.
                </span>
              </label>
            </div>

            {/* Privacy / Security Assurance */}
            <div className="seller-privacy-strip">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>
                Strips EXIF &amp; GPS locally · Mints Fiber invoice on your node · Never sends
                payment preimage or plaintext to Sponsor
              </span>
            </div>

            {serverError ? (
              <div className="callout callout-danger" role="alert">
                <AlertCircle
                  size={16}
                  style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                  aria-hidden="true"
                />
                <span>{serverError}</span>
              </div>
            ) : null}

            <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
              <Upload size={16} aria-hidden="true" />
              <span>{submitting ? 'Encrypting & Staging…' : 'Pack & Stage Photo'}</span>
            </button>
          </form>
        </div>
      </div>

      {/* Collapsible Batch CLI Helper Card (modern-web-guidance `accordion`) */}
      <details className="seller-disclosure seller-disclosure-standalone">
        <summary>
          <Terminal size={14} aria-hidden="true" />
          <span>Batch CLI (Up to 2,000+ Photos)</span>
        </summary>
        <div className="seller-disclosure-body">
          <p className="text-xs text-secondary" style={{ lineHeight: 1.55 }}>
            For full race-day shoots, pack an entire directory or CSV/JSON manifest concurrently
            from the photographer&rsquo;s workstation with automatic skip-existing resume:
          </p>
          <div className="seller-cmd-card">
            <div className="seller-cmd-header">
              <span>Batch Pack Command</span>
              <CopyButton text={BATCH_CLI_CMD} label="Copy" size="sm" variant="ghost" />
            </div>
            <code className="seller-cmd-code">{BATCH_CLI_CMD}</code>
          </div>
          <p className="text-xs text-muted">
            Supports <code className="mono">--manifest</code> (CSV/JSON),{' '}
            <code className="mono">--concurrency</code>, and{' '}
            <code className="mono">--price-ckb</code>.
          </p>
        </div>
      </details>
    </aside>
  );
}
