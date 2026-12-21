import { useEffect, useId, useRef, useState } from 'react';
import type { AgentId, Change, DriftStrategy } from '@skillhub/core';
import type { DesktopApi } from '../../shared/api.js';
import type { Messages } from '../i18n.js';
import { BoundedDiff } from './BoundedDiff.js';
import { CopyValue } from './CopyValue.js';
import type { SkillInspection } from '../views/libraryModel.js';
import { agents } from '../views/projectsModel.js';

type Data<T> = Extract<Awaited<T>, { ok: true }> extends { data: infer D } ? D : never;
type DriftReport = Data<ReturnType<DesktopApi['inspectDrift']>>;
type RemovePlan = Data<ReturnType<DesktopApi['removeSkill']>>;
type UntrackedRemovePlan = Data<ReturnType<DesktopApi['removeUntrackedSkill']>>;

type ConfirmModal =
  | { kind: 'uninstall'; plan: RemovePlan }
  | { kind: 'delete-untracked'; plan: UntrackedRemovePlan; backup: boolean };

function ActionDialog({ title, busy, close, t, children }: {
  title: string; busy: boolean; close: () => void; t: Messages; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={headingId} className="link-dialog project-dialog"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="section-heading"><h2 id={headingId}>{title}</h2><button disabled={busy} onClick={close} aria-label={t.cancel}>×</button></div>
    {children}
  </dialog>;
}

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
  const [modal, setModal] = useState<ConfirmModal | null>(null);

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

  async function previewUninstallLocked() {
    if (!locked || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.skillhub.removeSkill({ name: skill.name, dryRun: true });
      if (!result.ok) setError(result.error.message);
      else setModal({ kind: 'uninstall', plan: result.data });
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  async function previewDeleteUntracked(agent: AgentId, legacy: boolean) {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.skillhub.removeUntrackedSkill({ name: skill.name, agent, legacy, dryRun: true, backup: true });
      if (!result.ok) setError(result.error.message);
      else setModal({ kind: 'delete-untracked', plan: result.data, backup: true });
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  async function confirmModal() {
    if (!modal || busy) return;
    setBusy(true); setError(null); setNotice(null); setBackupPath(null);
    try {
      if (modal.kind === 'uninstall') {
        const result = await window.skillhub.removeSkill({ name: skill.name, dryRun: false });
        if (!result.ok) setError(result.error.message);
        else { setModal(null); setNotice(t.operationComplete); onMutated(); }
      } else {
        const result = await window.skillhub.removeUntrackedSkill({
          name: skill.name, agent: modal.plan.agent, legacy: modal.plan.legacy, dryRun: false, backup: modal.backup,
        });
        if (!result.ok) setError(result.error.message);
        else {
          setModal(null);
          setBackupPath(result.data.backupPath);
          setNotice(t.operationComplete);
          onMutated();
        }
      }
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
      {locked && <div className="project-actions">
        <button disabled={busy} onClick={() => void runToggleEnabled()}>
          {locked.enabled === false ? t.enableSkill : t.disableSkill}
        </button>
        <button className="uninstall-button" disabled={busy} onClick={() => void previewUninstallLocked()}>
          {t.uninstall}
        </button>
      </div>}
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
    {untracked.length > 0 && <div className="project-actions">
      {untracked.map(loc => <button key={loc.path} className="uninstall-button" disabled={busy}
        onClick={() => void previewDeleteUntracked(loc.agent, loc.legacy)}>
        {t.deleteUntracked}{untracked.length > 1 ? ` (${loc.agent}${loc.legacy ? ' · ' + t.legacy : ''})` : ''}
      </button>)}
    </div>}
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
    {modal && <ActionDialog title={modal.kind === 'uninstall' ? t.uninstall : t.deleteUntracked} busy={busy} close={() => setModal(null)} t={t}>
      {modal.kind === 'uninstall' ? <>
        <p>{t.uninstallConfirm} <strong>{skill.name}</strong></p>
        <div className="project-plan">{modal.plan.changes.map((change, idx) => <div className="location" key={idx}>
          <div className="location-heading"><strong>{change.agent}</strong><span className="chip">{t[change.action]}</span></div>
          <CopyValue value={change.path} t={t} />
        </div>)}</div>
      </> : <>
        <p>{t.deleteUntrackedConfirm}</p>
        <div className="location">
          <div className="location-heading"><strong>{modal.plan.agent}</strong>{modal.plan.legacy && <span className="chip">{t.legacy}</span>}</div>
          <CopyValue value={modal.plan.path} t={t} />
          <div className="meta muted"><span className="mono">{modal.plan.filesCount}</span> {t.files} · <span className="mono">{modal.plan.bytes}</span> {t.bytes}</div>
        </div>
        <label className="check-label"><input type="checkbox" disabled={busy} checked={modal.backup}
          onChange={e => setModal({ ...modal, backup: e.target.checked })} />{t.backupBeforeDelete}</label>
      </>}
      <div className="dialog-actions">
        <button disabled={busy} onClick={() => setModal(null)}>{t.cancel}</button>
        <button className="uninstall-button" disabled={busy} onClick={() => void confirmModal()}>{modal.kind === 'uninstall' ? t.confirmApply : t.confirmDelete}</button>
      </div>
    </ActionDialog>}
  </section>;
}
