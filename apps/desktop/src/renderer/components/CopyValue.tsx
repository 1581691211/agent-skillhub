import { useState } from 'react';
import type { Messages } from '../i18n.js';

export function middleEllipsis(value: string, max = 44): string {
  if (value.length <= max) return value;
  const start = Math.ceil((max - 1) / 2);
  return value.slice(0, start) + '…' + value.slice(-(max - 1 - start));
}

export function CopyValue({ value, display, t }: { value: string; display?: string; t: Messages }) {
  const [feedback, setFeedback] = useState<'copied' | 'copyFailed' | null>(null);
  async function copy() {
    try {
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        const field = document.createElement('textarea');
        field.value = value;
        field.className = 'clipboard-fallback';
        field.readOnly = true;
        document.body.append(field);
        const focused = document.activeElement;
        try {
          field.select();
          if (!document.execCommand('copy')) throw new Error(t.copyFailed);
        } finally {
          field.remove();
          if (focused instanceof HTMLElement) focused.focus();
        }
      }
      setFeedback('copied');
    } catch {
      setFeedback('copyFailed');
    }
  }
  return <span className="copy-value">
    <span className="mono copy-text" title={value}>{display ?? middleEllipsis(value)}</span>
    <button type="button" className="copy-button" title={feedback ? t[feedback] : t.copy}
      aria-label={t.copy + ' ' + value} onClick={() => void copy()}>{feedback ? t[feedback] : '⧉'}</button>
  </span>;
}
