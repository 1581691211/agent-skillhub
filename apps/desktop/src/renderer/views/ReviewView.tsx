import { useEffect, useId, useRef, useState } from 'react';
import type { UpdateCheckEntry } from '@skillhub/core';
import type { Preferences } from '../../backend/preferences.js';
import type { Messages } from '../i18n.js';
import { BoundedDiff } from '../components/BoundedDiff.js';
import { CopyValue, middleEllipsis } from '../components/CopyValue.js';
import type { ProjectSummary } from './libraryModel.js';
import { engines, thresholds } from './projectsModel.js';
import {
  acceptReview, allLocked, canApplyReview, editReview, initialReviewState, reviewGate, reviewRequest,
  riskDeltaCounts, riskKinds, type ReviewDraft, type ReviewPlan, type ReviewRequest, type Versions,
} from './reviewModel.js';

const riskIcons = { introduced: '＋', resolved: '−', retained: '＝' };

function ApprovalToken({ token, t }: { token?: string; t: Messages }) {
  return <div className="review-token"><span className="meta muted">{t.approvalToken}</span>
    {token ? <CopyValue key={token} value={token} display={middleEllipsis(token, 25)} t={t} /> : <span className="muted">{t.previewRequired}</span>}
  </div>;
}

function RiskDelta({ plan, t }: { plan: ReviewPlan; t: Messages }) {
  const counts = riskDeltaCounts(plan.versions);
  const highlights = plan.versions.flatMap(version => (version.highlights ?? []).map(item => ({ name: version.after.name, ...item })));
  const addedScripts = plan.versions.flatMap(version => (version.evidence?.addedScripts ?? []).map(file => `${version.after.name}/${file}`));
  const modifiedScripts = plan.versions.flatMap(version => (version.evidence?.modifiedScripts ?? []).map(file => `${version.after.name}/${file}`));
  const hookChanges = plan.versions.flatMap(version => (version.evidence?.hookChanges ?? []).map(file => `${version.after.name}/${file}`));
  const networkCount = plan.versions.reduce((sum, version) => sum + (version.evidence?.networkFindings.length ?? 0), 0);
  const secretCount = plan.versions.reduce((sum, version) => sum + (version.evidence?.secretFindings.length ?? 0), 0);
  const shellCount = plan.versions.reduce((sum, version) => sum + (version.evidence?.shellFindings.length ?? 0), 0);
  const engineSummary = [...new Set(plan.versions.flatMap(version =>
    (version.evidence?.coverageEngines ?? []).map(item => `${item.engine}@${item.version}${item.complete ? '' : ' (?)'}`)))];

  return <section className="inspector-section review-section">
    <div className="section-heading">
      <h2>{t.riskDelta}</h2>
      {engineSummary.length > 0 && <span className="meta muted mono">{engineSummary.join(' · ')}</span>}
    </div>
    <div className="workspace-counts batch-adopt-counts">
      <div><strong className="mono">{addedScripts.length + modifiedScripts.length}</strong><span>{t.reviewEvidenceScripts}</span></div>
      <div><strong className="mono">{hookChanges.length}</strong><span>{t.discoverHookFiles}</span></div>
      <div><strong className="mono">{networkCount + secretCount}</strong><span>{t.reviewEvidenceNetSecret}</span></div>
      <div><strong className="mono">{shellCount}</strong><span>{t.reviewEvidenceShell}</span></div>
    </div>
    <p className="meta muted">{t.discoverStaticNotice}</p>
    {highlights.length > 0 && <div className="notice"><strong>{t.riskHighlights}</strong>
      <ul>{highlights.map((item, idx) => <li key={idx}><strong>{item.name}</strong> · {item.label}: <span className="mono">{item.detail}</span></li>)}</ul></div>}
    {riskKinds.map(kind => <div className="review-risk-group" key={kind}>
      <h3><span aria-hidden="true">{riskIcons[kind]}</span> {t[kind]} <span className="mono muted">{counts[kind]}</span></h3>
      {!counts[kind] && <p className="muted">{t.noFindings}</p>}
      {plan.versions.flatMap(version => version.risk[kind].map((finding, index) => <div className="location" key={version.after.name + ':' + index}>
        <div className="location-heading"><strong>{version.after.name}</strong><span>{finding.rule}</span><span className="chip">{finding.engine}</span>
          <span className={'risk-badge risk-' + finding.severity}><span aria-hidden="true">{finding.severity === 'info' ? 'ⓘ' : '⚠'}</span>{t[finding.severity]}</span></div>
        <p>{finding.message}</p><span className="mono meta muted">{finding.file}{finding.line !== null ? ':' + finding.line : ''}</span>
      </div>))}
    </div>)}
  </section>;
}

