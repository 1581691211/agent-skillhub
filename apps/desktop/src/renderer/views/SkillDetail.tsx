import { useEffect, useState } from 'react';
import type { Messages } from '../i18n.js';
import { CopyValue, middleEllipsis } from '../components/CopyValue.js';
import { SafeMarkdown } from '../components/SafeMarkdown.js';
import { SkillActions } from '../components/SkillActions.js';
import { findingState, type InventoryItem, type SkillInspection, type SkillFile } from './libraryModel.js';

type FileSource = { id: string; label: string; files: string[]; location?: InventoryItem };

function sourcesFor(skill: SkillInspection, t: Messages): FileSource[] {
  const sources: FileSource[] = [];
  if (skill.cached) sources.push({ id: 'cache', label: t.cached, files: skill.cached.files });
  for (const [index, location] of skill.locations.entries()) {
    if (location.files?.length) sources.push({
      id: String(index), label: [location.agent, location.legacy ? t.legacy : t.disk, middleEllipsis(location.path, 42)].join(' · '),
      files: location.files, location,
    });
  }
  return sources;
}

type TreeNode = { label: string; path: string; children: Map<string, TreeNode>; file: boolean };

function fileTree(files: string[]) {
  const root = new Map<string, TreeNode>();
  for (const file of files) {
    let children = root;
    const parts = file.split('/');
    for (const [index, label] of parts.entries()) {
      const fullPath = parts.slice(0, index + 1).join('/');
      let node = children.get(label);
      if (!node) {
        node = { label, path: fullPath, children: new Map(), file: index === parts.length - 1 };
        children.set(label, node);
      }
      children = node.children;
    }
  }
  return root;
}

function FileTree({ nodes, selected, onSelect }: {
  nodes: Map<string, TreeNode>; selected: string | null; onSelect: (path: string) => void;
}) {
  const ordered = [...nodes.values()].sort((a, b) => Number(a.file) - Number(b.file) || a.label.localeCompare(b.label));
  return <ul className="file-tree">
    {ordered.map(node => <li key={node.path}>
      {node.file ? <button title={node.path} aria-pressed={selected === node.path} onClick={() => onSelect(node.path)}>
        <span aria-hidden="true">▤</span><span>{node.label}</span>
      </button> : <details open>
        <summary title={node.path}>{node.label}</summary>
        <FileTree nodes={node.children} selected={selected} onSelect={onSelect} />
      </details>}
    </li>)}
  </ul>;
}

function StateBadge({ state, t }: { state: 'pass' | 'fail' | 'unknown'; t: Messages }) {
  return <span className={'risk-badge risk-' + state}><span aria-hidden="true">{state === 'pass' ? '✓' : state === 'fail' ? '!' : '?'}</span> {t[state]}</span>;
}

function Findings({ skill, t }: { skill: SkillInspection; t: Messages }) {
  const states = skill.locations.map(findingState);
  const cachedFindings = skill.cached?.findings ?? [];
  const matchingScans = skill.locations.filter(location => location.digest === skill.locked?.digest && location.findings);
  const cacheScannedOnDisk = matchingScans.some(location => location.scanComplete === true);
  const findings = skill.locations.flatMap(location => location.findings ?? []);
  const cacheOnlyFindings = matchingScans.length ? [] : cachedFindings;
  const allFindings = [...findings, ...cacheOnlyFindings];
  const incomplete = !states.length || skill.locations.some(location => location.scanComplete !== true || !location.findings) ||
    Boolean(skill.cached && !cacheScannedOnDisk);
  const state = allFindings.length ? 'fail' : incomplete ? 'unknown' : 'pass';
  const severities = ['critical', 'high', 'medium', 'low', 'info'] as const;
  return <section className="inspector-section">
    <div className="section-heading"><h3>{t.findings}</h3><StateBadge state={state} t={t} /></div>
    <div className="severity-grid">{severities.map(severity => <div key={severity} className={'severity risk-' + severity}>
      <span>{t[severity]}</span><strong className="mono">{allFindings.filter(finding => finding.severity === severity).length}</strong>
    </div>)}</div>
    {skill.cached && !cacheScannedOnDisk && <p className="meta muted">{t.cached} · <span className="mono">{cachedFindings.length}</span> {t.findings}</p>}
    {incomplete && <p className="muted scan-note"><span aria-hidden="true">◩</span> {t.scanIncomplete}</p>}
    <p className="meta muted">{t.scanner} <span className="mono">{skill.scannerVersion}</span></p>
  </section>;
}

