import { useMemo } from 'react';
import type { Messages } from '../i18n.js';
import { boundedDiff, type ReviewFile } from '../views/reviewModel.js';

export function BoundedDiff({ file, t }: { file: ReviewFile; t: Messages }) {
  const { lines, truncated } = useMemo(() => boundedDiff(file.patch ?? ''), [file.patch]);
  if (file.patchOmitted) return <p className="notice" role="status">{t.patchOmitted} · {t[file.patchOmitted === 'binary' ? 'patchBinary' : file.patchOmitted]}</p>;
  if (file.patch === undefined) return <p className="pane-message muted">{t.noPatch}</p>;
  let inHunk = false;
  return <div className="bounded-diff">
    {truncated && <p className="notice" role="status">{t.truncatedAtLine.replace('{line}', String(lines.length))}</p>}
    <div className="diff-scroll" tabIndex={0} aria-label={t.unifiedPatch}>
      <pre className="diff-lines mono">{lines.map((line, index) => {
        if (line.startsWith('@@')) inHunk = true;
        const style = inHunk && line.startsWith('+') ? 'diff-added' : inHunk && line.startsWith('-') ? 'diff-removed'
          : line.startsWith('@@') ? 'diff-hunk' : '';
        return <span className={'diff-line ' + style} key={index}><span className="diff-line-number" aria-hidden="true">{index + 1}</span><span>{line || ' '}</span></span>;
      })}</pre>
    </div>
  </div>;
}
