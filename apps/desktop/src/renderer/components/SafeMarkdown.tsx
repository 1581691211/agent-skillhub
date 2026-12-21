import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Messages } from '../i18n.js';

export function safeExternalUrl(value: string): string | null {
  if (!/^https?:\/\//i.test(value) || /[\s\u0000-\u001f\u007f\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname && !url.username && !url.password
      ? url.href : null;
  } catch {
    return null;
  }
}

// All untrusted content becomes React text nodes or fixed, allowlisted elements.
// A link never receives an href, and images never receive a src.
export function renderInline(text: string, t: Messages, requestLink: (url: string) => void): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokens = /(!?\[([^\[\]\n]{0,512})\]\(([^()\n]{1,4096})\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|<(https?:\/\/[^<>\s]+)>)/gi;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    const index = match.index;
    if (index > offset) nodes.push(text.slice(offset, index));
    const [token, , label, destination, code, bold, italic, autolink] = match;
    if (token.startsWith('![')) {
      nodes.push(<span key={index} className="markdown-blocked">[{t.blockedImage}{label ? ' · ' + label : ''}]</span>);
    } else if (destination !== undefined || autolink !== undefined) {
      const url = safeExternalUrl(destination ?? autolink ?? '');
      nodes.push(url
        ? <button key={index} type="button" className="markdown-link" onClick={() => requestLink(url)}>{label || autolink || url} ↗</button>
        : <span key={index} className="markdown-blocked">{label || destination} [{t.blockedLink}]</span>);
    } else if (code !== undefined) nodes.push(<code key={index}>{code}</code>);
    else if (bold !== undefined) nodes.push(<strong key={index}>{bold}</strong>);
    else if (italic !== undefined) nodes.push(<em key={index}>{italic}</em>);
    offset = index + token.length;
  }
  if (offset < text.length) nodes.push(text.slice(offset));
  return nodes;
}

function renderBlocks(content: string, t: Messages, requestLink: (url: string) => void): ReactNode[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  const inline = (text: string) => renderInline(text, t, requestLink);
  const list = /^\s*(?:([-+*])|\d+\.)\s+(.+)$/;
  const blockStart = /^(?:\s*```|\s*~~~|#{1,6}\s|\s*>|\s*(?:[-+*]|\d+\.)\s+|\s*(?:---+|\*\*\*+)\s*$)/;
  for (let i = 0; i < lines.length;) {
    const key = i;
    const line = lines[i++]!;
    if (!line.trim()) continue;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const code: string[] = [];
      const marker = fence[1]!;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) code.push(lines[i++]!);
      if (i < lines.length) i++;
      blocks.push(<pre key={key}><code>{code.join('\n')}</code></pre>);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const Tag = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[heading[1]!.length - 1]!;
      blocks.push(<Tag key={key}>{inline(heading[2]!)}</Tag>);
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push(<hr key={key} />);
      continue;
    }
    const first = list.exec(line);
    if (first) {
      const ordered = !first[1];
      const entries = [first[2]!];
      while (i < lines.length) {
        const next = list.exec(lines[i]!);
        if (!next || !next[1] !== ordered) break;
        entries.push(next[2]!);
        i++;
      }
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(<Tag key={key}>{entries.map((entry, n) => <li key={n}>{inline(entry)}</li>)}</Tag>);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote = [line.replace(/^\s*>\s?/, '')];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={key}>{inline(quote.join('\n'))}</blockquote>);
      continue;
    }
    const paragraph = [line];
    while (i < lines.length && lines[i]!.trim() && !blockStart.test(lines[i]!)) paragraph.push(lines[i++]!);
    blocks.push(<p key={key}>{inline(paragraph.join('\n'))}</p>);
  }
  return blocks;
}

export function SafeMarkdown({ content, t }: { content: string; t: Messages }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pending && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [pending]);

  function dismiss() {
    dialog.current?.close();
    setPending(null);
    setError(null);
  }

  async function confirm() {
    if (!pending || opening) return;
    const url = safeExternalUrl(pending);
    if (!url) return;
    setOpening(true);
    setError(null);
    try {
      const result = await window.skillhub.openExternalUrl({ url });
      if (result.ok) dismiss();
      else setError(result.error.message);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setOpening(false);
    }
  }

  return <div className="markdown">
    {renderBlocks(content, t, setPending)}
    <dialog ref={dialog} className="link-dialog" aria-labelledby="external-link-title"
      onCancel={event => { event.preventDefault(); if (!opening) dismiss(); }}>
      <h2 id="external-link-title">{t.externalTitle}</h2>
      <p>{t.externalDescription}</p>
      <p className="mono external-url">{pending}</p>
      {error && <p role="alert">{t.externalError} · {error}</p>}
      <div className="dialog-actions">
        <button autoFocus disabled={opening} onClick={dismiss}>{t.cancel}</button>
        <button className="primary" disabled={opening || !pending} onClick={() => void confirm()}>{t.openLink}</button>
      </div>
    </dialog>
  </div>;
}
