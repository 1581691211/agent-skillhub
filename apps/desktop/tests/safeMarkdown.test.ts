import { createElement, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SafeMarkdown, renderInline, safeExternalUrl } from '../src/renderer/components/SafeMarkdown.js';
import { messages } from '../src/renderer/i18n.js';

const t = messages.en;
const render = (content: string) => renderToStaticMarkup(createElement(SafeMarkdown, { content, t }));

describe('SafeMarkdown', () => {
  it('renders basic Markdown using React elements', () => {
    const markup = render('# Title\n\n**Bold** and *emphasis* and `code`\n\n- item\n\n```js\nconsole.log(1)\n```');
    expect(markup).toContain('<h1>Title</h1>');
    expect(markup).toContain('<strong>Bold</strong>');
    expect(markup).toContain('<em>emphasis</em>');
    expect(markup).toContain('<ul><li>item</li></ul>');
    expect(markup).toContain('<pre><code>console.log(1)</code></pre>');
  });

  it('escapes raw HTML, script, SVG and event handlers', () => {
    const markup = render('<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n<svg onload=alert(1)>\n<iframe src="https://example.org">\n<a href="javascript:alert(1)">bad</a>');
    expect(markup).toContain('&lt;script&gt;');
    expect(markup).toContain('&lt;img');
    expect(markup).not.toMatch(/<(?:script|img|svg|iframe|a)\b/i);
    expect(markup).not.toMatch(/<[^>]+\s(?:onerror|onload|href|src)=/i);
  });

  it('blocks Markdown images without creating resource-bearing elements', () => {
    const markup = render('![remote](https://example.org/tracker.png)\n![local](./image.png)\n![data](data:image/svg+xml;base64,abc)\n![protocol](//example.org/a)');
    expect(markup.match(/Image blocked/g)).toHaveLength(4);
    expect(markup).not.toMatch(/<img\b|\ssrc=|\ssrcset=/i);
    expect(markup).not.toContain('tracker.png');
  });

  it('allows only explicit HTTP(S) URLs and rejects obfuscated or local schemes', () => {
    for (const value of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', 'data:text/html,foo',
      'file:///C:/secret', '//example.org', 'mailto:a@b.com', 'https:\\example.org', 'https://user:pass@example.org',
      'https://exa mple.org', 'https://', 'https://example.org/\nfoo', 'https://example.org\\@evil.org',
      'jav&#x61;script:alert(1)', ' https://example.org']) {
      expect(safeExternalUrl(value), value).toBeNull();
    }
    expect(safeExternalUrl('HTTPS://example.org/a')).toBe('https://example.org/a');
    expect(safeExternalUrl('http://example.org')).toBe('http://example.org/');
    const markup = render('[blocked](javascript:alert) [file](file:///secret) [relative](./README.md) [valid](https://example.org)');
    expect(markup.match(/Link blocked/g)).toHaveLength(3);
    expect(markup).not.toMatch(/<a\b|\shref=/);
    expect(markup).toContain('Open external link?');
    expect(markup).toContain('disabled=""');
  });

  it('only queues a validated destination when a link control is activated', () => {
    const request = vi.fn();
    const nodes = renderInline('[good](https://example.org) [bad](javascript:alert) ![remote](https://example.org/pixel)', t, request);
    expect(request).not.toHaveBeenCalled();
    const buttons = nodes.filter((node): node is ReactElement<{ onClick: () => void }> => isValidElement(node) && node.type === 'button');
    expect(buttons).toHaveLength(1);
    buttons[0]!.props.onClick();
    expect(request).toHaveBeenCalledExactlyOnceWith('https://example.org/');
    expect(buttons[0]!.props).not.toHaveProperty('href');
  });
});