function FileDiffs({ plan, t }: { plan: ReviewPlan; t: Messages }) {
  const files = plan.versions.flatMap(version => version.diff.files.map(file => ({ name: version.after.name, file })));
  const [selected, setSelected] = useState(0);
  const entry = files[selected];
  return <section className="inspector-section review-section">
    <div className="section-heading"><h2>{t.fileChanges}</h2><span className="mono muted">{files.length}</span></div>
    {!files.length ? <p className="muted">{t.noFileChanges}</p> : <>
      <div className="review-file-list" role="group" aria-label={t.fileChanges}>
        {files.map(({ name, file }, index) => <button key={name + '/' + file.path} className="review-file-row" aria-pressed={index === selected}
          onClick={() => setSelected(index)} title={name + '/' + file.path}>
          <span className={'chip file-' + file.status}>{t[file.status]}</span><span className="mono review-file-path">{name}/{file.path}</span>
          <span className="mono meta muted">{file.oldBytes} → {file.newBytes} {t.bytes}</span>
          {file.patchOmitted && <span className="chip">{t.patchOmitted} · {t[file.patchOmitted === 'binary' ? 'patchBinary' : file.patchOmitted]}</span>}
        </button>)}
      </div>
      {entry && <div className="review-patch"><div className="file-toolbar"><span className="mono file-name" title={entry.file.path}>{entry.name}/{entry.file.path}</span><span className="meta muted">{t.unifiedPatch}</span></div>
        <BoundedDiff key={selected} file={entry.file} t={t} /></div>}
    </>}
  </section>;
}

function DeploymentChanges({ plan, t }: { plan: ReviewPlan; t: Messages }) {
  return <div className="project-plan"><h3>{t.plannedChanges} <span className="mono muted">{plan.changes.length}</span></h3>
    {!plan.changes.length && <p className="muted">{t.noChanges}</p>}
    {plan.changes.map((change, index) => <div className="location" key={index}>
      <div className="location-heading"><strong>{change.name}</strong><span className="chip">{t[change.action]}</span>
        {change.requestedAgents.map(agent => <span className="chip agent-chip" key={agent}>{agent}</span>)}</div>
      <CopyValue value={change.path} t={t} />
      <div className="meta muted">{t.visibleTo} {change.visibleTo.join(', ')}</div>
      <div className="project-actions meta">{change.oldDigest && <CopyValue value={change.oldDigest} display={middleEllipsis(change.oldDigest, 20)} t={t} />}
        {change.oldDigest !== change.newDigest && <span aria-hidden="true">→</span>}
        {change.newDigest && change.oldDigest !== change.newDigest && <CopyValue value={change.newDigest} display={middleEllipsis(change.newDigest, 20)} t={t} />}</div>
    </div>)}
  </div>;
}

