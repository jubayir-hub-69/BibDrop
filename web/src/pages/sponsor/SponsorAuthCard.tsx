import { AlertCircle, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { adminLogin } from '../../api/admin-api';
import { isApiClientError } from '../../api/http';
import type { AdminAuthSessionDto } from '../../api/types';

export interface SponsorAuthCardProps {
  notice?: string | null;
  onAuthenticated: (session: AdminAuthSessionDto) => void;
}

export function SponsorAuthCard({ notice, onAuthenticated }: SponsorAuthCardProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const passwordId = useId();
  const hintId = useId();
  const errorId = useId();

  const fieldInvalid = touched && password.trim().length === 0;
  const describedBy = fieldInvalid ? `${hintId} ${errorId}` : hintId;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    setErrorMsg(null);

    if (password.length === 0) {
      return;
    }

    setSubmitting(true);
    try {
      const session = await adminLogin(password);
      // Clear password from React state immediately; auth persists only in HttpOnly cookie.
      setPassword('');
      setTouched(false);
      onAuthenticated(session);
    } catch (err) {
      if (isApiClientError(err)) {
        if (err.status === 401) {
          setErrorMsg(
            'Invalid sponsor admin password. Check SPONSOR_ADMIN_PASSWORD in your API environment and try again.',
          );
        } else if (err.status === 429) {
          const wait = err.retryAfterSeconds ?? 60;
          setErrorMsg(`Too many sign-in attempts. Please wait ${wait} seconds before trying again.`);
        } else if (err.networkError || err.status === 404) {
          setErrorMsg(
            'Sponsor API is not connected to this deployment. Verify that the backend server is running and try again.',
          );
        } else {
          setErrorMsg(err.message || 'Sign-in failed.');
        }
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container animate-enter">
      <div className="sponsor-auth-wrap">
        <div className="card-elevated sponsor-auth-card">
          <div className="card-body stack">
            <div className="cluster">
              <div className="sponsor-auth-icon" aria-hidden="true">
                <ShieldCheck size={22} />
              </div>
              <div className="stack-sm" style={{ gap: 2 }}>
                <span className="page-eyebrow" style={{ marginBottom: 0 }}>
                  Sponsor Console
                </span>
                <h1 style={{ fontSize: 'var(--text-xl)', fontWeight: 700 }}>
                  Operator Sign-In
                </h1>
              </div>
            </div>

            <p className="text-sm text-secondary" style={{ lineHeight: 1.6 }}>
              Authenticate with your sponsor operator password to manage race events, tCKB budget
              caps, photographer onboarding, printable QR pass sheets, and the double-entry ledger.
            </p>

            {notice ? (
              <div className="callout callout-warning" role="status">
                <AlertCircle
                  size={17}
                  style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }}
                  aria-hidden="true"
                />
                <span>{notice}</span>
              </div>
            ) : null}

            {errorMsg ? (
              <div className="callout callout-danger" role="alert">
                <AlertCircle
                  size={17}
                  style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }}
                  aria-hidden="true"
                />
                <span>{errorMsg}</span>
              </div>
            ) : null}

            <form
              className="sponsor-form stack"
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
            >
              <div className="field">
                <label htmlFor={passwordId} className="field-label">
                  Admin Password
                </label>
                <span id={hintId} className="field-hint">
                  Session is stored in an HttpOnly cookie — never in browser storage.
                </span>
                <div className="sponsor-password-wrap">
                  <input
                    id={passwordId}
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    className="input"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (errorMsg) {
                        setErrorMsg(null);
                      }
                    }}
                    onBlur={() => setTouched(true)}
                    autoComplete="current-password"
                    autoFocus
                    required
                    disabled={submitting}
                    aria-invalid={fieldInvalid ? 'true' : 'false'}
                    aria-describedby={describedBy}
                    placeholder="Enter SPONSOR_ADMIN_PASSWORD"
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon sponsor-password-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    disabled={submitting}
                  >
                    {showPassword ? (
                      <EyeOff size={16} aria-hidden="true" />
                    ) : (
                      <Eye size={16} aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldInvalid ? (
                  <div id={errorId} className="sponsor-field-error">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>Enter your sponsor admin password to continue.</span>
                  </div>
                ) : null}
              </div>

              <button
                type="submit"
                className="btn btn-primary btn-lg"
                disabled={submitting}
                style={{ width: '100%' }}
              >
                <Lock size={16} aria-hidden="true" />
                <span>{submitting ? 'Signing in…' : 'Sign In to Sponsor Console'}</span>
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
