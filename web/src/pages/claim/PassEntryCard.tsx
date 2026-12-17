import { AlertCircle, ArrowRight, Loader2, Lock, QrCode, ShieldCheck, Ticket } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { QrScannerDialog, isQrScannerSupported } from './QrScannerDialog';
import { extractPassToken, looksLikeClaimLink } from './pass-token';

export interface PassEntryCardProps {
  busy: boolean;
  errorMessage: string | null;
  onRedeemToken: (token: string) => void;
  onClearError?: () => void;
}

export function PassEntryCard({
  busy,
  errorMessage,
  onRedeemToken,
  onClearError,
}: PassEntryCardProps) {
  const inputId = useId();
  const hintId = useId();
  const [rawInput, setRawInput] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  const qrSupported = isQrScannerSupported();
  const inputLooksLikeLink = looksLikeClaimLink(rawInput);
  const activeError = validationError ?? errorMessage;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) {
      return;
    }

    const token = extractPassToken(rawInput);
    if (token === null) {
      setValidationError(
        'Enter your private pass code or paste the full /claim#… link from your race card.',
      );
      return;
    }

    // Immediately clear raw secret from input state before handing off to session exchange.
    setValidationError(null);
    setRawInput('');
    onRedeemToken(token);
  };

  const handleQrToken = (token: string) => {
    setValidationError(null);
    setRawInput('');
    onRedeemToken(token);
  };

  return (
    <div className="claim-entry-wrap animate-enter">
      <section className="card-elevated claim-entry-card" aria-labelledby="claim-entry-heading">
        <div className="claim-entry-hero">
          <div className="claim-entry-icon" aria-hidden="true">
            <Ticket size={22} />
          </div>
          <div className="page-eyebrow" style={{ marginBottom: 0 }}>
            Wallet-Free Runner Access
          </div>
          <h1 id="claim-entry-heading" className="claim-entry-title">
            Claim your finish-line photo
          </h1>
          <p className="claim-entry-lead">
            Paste your private race pass link or code below to preview your photos and download your
            sponsor-covered finish-line shot in seconds — no wallet or sign-up needed.
          </p>
        </div>

        <form className="claim-entry-form" onSubmit={handleSubmit} noValidate>
          {activeError ? (
            <div className="claim-banner claim-banner--danger" role="alert">
              <AlertCircle size={18} className="claim-banner-icon" aria-hidden="true" />
              <div className="claim-banner-body">
                <div className="claim-banner-title">Could not open pass</div>
                <p className="claim-banner-text">{activeError}</p>
              </div>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={inputId} className="field-label">
              Private pass code or link
            </label>
            <input
              id={inputId}
              type="text"
              className="input mono"
              value={rawInput}
              onChange={(event) => {
                setRawInput(event.target.value);
                if (validationError !== null) {
                  setValidationError(null);
                }
                if (errorMessage !== null) {
                  onClearError?.();
                }
              }}
              placeholder="Paste /claim#… link or private pass code"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
              aria-describedby={hintId}
              aria-invalid={activeError ? 'true' : undefined}
            />
            <span id={hintId} className="field-hint">
              {inputLooksLikeLink
                ? 'Pass link detected — your code will be extracted securely and kept out of the address bar.'
                : 'Works with either your private pass code or a full BibDrop claim link.'}
            </span>
          </div>

          <div className="claim-entry-actions">
            <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
              {busy ? (
                <>
                  <span className="spin-icon" aria-hidden="true">
                    <Loader2 size={18} />
                  </span>
                  <span>Opening your photos…</span>
                </>
              ) : (
                <>
                  <Lock size={17} aria-hidden="true" />
                  <span>Open My Photos</span>
                  <ArrowRight size={17} aria-hidden="true" />
                </>
              )}
            </button>

            {qrSupported ? (
              <button
                type="button"
                className="btn btn-secondary btn-lg"
                onClick={() => setScannerOpen(true)}
                disabled={busy}
              >
                <QrCode size={18} aria-hidden="true" />
                <span>Scan Pass QR</span>
              </button>
            ) : null}
          </div>
        </form>

        <div className="claim-entry-privacy">
          <ShieldCheck size={15} aria-hidden="true" />
          <span>
            Private by design: your pass is exchanged for a secure session cookie and never saved in
            browser storage or visible URLs.
          </span>
        </div>
      </section>

      {qrSupported ? (
        <QrScannerDialog
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onTokenDetected={handleQrToken}
        />
      ) : null}
    </div>
  );
}
