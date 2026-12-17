import { Monitor, Moon, Sun } from 'lucide-react';
import { type ThemeMode, useTheme } from '../lib/theme';

const OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
}> = [
  { value: 'light', label: 'Light' },
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
];

export function ThemeToggle() {
  const { mode, systemTheme, setMode } = useTheme();

  return (
    <div
      className="theme-toggle no-print"
      role="radiogroup"
      aria-label="Color theme"
    >
      {OPTIONS.map((option) => {
        const checked = mode === option.value;
        const accessibleLabel =
          option.value === 'system'
            ? `System theme (currently ${systemTheme})`
            : `${option.label} theme`;

        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={accessibleLabel}
            title={accessibleLabel}
            className="theme-toggle-btn"
            onClick={() => setMode(option.value)}
          >
            {option.value === 'light' ? (
              <Sun size={14} strokeWidth={2} aria-hidden="true" />
            ) : option.value === 'dark' ? (
              <Moon size={14} strokeWidth={2} aria-hidden="true" />
            ) : (
              <Monitor size={14} strokeWidth={2} aria-hidden="true" />
            )}
            <span className="theme-toggle-label">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
