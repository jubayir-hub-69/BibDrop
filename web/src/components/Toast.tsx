import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastInput {
  title: string;
  message?: string;
  tone?: ToastTone;
  durationMs?: number;
}

interface ToastItem extends Required<Pick<ToastInput, 'title' | 'tone'>> {
  id: string;
  message?: string;
}

export interface ToastContextValue {
  toast: (input: ToastInput) => string;
  success: (title: string, message?: string) => string;
  error: (title: string, message?: string) => string;
  warning: (title: string, message?: string) => string;
  info: (title: string, message?: string) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const DEFAULT_DURATION_MS = 4500;
const MAX_VISIBLE_TOASTS = 5;

function ToastIcon({ tone }: { tone: ToastTone }) {
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={17} style={{ color: 'var(--success)', flexShrink: 0, marginTop: 2 }} aria-hidden="true" />;
    case 'warning':
      return <AlertTriangle size={17} style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }} aria-hidden="true" />;
    case 'danger':
      return <AlertCircle size={17} style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }} aria-hidden="true" />;
    case 'info':
    default:
      return <Info size={17} style={{ color: 'var(--info)', flexShrink: 0, marginTop: 2 }} aria-hidden="true" />;
  }
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());
  const counterRef = useRef(0);

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (input: ToastInput): string => {
      counterRef.current += 1;
      const id = `toast-${Date.now()}-${counterRef.current}`;
      const tone: ToastTone = input.tone ?? 'info';
      const durationMs = input.durationMs ?? (tone === 'danger' ? 6500 : DEFAULT_DURATION_MS);

      setToasts((prev) => {
        const next = [...prev, { id, title: input.title, message: input.message, tone }];
        if (next.length > MAX_VISIBLE_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_VISIBLE_TOASTS);
          for (const item of evicted) {
            const oldTimer = timersRef.current.get(item.id);
            if (oldTimer !== undefined) {
              window.clearTimeout(oldTimer);
              timersRef.current.delete(item.id);
            }
          }
          return next.slice(-MAX_VISIBLE_TOASTS);
        }
        return next;
      });

      if (durationMs > 0 && typeof window !== 'undefined') {
        const timerId = window.setTimeout(() => {
          timersRef.current.delete(id);
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, durationMs);
        timersRef.current.set(id, timerId);
      }

      return id;
    },
    [],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      toast,
      success: (title, message) => toast({ title, message, tone: 'success' }),
      error: (title, message) => toast({ title, message, tone: 'danger' }),
      warning: (title, message) => toast({ title, message, tone: 'warning' }),
      info: (title, message) => toast({ title, message, tone: 'info' }),
      dismiss,
    }),
    [toast, dismiss],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-viewport no-print" aria-live="polite" aria-atomic="false">
        {toasts.map((item) => (
          <div
            key={item.id}
            className="toast"
            data-tone={item.tone}
            role={item.tone === 'danger' ? 'alert' : 'status'}
          >
            <ToastIcon tone={item.tone} />
            <div className="toast-content">
              <div className="toast-title">{item.title}</div>
              {item.message ? <div className="toast-message">{item.message}</div> : null}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              style={{ minWidth: 28, minHeight: 28 }}
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (ctx === null) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
}