function ConfirmReview({ plan, t, busy, close, apply }: { plan: ReviewPlan; t: Messages; busy: boolean; close: () => void; apply: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="link-dialog project-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="section-heading"><h2 id={heading}>{t.confirmReview} · {t[plan.operation]}</h2><button disabled={busy} onClick={close} aria-label={t.cancel}>×</button></div>
    <ApprovalToken token={plan.approvalToken} t={t} />
    <DeploymentChanges plan={plan} t={t} />
    <div className="dialog-actions"><button disabled={busy} onClick={close}>{t.cancel}</button>
      <button className="primary" disabled={busy} onClick={apply}>{t.confirmApply}</button></div>
  </dialog>;
}

export function ReviewView({ preferences, t, busy, setBusy }: {
  preferences: Preferences; t: Messages; busy: boolean; setBusy: (value: boolean) => void;
}) {
  const [state, setState] = useState(() => initialReviewState(preferences));
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [versions, setVersions] = useState<Versions | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshId, setRefreshId] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<keyof Messages | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [updateChecks, setUpdateChecks] = useState<UpdateCheckEntry[] | null>(null);
  const available = preferences.scope === 'user' || Boolean(preferences.activeProjectPath);
  const draft = state.draft;
  const plan = state.preview?.plan ?? null;

  useEffect(() => {
    if (!available) return;
    let active = true;
    setLoading(true);
    setSummary(null);
    setVersions(null);
    void Promise.all([window.skillhub.projectSummary(), window.skillhub.versions()]).then(([project, history]) => {
      if (!active) return;
      if (!project.ok) { setError(project.error.message); return; }
      if (!history.ok) { setError(history.error.message); return; }
      setSummary(project.data);
      setVersions(history.data);
      setState(current => current.draft.target !== allLocked && !project.data.lock.skills.some(skill => skill.name === current.draft.target)
        ? editReview(current, { target: allLocked, ref: '' }) : current);
    }).catch(cause => { if (active) setError(String(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [available, refreshId]);

  const skills = summary?.lock.skills ?? [];
  const selectedNames = draft.selectedNames ?? [];
  const selected = skills.find(skill => skill.name === draft.target);
  const history = versions?.skills.find(skill => skill.name === draft.target)?.history ?? [];
  const disabled = busy || loading || !summary?.initialized || summary.pendingRecovery || !skills.length;
  const validTarget = selectedNames.length > 0 || draft.target === allLocked || !!selected;
  const allowApply = !disabled && validTarget && canApplyReview(state);
  const gate = reviewGate(plan);
  const counts = plan ? riskDeltaCounts(plan.versions) : null;
  const targetAgents = [...new Set((plan ? plan.versions.map(version => version.after)
    : selectedNames.length > 0 ? skills.filter(skill => selectedNames.includes(skill.name))
    : draft.target === allLocked ? skills : selected ? [selected] : [])
    .flatMap(skill => skill.agents))];

  function edit(patch: Partial<ReviewDraft>) {
    setState(current => editReview(current, patch));
    setConfirm(false);
    setNotice(null);
  }

  function toggleSelectedSkill(skillName: string, checked: boolean) {
    const next = checked
      ? [...new Set([...selectedNames, skillName])]
      : selectedNames.filter(item => item !== skillName);
    edit({ selectedNames: next, ref: '' });
  }

  function refresh() {
    edit({});
    setLoading(true);
    setRefreshId(value => value + 1);
  }

  async function run(request: ReviewRequest, token?: string, pinnedDigests?: ReviewPlan['pinnedDigests']) {
    if (disabled || !validTarget) return;
    const revision = state.revision + 1;
    setState(current => editReview(current, {}));
    setConfirm(false);
    setBusy(true);
    setError(null);
    setNotice(null);
    const mode = token
      ? { dryRun: false, requireReview: true, approve: token, patch: true, ...(pinnedDigests && { pinnedDigests }) }
      : { dryRun: true, patch: true, stage: true };
    try {
      const result = request.operation === 'update'
        ? await window.skillhub.update({ ...request.input, ...mode })
        : await window.skillhub.rollback({ ...request.input, ...mode });
      if (!result.ok) setError(result.error.message);
      else if (token) setNotice(result.data.applied ? 'operationComplete' : 'reviewNotApplied');
      else setState(current => acceptReview(current, revision, request, result.data));
    } catch (cause) { setError(String(cause)); }
    finally {
      if (token) { setLoading(true); setRefreshId(value => value + 1); }
      setBusy(false);
    }
  }

  function apply() {
    if (!allowApply || !state.preview) return;
    const pinned = state.preview.request.operation === 'update' ? state.preview.plan.pinnedDigests : undefined;
    void run(state.preview.request, state.preview.plan.approvalToken, pinned);
  }

  async function runCheckUpdates() {
    if (disabled) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.skillhub.checkUpdates({ offline: draft.offline, engine: draft.engine, failOn: draft.failOn });
      if (!result.ok) setError(result.error.message);
      else setUpdateChecks(result.data.results);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  return <main className="library-panes review-panes">
    <aside className="library-list review-targets">
      <header className="pane-header library-header"><h1>{t.review}</h1><button disabled={busy || loading || !available} onClick={() => { setError(null); refresh(); }}>{t.refresh}</button></header>
      {!available ? <div className="pane-message muted">{t.noProject}</div> : loading ? <div className="pane-message muted" role="status">{t.loading}</div> : <>
        {summary?.pendingRecovery && <div className="workspace-banner" role="alert">{t.recovery}</div>}
        {summary && !summary.initialized && <div className="pane-message muted">{t.notInitialized}</div>}
        {summary?.warnings.map((warning, index) => <div className="workspace-banner" key={index}>{warning}</div>)}
        <div className="review-target-body">
          <section className="inspector-section review-section">
            <h2>{t.updateTarget}</h2>
            <label className="review-field">{t.lockedSkills}<select disabled={disabled} value={draft.target}
              onChange={event => edit({ target: event.target.value, selectedNames: [], ref: '' })}>
              <option value={allLocked}>{t.allLockedSkills} ({skills.length})</option>
              {skills.map(skill => <option key={skill.name} value={skill.name}>{skill.name}</option>)}
            </select></label>
            {!skills.length && <p className="muted">{t.noLockedSkills}</p>}
            {selected?.source.kind === 'github' && !selectedNames.length && <label className="review-field">{t.optionalRef}<input maxLength={250} disabled={disabled} value={draft.ref}
              onChange={event => edit({ ref: event.target.value })} /></label>}
            {skills.length > 1 && <details className="discover-options" open={selectedNames.length > 0}>
              <summary>{t.reviewMultiSelect} ({selectedNames.length})</summary>
              <div className="discover-options-body">
                <div className="project-actions">
                  <button type="button" disabled={disabled} onClick={() => edit({ selectedNames: skills.map(skill => skill.name), ref: '' })}>{t.allSkills}</button>
                  <button type="button" disabled={disabled || !selectedNames.length} onClick={() => edit({ selectedNames: [] })}>{t.clear}</button>
                </div>
                <div className="review-multi-list">
                  {skills.map(skill => <label key={skill.name} className="check-label meta">
                    <input type="checkbox" disabled={disabled} checked={selectedNames.includes(skill.name)}
                      onChange={event => toggleSelectedSkill(skill.name, event.target.checked)} />
                    <span>{skill.name}</span>
                  </label>)}
                </div>
              </div>
            </details>}
            <div className="project-actions"><label className="check-label"><input type="checkbox" disabled={disabled} checked={draft.offline}
              onChange={event => edit({ offline: event.target.checked })} />{t.offline}</label>
              <label className="check-label" title={t.adoptHelp}><input type="checkbox" disabled={disabled} checked={draft.adopt}
                onChange={event => edit({ adopt: event.target.checked })} />{t.adoptExisting}</label></div>
            <div className="project-fields"><label>{t.scannerEngine}<select disabled={disabled} value={draft.engine}
              onChange={event => edit({ engine: event.target.value as ReviewDraft['engine'] })}>{engines.map(engine => <option key={engine} value={engine}>{t[engine]}</option>)}</select></label>
              <label>{t.failOn}<select disabled={disabled} value={draft.failOn}
                onChange={event => edit({ failOn: event.target.value as ReviewDraft['failOn'] })}>{thresholds.map(level => <option key={level} value={level}>{t[level]}</option>)}</select></label></div>
            <div className="project-actions">
              <button className="primary" disabled={disabled || !validTarget} onClick={() => void run(reviewRequest(draft))}>
                {selectedNames.length > 0 ? `${t.reviewPreviewSelected} (${selectedNames.length})` : t.previewUpdate}
              </button>
              <button disabled={disabled} onClick={() => void runCheckUpdates()}>{t.checkUpdates}</button>
            </div>
            {updateChecks && <div className="project-plan">
              {updateChecks.some(entry => entry.status === 'update-available') && <div className="project-actions">
                <button disabled={disabled} onClick={() => edit({
                  selectedNames: updateChecks.filter(entry => entry.status === 'update-available').map(entry => entry.name),
                  ref: '',
                })}>{t.reviewSelectUpdates}</button>
                <button disabled={disabled} onClick={() => edit({
                  selectedNames: updateChecks.filter(entry => entry.status === 'update-available' && (entry.risk?.introduced ?? 0) === 0 && entry.coverageComplete !== false).map(entry => entry.name),
                  ref: '',
                })}>{t.reviewSelectSafeUpdates}</button>
              </div>}
              {updateChecks.map(entry => <div className="location" key={entry.name}>
                <div className="location-heading">
                  {entry.status === 'update-available' ? <label className="check-label">
                    <input type="checkbox" disabled={disabled} checked={selectedNames.includes(entry.name)}
                      onChange={event => toggleSelectedSkill(entry.name, event.target.checked)} />
                    <strong>{entry.name}</strong>
                  </label> : <strong>{entry.name}</strong>}
                  <span className={'chip' + (entry.status === 'update-available' ? ' status-modified' : '')}>
                    {entry.status === 'update-available' ? t.updatesAvailable : entry.status === 'up-to-date' ? t.upToDate : entry.status === 'skipped-offline' ? t.skippedOffline : entry.error ?? t.operationError}
                  </span>
                </div>
                {entry.status === 'update-available' && <>
                  <div className="meta muted">+{entry.diff?.added ?? 0} ~{entry.diff?.modified ?? 0} -{entry.diff?.deleted ?? 0} · {t.riskDelta}: +{entry.risk?.introduced ?? 0}</div>
                  {entry.highlights && entry.highlights.length > 0 && <div className="meta">{entry.highlights.map(h => h.label).join(' · ')}</div>}
                  <button disabled={disabled} onClick={() => {
                    const nextDraft = { ...draft, target: entry.name, selectedNames: [], ref: '' };
                    edit({ target: entry.name, selectedNames: [], ref: '' });
                    void run(reviewRequest(nextDraft));
                  }}>{t.previewUpdate}</button>
                </>}
              </div>)}
            </div>}
          </section>
          <section className="inspector-section review-section"><h2>{t.versionHistory}</h2>
            {!selected ? <p className="muted">{t.selectHistorySkill}</p> : !history.length ? <p className="muted">{t.noHistory}</p> :
              <ol className="review-timeline">{history.map(record => <li key={record.id}>
                <div className="location-heading"><strong>{t[record.operation]}</strong>{record.current && <span className="chip">{t.currentVersion}</span>}</div>
                <time className="mono meta muted" dateTime={record.time}>{new Date(record.time).toLocaleString(preferences.language)}</time>
                <div className="review-history-value"><span className="meta muted">{t.digest}</span><CopyValue value={record.skill.digest} display={middleEllipsis(record.skill.digest, 23)} t={t} /></div>
                {record.skill.commit && <div className="review-history-value"><span className="meta muted">{t.commit}</span><CopyValue value={record.skill.commit} display={middleEllipsis(record.skill.commit, 18)} t={t} /></div>}
                {record.review && <div className="review-history-value"><span className="chip">{t.recordedReview}</span><CopyValue value={record.review.token} display={middleEllipsis(record.review.token, 23)} t={t} /></div>}
                <button disabled={disabled || record.operation === 'remove'} title={record.operation === 'remove' ? t.removedVersion : undefined}
                  onClick={() => void run(reviewRequest(draft, record.id))}>{t.previewRollback}</button>
              </li>)}</ol>}
          </section>
        </div>
      </>}
    </aside>
    <section className="detail review-inspector">
      <header className="review-sticky">
        {plan && !plan.coverageComplete && <div className="coverage-banner risk-unknown" role="alert">⚠ {t.reviewIncomplete}</div>}
        <div className="section-heading"><h2>{plan ? t[plan.operation] : t.review}</h2>
          <span className={'risk-badge risk-' + gate}><span aria-hidden="true">{gate === 'pass' ? '✓' : gate === 'fail' ? '!' : '?'}</span> {t[gate]}</span></div>
        <ApprovalToken token={plan?.approvalToken} t={t} />
        <div className="review-context"><span className="meta muted">{t.scope}</span><strong>{preferences.scope === 'project' ? t.projectScope : t.userScope}</strong>
          <span className="mono meta review-scope-root" title={summary?.root}>{summary?.root}</span></div>
        <div className="project-actions"><span className="meta muted">{t.targetAgents}</span>{targetAgents.map(agent => <span className="chip agent-chip" key={agent}>{agent}</span>)}</div>
        <div className="review-delta" aria-label={t.riskDelta}>{riskKinds.map(kind => <div className="review-count" key={kind}>
          <span className="meta"><span aria-hidden="true">{riskIcons[kind]}</span> {t[kind]}</span><strong className="mono">{counts?.[kind] ?? '—'}</strong></div>)}</div>
        {plan?.policyFailed && <p className="meta muted">{t.policyBlocked}</p>}
        <button className="primary" disabled={!allowApply} onClick={() => setConfirm(true)}>{t.approveApply}</button>
      </header>
      {error && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong>{error}</div>}
      {notice && <div className="pane-message" role="status">{t[notice]}</div>}
      <div className="detail-body">
        {busy ? <div className="pane-message muted" role="status">{t.working}</div> : plan ? <>
          <RiskDelta plan={plan} t={t} />
          <FileDiffs key={state.revision} plan={plan} t={t} />
          <section className="inspector-section"><DeploymentChanges plan={plan} t={t} /></section>
        </> : <div className="empty-state"><span className="empty-icon" aria-hidden="true">⇄</span><p>{t.reviewPreviewHint}</p></div>}
      </div>
      {confirm && plan && allowApply && <ConfirmReview plan={plan} t={t} busy={busy} close={() => setConfirm(false)} apply={apply} />}
    </section>
  </main>;
}
