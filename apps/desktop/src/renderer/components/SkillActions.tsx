import { useState } from 'react';
import type { AgentId, Change, DriftStrategy } from '@skillhub/core';
import type { DesktopApi } from '../../shared/api.js';
import type { Messages } from '../i18n.js';
import { BoundedDiff } from './BoundedDiff.js';
import { CopyValue } from './CopyValue.js';
import type { SkillInspection } from '../views/libraryModel.js';
import { agents } from '../views/projectsModel.js';

type Data<T> = Extract<Awaited<T>, { ok: true }> extends { data: infer D } ? D : never;
type DriftReport = Data<ReturnType<DesktopApi['inspectDrift']>>;

export function SkillActions({ skill, t, onMutated }: { skill: SkillInspection; t: Messages; onMutated: () => void }) {
  const locked = skill.locked;
  const untracked = skill.locations.filter(loc => loc.status === 'untracked');
  const drifted = skill.locations.filter(loc => !loc.legacy && loc.status === 'modified');

  const defaultAgents: AgentId[] = locked
    ? [...locked.agents]
    : [...new Set(untracked.map(loc => loc.agent))];

  const [selectedAgents, setSelectedAgents] = useState<AgentId[]>(defaultAgents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewChanges, setPreviewChanges] = useState<Change[] | null>(null);
  const [previewKind, setPreviewKind] = useState<'adopt' | 'sync' | null>(null);
  const [drift, setDrift] = useState<DriftReport | null>(null);
  const [backupPath, setBackupPath] = useState<string | null>(null);

  if (!locked && !untracked.length) return null;

  function toggleAgent(agent: AgentId) {
    setPreviewChanges(null);
    setPreviewKind(null);
    setSelectedAgents(prev => prev.includes(agent) ? prev.filter(item => item !== agent) : [...prev, agent]);
  }

  async function runAdopt(dryRun: boolean) {
    if (!selectedAgents.length || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const primary = untracked.find(loc => !loc.legacy) ?? untracked[0];
      const result = await window.skillhub.adoptSkill({
        name: skill.name,
        ...(primary && { agent: primary.agent, legacy: primary.legacy }),
        agents: selectedAgents,
        dryRun,
      });
      if (!result.ok) setError(result.error.message);
      else if (dryRun) {
        setPreviewChanges(result.data.changes);
        setPreviewKind('adopt');
        if (!result.data.coverageComplete) setError(t.scanIncomplete);
        else if (result.data.policyFailed) setError(t.policyBlocked);
      } else if (result.data.applied) {
        setPreviewChanges(null);
        setPreviewKind(null);
        setNotice(t.operationComplete);
        onMutated();
      } else {
        setError(result.data.policyFailed ? t.policyBlocked : t.scanIncomplete);
      }
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  async function runSync(dryRun: boolean) {
    if (!selectedAgents.length || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.skillhub.setSkillAgents({ name: skill.name, agents: selectedAgents, dryRun, offline: true, adopt: true });
      if (!result.ok) setError(result.error.message);
      else if (dryRun) {
        setPreviewChanges(result.data.changes);
        setPreviewKind('sync');
        if (!result.data.coverageComplete) setError(t.scanIncomplete);
        else if (result.data.policyFailed) setError(t.policyBlocked);
      } else if (result.data.applied) {
        setPreviewChanges(null);
        setPreviewKind(null);
        setNotice(t.operationComplete);
        onMutated();
      } else {
        setError(result.data.policyFailed ? t.policyBlocked : t.scanIncomplete);
      }
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  async function runToggleEnabled() {
    if (!locked || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.skillhub.setSkillEnabled({ name: skill.name, enabled: locked.enabled === false, offline: true, dryRun: false });
      if (!result.ok) setError(result.error.message);
      else if (result.data.applied) { setNotice(t.operationComplete); onMutated(); }
      else setError(result.data.policyFailed ? t.policyBlocked : t.scanIncomplete);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  async function runInspectDrift() {
    if (!drifted.length || busy) return;
    setBusy(true); setError(null); setNotice(null); setBackupPath(null);
    try {
      const result = await window.skillhub.inspectDrift({ name: skill.name, agent: drifted[0]!.agent, patch: true, offline: true });
      if (!result.ok) setError(result.error.message);
      else setDrift(result.data);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  async function runResolve(strategy: DriftStrategy) {
    if (!drifted.length || busy) return;
    setBusy(true); setError(null); setNotice(null); setBackupPath(null);
    try {
      const result = await window.skillhub.resolveDrift({ name: skill.name, strategy, agent: drifted[0]!.agent, offline: true, dryRun: false });
      if (!result.ok) setError(result.error.message);
      else if (result.data.applied) {
        setDrift(null);
        setBackupPath(result.data.backupPath);
        setNotice(t.operationComplete);
        onMutated();
      } else {
        setError(result.data.policyFailed ? t.policyBlocked : t.scanIncomplete);
      }
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  return <section className="inspector-section">
    <div className="section-heading"><h3>{t.manageSkill}</h3>
      {locked && <button disabled={busy} onClick={() => void runToggleEnabled()}>
        {locked.enabled === false ? t.enableSkill : t.disableSkill}
      </button>}
    </div>
    {!locked && untracked.length > 0 && <p className="meta muted">{t.adoptInPlaceHint}</p>}
    <div className="project-actions">
      {agents.map(agent => <label className="check-label" key={agent}>
        <input type="checkbox" disabled={busy} checked={selectedAgents.includes(agent)} onChange={() => toggleAgent(agent)} />{agent}
      </label>)}
    </div>
    <div className="project-actions">
      {!locked ? <>
        <button disabled={busy || !selectedAgents.length} onClick={() => void runAdopt(true)}>{t.previewPlan}</button>
        <button className="primary" disabled={busy || !selectedAgents.length} onClick={() => void runAdopt(false)}>{t.adoptInPlace}</button>
      </> : <>
        <button disabled={busy || !selectedAgents.length} onClick={() => void runSync(true)}>{t.previewPlan}</button>
        <button className="primary" disabled={busy || !selectedAgents.length} onClick={() => void runSync(false)}>{t.applySync}</button>
      </>}
    </div>
    {previewChanges && <div className="project-plan">
      <div className="meta muted">{previewKind === 'adopt' ? t.adoptInPlace : t.syncAgents} · {t.plannedChanges}: {previewChanges.length}</div>
      {previewChanges.map((change, idx) => <div className="location" key={idx}>
        <div className="location-heading"><strong>{change.agent}</strong><span className="chip">{t[change.action]}</span>
          {change.requestedAgents.map(a => <span className="chip agent-chip" key={a}>{a}</span>)}</div>
        <CopyValue value={change.path} t={t} />
      </div>)}
    </div>}
    {drifted.length > 0 && <div className="project-plan">
      <div className="section-heading"><h3>{t.driftResolver}</h3>
        <button disabled={busy} onClick={() => void runInspectDrift()}>{t.inspectDrift}</button></div>
      {drift && <>
        {!drift.coverageComplete && <div className="coverage-banner risk-unknown" role="alert">⚠ {t.scanIncomplete}</div>}
        {drift.highlights.length > 0 && <div className="notice"><strong>{t.riskHighlights}</strong>
          <ul>{drift.highlights.map((h, i) => <li key={i}>{h.label}: <span className="mono">{h.detail}</span></li>)}</ul></div>}
        <div className="meta muted">{t.fileChanges}: +{drift.diff.added} ~{drift.diff.modified} -{drift.diff.deleted} · {t.riskDelta}: +{drift.risk.introduced.length} -{drift.risk.resolved.length} ={drift.risk.retained.length}</div>
        {drift.diff.files.slice(0, 5).map((file, idx) => <div key={idx} className="review-patch">
          <div className="file-toolbar"><span className="mono file-name">{file.path}</span><span className="chip">{t[file.status]}</span></div>
          <BoundedDiff file={file} t={t} />
        </div>)}
      </>}
      <div className="project-actions">
        <button disabled={busy} onClick={() => void runResolve('fork-backup')}>{t.forkBackup}</button>
        <button disabled={busy} onClick={() => void runResolve('restore-locked')}>{t.restoreLocked}</button>
        <button className="primary" disabled={busy} onClick={() => void runResolve('keep-local')}>{t.keepLocal}</button>
      </div>
    </div>}
    {backupPath && <div className="notice"><span>{t.backupSaved}: </span><CopyValue value={backupPath} t={t} /></div>}
    {error && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong><span>{error}</span></div>}
    {notice && <p className="meta muted" role="status">{notice}</p>}
  </section>;
}
