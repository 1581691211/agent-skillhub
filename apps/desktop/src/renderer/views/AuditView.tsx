import { useEffect, useMemo, useState } from 'react';
import type { Preferences } from '../../backend/preferences.js';
import type { Messages } from '../i18n.js';
import { CopyValue, middleEllipsis } from '../components/CopyValue.js';
import { statuses } from './libraryModel.js';
import { engines, thresholds } from './projectsModel.js';
import {
  auditEngines, auditFindings, auditSeverities, auditState, filterFindings, findingsPageSize,
  severityCounts, subjectIntegrityFailed, type AuditFilters, type AuditReport,
} from './auditModel.js';

const severityIcons = { critical: '◆', high: '▲', medium: '⚠', low: '▽', info: 'ⓘ' };
const stateIcons = { pass: '✓', fail: '!', unknown: '?' };
const initialFilters: AuditFilters = { severity: '', engine: '', query: '' };

function ReportBanner({ report, t }: { report: AuditReport; t: Messages }) {
  const state = auditState(report);
  return <div className={'coverage-banner audit-banner risk-' + state} role={state === 'pass' ? 'status' : 'alert'}>
    <strong><span aria-hidden="true">{stateIcons[state]} </span>{t[state]} · {t[report.complete ? 'coverageComplete' : 'scanIncomplete']}</strong>
    {report.policyFailed && <p>{t.policyBlocked}</p>}
    {report.integrityFailed && <p>{t.integrityFailed}</p>}
    {!report.complete && <ul>
      {report.issues.map((issue, index) => <li key={'report-' + index}>{issue}</li>)}
      {report.subjects.flatMap((subject, index) => {
        const issues = [
          ...(subject.issue ? [subject.issue] : []),
          ...(subject.audit ? subject.audit.engines.flatMap(engine =>
            engine.issues.length ? engine.issues.map(issue => t[engine.engine] + ' · ' + issue)
              : engine.complete ? [] : [t[engine.engine] + ' · ' + t.scanIncomplete]) : [t.noEngineReport]),
        ];
        if (subject.audit && !subject.audit.complete && !issues.length) issues.push(t.scanIncomplete);
        return issues.map((issue, issueIndex) => <li key={index + ':' + issueIndex}>
          <strong>{subject.name} · {subject.agent}</strong> · {issue}
        </li>);
      })}
    </ul>}
  </div>;
}

