import { AlertCircle, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { isApiClientError } from '../../api/http';
import { sellerLogin } from '../../api/seller-api';
import type { GalleryHealthResponse } from '../../api/types';
import { isGalleryOfflineError } from './gallery-errors';

export interface SellerLoginViewProps {
  health: GalleryHealthResponse;
  onAuthenticated: (expiresAtMs: number) => void;
  onServerOffline: () => void;
}

export function SellerLoginView({
  health,
  onAuthenticated,
  onServerOffline,
}: SellerLoginViewProps) {
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const headingId = useId();
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const toggleWarnId = useId();

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      setErrorMsg('Enter your SELLER_ADMIN_TOKEN from the local seller configuration.');
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await sellerLogin(trimmed);
      setToken('');
      onAuthenticated(res.expiresAtMs);
    } catch (err) {
      if (isGalleryOfflineError(err)) {
        onServerOffline();
        return;
      }
      if (isApiClientError(err)) {
        if (err.status === 429) {
          const retryNote = err.retryAfterSeconds
            ? ` Please wait ${err.retryAfterSeconds}s before trying again.`
            : ' Please wait a moment before trying again.';
          setErrorMsg(`${err.message}.${retryNote}`);
        } else if (err.status === 401) {
          setErrorMsg('Invalid operator token. Check SELLER_ADMIN_TOKEN in your seller .env file.');
        } else {
          setErrorMsg(err.message || 'Sign-in failed. Please retry.');
        }
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to complete sign-in.');
      }
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const describedBy = errorMsg ? `${hintId} ${errorId}` : hintId;

  return (
    <section className="seller-login-wrap animate-enter" aria-labelledby={headingId}>
      <div className="seller-login-card">
        <div className="seller-login-header">
          <div className="split-header">
            <div className="seller-login-icon" aria-hidden="true">
              <KeyRound size={20} />
            </div>
            <span
              className="seller-status-pill"
              data-state={health.nodeConnected ? 'online' : 'degraded'}
            >
              <span
                className={health.nodeConnected ? 'live-dot live-dot-pulse' : 'live-dot'}
                aria-hidden="true"
              />
              <span>Gallery Online</span>
              <span className="seller-status-pill-sep" aria-hidden="true">
                ·
              </span>
              <span>{health.nodeConnected ? 'Node Connected' : 'Node Disconnected'}</span>
              {health.pubkeyMasked ? (
                <>
                  <span className="seller-status-pill-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="seller-pubkey-chip">{health.pubkeyMasked}</span>
                </>
              ) : null}
            </span>
          </div>

          <div>
            <h2 id={headingId} style={{ fontSize: 'var(--text-xl)', fontWeight: 700 }}>
              Photographer Studio Sign-In
            </h2>
            <p className="text-sm text-secondary" style={{ marginTop: 6, lineHeight: 1.55 }}>
              Authenticate with your local operator token to encrypt &amp; stage photos, inspect
              live Fiber invoices, and issue ciphertext repairs.
            </p>
          </div>
        </div>

        <form
          className="seller-login-form"
          aria-labelledby={headingId}
          method="post"
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
        >
          <div className="field">
            <label htmlFor={inputId} className="field-label">
              Operator Token <span aria-hidden="true">*</span>
            </label>
            <span id={hintId} className="field-hint">
              Matches <code className="mono">SELLER_ADMIN_TOKEN</code> configured on the Seller
              Gallery service (<code className="mono">:4020</code>).
            </span>

            <div className="seller-password-group">
              <input
                ref={inputRef}
                id={inputId}
                name="sellerToken"
                type={showToken ? 'text' : 'password'}
                className="input seller-field-input mono"
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (errorMsg) {
                    setErrorMsg(null);
                  }
                }}
                autoComplete="current-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="done"
                placeholder="Paste SELLER_ADMIN_TOKEN…"
                required
                aria-invalid={errorMsg ? 'true' : 'false'}
                aria-describedby={describedBy}
              />

              <button
                type="button"
                className="btn btn-ghost seller-password-toggle"
                aria-pressed={showToken}
                aria-label={showToken ? 'Hide operator token' : 'Show operator token'}
                aria-describedby={toggleWarnId}
                onClick={() => setShowToken((prev) => !prev)}
              >
                {showToken ? (
                  <EyeOff size={16} aria-hidden="true" />
                ) : (
                  <Eye size={16} aria-hidden="true" />
                )}
              </button>
              <span id={toggleWarnId} className="sr-only">
                Warning: enabling this will display your operator token on screen.
              </span>
            </div>

            {errorMsg ? (
              <div id={errorId} className="callout callout-danger" role="alert" style={{ marginTop: 6 }}>
                <AlertCircle
                  size={16}
                  style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                  aria-hidden="true"
                />
                <span>{errorMsg}</span>
              </div>
            ) : null}
          </div>

          <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
            <Lock size={16} aria-hidden="true" />
            <span>{submitting ? 'Signing In…' : 'Sign In to Studio'}</span>
          </button>

          <div className="seller-login-note">
            <ShieldCheck
              size={15}
              style={{ color: 'var(--success)', flexShrink: 0, marginTop: 1 }}
              aria-hidden="true"
            />
            <span>
              Authenticates via an <code className="mono">HttpOnly</code>{' '}
              <code className="mono">bibdrop_seller_session</code> cookie (12h TTL). Your token is
              never saved to <code className="mono">localStorage</code> or{' '}
              <code className="mono">sessionStorage</code>.
            </span>
          </div>
        </form>
      </div>
    </section>
  );
}