function FileBrowser({ skill, t }: { skill: SkillInspection; t: Messages }) {
  const sources = sourcesFor(skill, t);
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? '');
  const source = sources.find(item => item.id === sourceId);
  const [selected, setSelected] = useState<string | null>(() => source?.files.includes('SKILL.md') ? 'SKILL.md' : source?.files[0] ?? null);
  const [file, setFile] = useState<SkillFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [retry, setRetry] = useState(0);

  const location = source?.location;
  useEffect(() => {
    if (!selected || !sourceId) return;
    let active = true;
    setFile(null);
    setError(null);
    void window.skillhub.readSkillFile({
      name: skill.name, filePath: selected,
      ...(location && { agent: location.agent, legacy: location.legacy }),
    }).then(result => {
      if (!active) return;
      if (result.ok) setFile(result.data);
      else setError(result.error.message);
    }).catch(cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [skill.name, sourceId, selected, location, retry]);

  function selectSource(id: string) {
    const next = sources.find(item => item.id === id);
    setSourceId(id);
    setSelected(next?.files.includes('SKILL.md') ? 'SKILL.md' : next?.files[0] ?? null);
    setFile(null);
    setError(null);
    setRaw(false);
  }

  return <section className="inspector-section files-section">
    <div className="section-heading"><h3>{t.files} <span className="mono muted">{source?.files.length ?? 0}</span></h3></div>
    {sources.length ? <>
      <label className="source-select"><span>{t.fileSource}</span>
        <select value={sourceId} onChange={event => selectSource(event.target.value)}>
          {sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <div className="file-workbench">
        <div className="tree-pane"><FileTree nodes={fileTree(source?.files ?? [])} selected={selected} onSelect={path => {
          if (selected !== path) { setSelected(path); setFile(null); setError(null); setRaw(false); }
        }} /></div>
        <div className="file-viewer">
          <div className="file-toolbar">
            <span className="mono file-name" title={selected ?? undefined}>{selected ?? t.selectFile}</span>
            {file && !file.binary && /\.(?:md|markdown)$/i.test(file.path) && <button onClick={() => setRaw(value => !value)}>{raw ? t.preview : t.raw}</button>}
          </div>
          {error ? <div className="pane-message" role="alert"><strong>{t.fileError}</strong><p>{error}</p><button onClick={() => setRetry(value => value + 1)}>{t.retry}</button></div>
            : !file ? <p className="pane-message muted" role="status">{selected ? t.loading : t.selectFile}</p> : <>
              <div className="file-meta meta muted"><span className="mono">{file.size}</span> {t.bytes} · {file.source === 'cache' ? t.cached : t.disk}</div>
              {file.binary && <div className="notice" role="status">{t.binary}</div>}
              {file.truncated && <div className="notice" role="status">{t.truncated}</div>}
              {!file.binary && file.content !== null && (/\.(?:md|markdown)$/i.test(file.path) && !raw
                ? <SafeMarkdown key={sourceId + ':' + file.path} content={file.content} t={t} />
                : <pre className="raw-file">{file.content}</pre>)}
            </>}
        </div>
      </div>
    </> : <p className="muted">{t.noFiles}</p>}
  </section>;
}

export function SkillDetail({ name, revision, t, onMutated }: { name: string | null; revision: number; t: Messages; onMutated?: () => void }) {
  const [skill, setSkill] = useState<SkillInspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    setSkill(null);
    setError(null);
    if (!name) return;
    let active = true;
    void window.skillhub.inspectSkill({ name }).then(result => {
      if (!active) return;
      if (result.ok) setSkill(result.data);
      else setError(result.error.message);
    }).catch(cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [name, revision, retry]);

  const locked = skill?.locked;
  const metadata = skill?.cached?.metadata;
  const description = metadata?.description ?? locked?.description ?? skill?.locations.find(location => location.description)?.description;
  return <aside className="detail" aria-label={t.details}>
    <header className="pane-header detail-header"><div>{name && <div className="eyebrow">{t.details}</div>}<h2 title={name ?? undefined}>{name ?? t.details}</h2></div></header>
    {!name ? <div className="empty-state"><span aria-hidden="true" className="empty-icon">▤</span><p>{t.noSelection}</p></div>
      : error ? <div className="pane-message" role="alert"><strong>{t.detailError}</strong><p>{error}</p><button onClick={() => setRetry(value => value + 1)}>{t.retry}</button></div>
        : !skill ? <p className="pane-message muted" role="status">{t.loading}</p> : <div className="detail-body">
          <section className="inspector-section">
            <div className="section-heading"><h3>{t.metadata}</h3><span className="chip">{locked ? t.tracked : t.unmanaged}</span></div>
            {description && <p className="description">{description}</p>}
            <dl className="metadata-grid">
              <dt>{t.source}</dt><dd>{locked ? locked.source.kind === 'github'
                ? <><span className="chip">{t.github}</span> <CopyValue value={locked.source.repo} t={t} /></>
                : <><span className="chip">{t.local}</span> <CopyValue value={locked.source.path} t={t} /></> : t.unknown}</dd>
              {locked?.source.kind === 'github' && locked.source.ref && <><dt>{t.ref}</dt><dd><CopyValue value={locked.source.ref} t={t} /></dd></>}
              {locked?.commit && <><dt>{t.commit}</dt><dd><CopyValue value={locked.commit} display={locked.commit.slice(0, 12)} t={t} /></dd></>}
              {locked?.digest && <><dt>{t.digest}</dt><dd><CopyValue value={locked.digest} display={locked.digest.slice(0, 19)} t={t} /></dd></>}
              {metadata?.license && <><dt>{t.license}</dt><dd>{metadata.license}</dd></>}
              {metadata?.compatibility && <><dt>{t.compatibility}</dt><dd>{metadata.compatibility}</dd></>}
            </dl>
          </section>
          <SkillActions key={skill.name + ':' + revision + ':' + retry} skill={skill} t={t} onMutated={() => { setRetry(value => value + 1); onMutated?.(); }} />
          <section className="inspector-section">
            <div className="section-heading"><h3>{t.locations}</h3><span className="mono muted">{skill.locations.length}</span></div>
            <div className="location-list">{skill.locations.map(location => <div className="location" key={location.path}>
              <div className="location-heading"><strong>{location.agent}</strong><span className="chip">{t[location.status]}</span>
                {location.legacy && <span className="chip">{t.legacy}</span>}{location.sameNameConflict && <span className="chip conflict">{t.conflict}</span>}
                <StateBadge state={findingState(location)} t={t} />
              </div>
              <CopyValue value={location.path} t={t} />
              {location.digest && <div className="meta muted">{t.digest} <CopyValue value={location.digest} display={location.digest.slice(0, 19)} t={t} /></div>}
              <div className="meta muted">{t.visibleTo} · {location.visibleTo.join(', ')}</div>
              {location.issue && <div className="meta notice">{location.issue}</div>}
            </div>)}</div>
          </section>
          <Findings skill={skill} t={t} />
          <FileBrowser key={skill.name + ':' + revision + ':' + retry} skill={skill} t={t} />
        </div>}
  </aside>;
}