function SubjectTable({ report, t }: { report: AuditReport; t: Messages }) {
  return <section className="audit-card">
    <div className="section-heading"><h2>{t.subjectCoverage}</h2><span className="mono muted">{report.subjects.length}</span></div>
    {!report.subjects.length ? <p className="muted">{t.noSkills}</p> : <div className="audit-table-scroll">
      <table className="audit-table">
        <thead><tr><th>{t.skillGroups}</th><th>{t.scannerEngine}</th><th>{t.integrity}</th><th>{t.digest}</th><th>{t.findings}</th></tr></thead>
        <tbody>{report.subjects.map(subject => {
          const status = statuses.find(value => value === subject.status);
          const failed = subjectIntegrityFailed(subject);
          return <tr key={subject.path}>
            <td><strong>{subject.name}</strong><div className="meta muted">{subject.agent}</div>
              <CopyValue value={subject.path} t={t} /></td>
            <td>{subject.audit?.engines.map(engine => <div className="audit-engine" key={engine.engine}>
              <span className={'risk-badge risk-' + (engine.complete ? 'info' : 'unknown')}>
                <span aria-hidden="true">{engine.complete ? '✓' : '?'}</span>{t[engine.engine]} · {engine.version}
              </span>
              <span className="meta muted">{t[engine.complete ? 'coverageComplete' : 'scanIncomplete']}</span>
              {engine.issues.map((issue, index) => <div className="meta" key={index}>{issue}</div>)}
            </div>) ?? <span className="risk-badge risk-unknown">? {t.unknown}</span>}
              {subject.issue && <div className="meta">{subject.issue}</div>}</td>
            <td><span className={'risk-badge risk-' + (failed ? 'fail' : 'info')}>{failed && (t.fail + ' · ')}{status ? t[status] : subject.status}</span></td>
            <td>{subject.digest ? <CopyValue value={subject.digest} display={middleEllipsis(subject.digest, 21)} t={t} /> : <span className="muted">—</span>}
              {subject.expectedDigest && subject.expectedDigest !== subject.digest && <div className="meta muted">{t.expectedDigest}
                <CopyValue value={subject.expectedDigest} display={middleEllipsis(subject.expectedDigest, 21)} t={t} /></div>}</td>
            <td className="mono">{subject.audit ? subject.audit.findings.length : '—'}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
  </section>;
}

function Findings({ report, t }: { report: AuditReport; t: Messages }) {
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(0);
  const findings = useMemo(() => auditFindings(report), [report]);
  const counts = useMemo(() => severityCounts(findings), [findings]);
  const filtered = useMemo(() => filterFindings(findings, filters), [findings, filters]);
  const pages = Math.max(1, Math.ceil(filtered.length / findingsPageSize));
  const currentPage = Math.min(page, pages - 1);
  const offset = currentPage * findingsPageSize;

  function edit(patch: Partial<AuditFilters>) {
    setFilters(current => ({ ...current, ...patch }));
    setPage(0);
  }

  return <section className="audit-card">
    <div className="section-heading"><h2>{t.findings}</h2><span className="mono muted">{report.findingsCount}</span></div>
    <div className="severity-grid">{auditSeverities.map(severity => <button key={severity}
      className={'severity risk-' + severity} aria-pressed={filters.severity === severity}
      onClick={() => edit({ severity: filters.severity === severity ? '' : severity })}>
      <span><span aria-hidden="true">{severityIcons[severity]} </span>{t[severity]}</span><strong className="mono">{counts[severity]}</strong>
    </button>)}</div>
    <div className="audit-filters project-fields">
      <label>{t.severity}<select value={filters.severity} onChange={event => edit({ severity: event.target.value as AuditFilters['severity'] })}>
        <option value="">{t.allSeverities}</option>{auditSeverities.map(severity => <option key={severity} value={severity}>{t[severity]}</option>)}
      </select></label>
      <label>{t.scannerEngine}<select value={filters.engine} onChange={event => edit({ engine: event.target.value as AuditFilters['engine'] })}>
        <option value="">{t.allEngines}</option>{auditEngines.map(engine => <option key={engine} value={engine}>{t[engine]}</option>)}
      </select></label>
      <label>{t.findingSearch}<input type="search" value={filters.query} onChange={event => edit({ query: event.target.value })} /></label>
    </div>
    {!filtered.length ? <p className="muted">{findings.length ? t.noMatchingFindings : t.noFindings}</p> :
      <div className="location-list">{filtered.slice(offset, offset + findingsPageSize).map(({ subject, finding }, index) =>
        <article className="location audit-finding" key={offset + index}>
          <div className="location-heading"><strong>{finding.rule}</strong><span className="chip">{t[finding.engine]}</span>
            <span className={'risk-badge risk-' + finding.severity}><span aria-hidden="true">{severityIcons[finding.severity]}</span>{t[finding.severity]}</span></div>
          <div className="mono meta muted">{subject.name} · {subject.agent}{finding.file && (' · ' + finding.file + (finding.line !== null ? ':' + finding.line : ''))}</div>
          <p>{finding.message}</p>
        </article>)}</div>}
    <div className="pagination">
      <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t.previous}</button>
      <span className="mono">{filtered.length ? offset + 1 : 0}–{Math.min(offset + findingsPageSize, filtered.length)} / {filtered.length}</span>
      <button disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>{t.next}</button>
    </div>
  </section>;
}

export function AuditView({ preferences, t, busy, setBusy }: {
  preferences: Preferences; t: Messages; busy: boolean; setBusy: (value: boolean) => void;
}) {
  const [skills, setSkills] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [engine, setEngine] = useState(preferences.scannerEngine);
  const [failOn, setFailOn] = useState(preferences.defaultFailOn);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshId, setRefreshId] = useState(0);
  const available = preferences.scope === 'user' || Boolean(preferences.activeProjectPath);

  useEffect(() => {
    if (!available) return;
    let active = true;
    setLoading(true);
    setInventoryError(null);
    void window.skillhub.listSkills().then(result => {
      if (!active) return;
      if (!result.ok) { setInventoryError(result.error.message); return; }
      const names = [...new Set(result.data.items.map(item => item.name))].sort();
      setSkills(names);
      setTarget(current => names.includes(current) ? current : '');
    }).catch(cause => { if (active) setInventoryError(String(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [available, refreshId]);

  const disabled = busy || !available || loading || !!inventoryError;

  function clearReport() {
    setReport(null);
    setSavedPath(null);
    setCancelled(false);
    setError(null);
  }

  async function run(format?: 'json' | 'sarif') {
    if (disabled) return;
    setBusy(true);
    setError(null);
    setSavedPath(null);
    setCancelled(false);
    const input = { name: target || undefined, engine, failOn };
    try {
      if (format) {
        const result = await window.skillhub.exportAuditReport({ ...input, format });
        if (result.ok) {
          setReport(result.data.report);
          setSavedPath(result.data.path);
        } else if (result.error.code === 'CANCELLED') setCancelled(true);
        else { setReport(null); setError(result.error.message); }
      } else {
        setReport(null);
        const result = await window.skillhub.audit(input);
        if (result.ok) setReport(result.data);
        else setError(result.error.message);
      }
    } catch (cause) { setReport(null); setError(String(cause)); }
    finally { setBusy(false); }
  }

  return <main className="detail audit-view">
    <header className="pane-header section-heading"><div><h1>{t.audit}</h1><p className="muted">{t.auditDescription}</p></div>
      <button disabled={busy || loading || !available} onClick={() => { clearReport(); setRefreshId(value => value + 1); }}>{t.refresh}</button>
    </header>
    <div className="detail-body audit-body">
      {!available ? <div className="pane-message muted">{t.noProject}</div> : <>
        <section className="audit-card">
          <div className="audit-filters project-fields">
            <label>{t.auditTarget}<select value={target} disabled={disabled} onChange={event => { setTarget(event.target.value); clearReport(); }}>
              <option value="">{t.allSkills} ({skills.length})</option>
              {skills.map(name => <option key={name} value={name}>{name}</option>)}
            </select></label>
            <label>{t.scannerEngine}<select value={engine} disabled={disabled} onChange={event => { setEngine(event.target.value as Preferences['scannerEngine']); clearReport(); }}>
              {engines.map(value => <option key={value} value={value}>{t[value]}</option>)}
            </select></label>
            <label>{t.failOn}<select value={failOn} disabled={disabled} onChange={event => { setFailOn(event.target.value as Preferences['defaultFailOn']); clearReport(); }}>
              {thresholds.map(value => <option key={value} value={value}>{t[value]}</option>)}
            </select></label>
          </div>
          <div className="project-actions">
            <button className="primary" disabled={disabled} onClick={() => void run()}>{t.runAudit}</button>
            <button disabled={disabled} onClick={() => void run('json')}>{t.exportJson}</button>
            <button disabled={disabled} onClick={() => void run('sarif')}>{t.exportSarif}</button>
          </div>
          {inventoryError && <div className="workspace-banner" role="alert"><strong>{t.loadError}</strong>{inventoryError}</div>}
          {error && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong>{error}</div>}
          {savedPath && <div className="audit-saved" role="status">{t.reportSaved} <CopyValue key={savedPath} value={savedPath} t={t} /></div>}
          {cancelled && <p className="muted" role="status">{t.exportCancelled}</p>}
        </section>
        {(busy || loading) && <div className="pane-message muted" role="status">{busy ? t.working : t.loading}</div>}
        {report ? <>
          <ReportBanner report={report} t={t} />
          <div className="audit-report-meta">
            <span>{t.scannedContents} <strong className="mono">{report.scanned}</strong></span>
            <span>{t.failOn} <strong>{t[report.threshold]}</strong></span>
            <CopyValue value={report.root} t={t} />
          </div>
          <SubjectTable report={report} t={t} />
          <Findings key={JSON.stringify([target, engine, failOn])} report={report} t={t} />
        </> : !busy && !loading && <div className="empty-state"><span className="empty-icon" aria-hidden="true">◈</span><p>{t.auditPrompt}</p></div>}
      </>}
    </div>
  </main>;
}
