import { useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { AgentId, BundleInspectResult, Change, ExportBundleResult } from '@skillhub/core';
import type { Preferences } from '../../backend/preferences.js';
import type { Result } from '../../backend/service.js';
import { CopyValue, middleEllipsis } from '../components/CopyValue.js';
import { BatchAdoptModal } from '../components/BatchAdoptModal.js';
import { ProjectGovernance } from '../components/ProjectGovernance.js';
import type { Messages } from '../i18n.js';
import type { ProjectSummary } from './libraryModel.js';
import {
  agents, changeActions, editInstall, engines, installInput, installKey, planState, summarizeChanges,
  thresholds, verifyState, type CheckState, type Finding, type ImportPlan, type InitializePlan,
  type InstallDraft, type InstallState, type RemovePlan, type RestorePlan, type VerifyResult,
} from './projectsModel.js';

type DraftSetter = Dispatch<SetStateAction<InstallState>>;
type Options = { offline: boolean; adopt: boolean };
type Transaction =
  | { kind: 'initialize'; agents: AgentId[]; plan?: InitializePlan }
  | { kind: 'restore'; options: Options; plan?: RestorePlan }
  | { kind: 'import'; file: string; plan: ImportPlan }
  | { kind: 'bundle'; file: string; applyBundlePolicy: boolean; adopt: boolean; plan: BundleInspectResult }
  | { kind: 'uninstall'; name: string; plan: RemovePlan };

function StateBadge({ state, t }: { state: CheckState; t: Messages }) {
  return <span className={'risk-badge risk-' + state}><span aria-hidden="true">{state === 'pass' ? '✓' : state === 'fail' ? '!' : '?'}</span> {t[state]}</span>;
}

function AgentChecks({ selected, change, t, disabled, label }: {
  selected: AgentId[]; change: (value: AgentId[]) => void; t: Messages; disabled: boolean; label?: string;
}) {
  return <fieldset className="project-fieldset" disabled={disabled}>
    <legend>{label ?? t.targetAgents}</legend>
    <div className="project-actions">{agents.map(agent => <label className="check-label" key={agent}>
      <input type="checkbox" checked={selected.includes(agent)} onChange={event =>
        change(event.target.checked ? [...selected, agent] : selected.filter(value => value !== agent))} />{agent}
    </label>)}</div>
  </fieldset>;
}

function ScanPolicy({ engine, failOn, setEngine, setFailOn, t, disabled }: {
  engine?: Preferences['scannerEngine']; failOn: Preferences['defaultFailOn'];
  setEngine?: (value: Preferences['scannerEngine']) => void;
  setFailOn: (value: Preferences['defaultFailOn']) => void; t: Messages; disabled: boolean;
}) {
  return <div className="project-fields">
    {setEngine && <label>{t.scannerEngine}<select disabled={disabled} value={engine}
      onChange={event => setEngine(event.target.value as Preferences['scannerEngine'])}>
      {engines.map(value => <option key={value} value={value}>{t[value]}</option>)}
    </select></label>}
    <label>{t.failOn}<select disabled={disabled} value={failOn}
      onChange={event => setFailOn(event.target.value as Preferences['defaultFailOn'])}>
      {thresholds.map(value => <option key={value} value={value}>{t[value]}</option>)}
    </select></label>
  </div>;
}

function OptionChecks({ options, change, t, disabled }: {
  options: Options; change: (patch: Partial<Options>) => void; t: Messages; disabled: boolean;
}) {
  return <div className="project-actions">
    <label className="check-label" title={t.adoptHelp}><input type="checkbox" disabled={disabled} checked={options.adopt}
      onChange={event => change({ adopt: event.target.checked })} />{t.adoptExisting}</label>
    <label className="check-label"><input type="checkbox" disabled={disabled} checked={options.offline}
      onChange={event => change({ offline: event.target.checked })} />{t.offline}</label>
  </div>;
}

function Changes({ changes, t }: { changes: Change[]; t: Messages }) {
  const counts = summarizeChanges(changes);
  return <div className="project-plan">
    <h3>{t.plannedChanges}</h3>
    <div className="chips">{changeActions.map(action => <span key={action} className={'chip change-' + action}>
      {t[action]} <strong className="mono">{counts[action]}</strong>
    </span>)}</div>
    {!changes.length && <p className="muted">{t.noChanges}</p>}
    {changes.map((change, index) => <div className="location" key={index}>
      <div className="location-heading"><strong>{change.name}</strong><span className={'chip change-' + change.action}>{t[change.action]}</span>
        {change.requestedAgents.map(agent => <span className="chip agent-chip" key={agent}>{agent}</span>)}</div>
      <div><CopyValue value={change.path} t={t} /></div>
      <div className="meta muted">{t.visibleTo} {change.visibleTo.join(', ')}</div>
      <div className="project-actions meta">{change.oldDigest && <CopyValue value={change.oldDigest} display={middleEllipsis(change.oldDigest, 20)} t={t} />}
        {change.oldDigest !== change.newDigest && <span aria-hidden="true">→</span>}
        {change.newDigest && change.newDigest !== change.oldDigest && <CopyValue value={change.newDigest} display={middleEllipsis(change.newDigest, 20)} t={t} />}</div>
    </div>)}
  </div>;
}

function Findings({ findings, t }: { findings: (Finding & { name?: string; agent?: string })[]; t: Messages }) {
  return <div className="project-plan">
    <h3>{t.findings} <span className="mono muted">{findings.length}</span></h3>
    {!findings.length && <p className="muted">{t.noFindings}</p>}
    {findings.map((finding, index) => <div className="location" key={index}>
      <div className="location-heading"><span className={'risk-badge risk-' + finding.severity}>
        <span aria-hidden="true">{finding.severity === 'info' ? 'ⓘ' : '⚠'}</span>{t[finding.severity]}</span>
        <strong>{finding.rule}</strong><span className="chip">{finding.engine}</span>
        {finding.name && <span>{finding.name} {finding.agent}</span>}</div>
      <p>{finding.message}</p><span className="mono meta muted">{finding.file}{finding.line ? ':' + finding.line : ''}</span>
    </div>)}
  </div>;
}

function ScanPlan({ plan, findings, t }: {
  plan: { changes: Change[]; coverageComplete: boolean; policyFailed: boolean };
  findings: (Finding & { name?: string })[]; t: Messages;
}) {
  return <div className="project-plan">
    <Changes changes={plan.changes} t={t} />
    <div className={'coverage-banner risk-' + (plan.coverageComplete ? 'pass' : 'unknown')}>
      <span aria-hidden="true">{plan.coverageComplete ? '✓' : '?'}</span> {plan.coverageComplete ? t.coverageComplete : t.scanIncomplete}
    </div>
    <div className="project-actions"><span>{t.scanPolicy}</span><StateBadge state={planState(plan)} t={t} />
      {plan.policyFailed && <span className="meta muted">{t.policyBlocked}</span>}</div>
    <Findings findings={findings} t={t} />
  </div>;
}

function Confirmation({ title, children, busy, close, t }: {
  title: string; children: ReactNode; busy: boolean; close: () => void; t: Messages;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={headingId} className="link-dialog project-dialog" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="section-heading"><h2 id={headingId}>{title}</h2><button disabled={busy} onClick={close} aria-label={t.cancel}>×</button></div>
    {children}
  </dialog>;
}

function InstallWizard({ summary, prefs, state, setState, t, disabled, preview, apply, choose }: {
  summary: ProjectSummary; prefs: Preferences; state: InstallState; setState: DraftSetter; t: Messages; disabled: boolean;
  preview: () => void; apply: () => void; choose: () => void;
}) {
  const draft = state.draft;
  const edit = (patch: Partial<InstallDraft>) => setState(current => editInstall(current, patch));
  const input = installInput(draft, prefs, summary);
  const plan = state.preview?.key === installKey(draft, prefs, summary) ? state.preview.plan : null;
  const valid = input.agents.length > 0 && (draft.kind === 'local' ? Boolean(draft.folder) :
    /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(draft.repo.trim()));
  return <section className="inspector-section install-wizard">
    <div className="section-heading"><h2>{t.installSkill}</h2></div>
    <div className="segmented" role="group" aria-label={t.source}>
      {(['github', 'local'] as const).map(kind => <button key={kind} disabled={disabled} aria-pressed={draft.kind === kind}
        onClick={() => edit({ kind })}>{kind === 'local' ? t.localFolder : t.github}</button>)}
    </div>
    {draft.kind === 'github' ? <div className="project-fields">
      <label className="wide-field">{t.repository}<input disabled={disabled} value={draft.repo} placeholder="owner/repo"
        onChange={event => edit({ repo: event.target.value })} /></label>
      <label>{t.optionalRef}<input disabled={disabled} value={draft.ref} onChange={event => edit({ ref: event.target.value })} /></label>
      <label>{t.optionalSkill}<input disabled={disabled} value={draft.skill} onChange={event => edit({ skill: event.target.value })} /></label>
    </div> : <div className="project-actions"><button disabled={disabled} onClick={choose}>{t.chooseSource}</button>
      {draft.folder && <CopyValue value={draft.folder} t={t} />}</div>}
    <AgentChecks selected={input.agents} change={value => edit({ agents: value })} t={t} disabled={disabled} />
    <OptionChecks options={draft} change={edit} t={t} disabled={disabled} />
    <ScanPolicy engine={input.engine} failOn={input.failOn} setEngine={engine => edit({ engine })} setFailOn={failOn => edit({ failOn })} t={t} disabled={disabled} />
    <div className="project-actions"><button className={plan ? undefined : 'primary'} disabled={disabled || !valid} onClick={preview}>{t.previewPlan}</button>
      {plan && <button className="primary" disabled={disabled || planState(plan) !== 'pass'} onClick={apply}>{t.applyInstall}</button>}</div>
    {plan && <ScanPlan plan={plan} findings={plan.findings} t={t} />}
  </section>;
}

export function ProjectsView({ preferences, t, busy, setBusy, change, chooseProject, install, setInstall }: {
  preferences: Preferences; t: Messages; busy: boolean; setBusy: (busy: boolean) => void;
  change: (action: () => Promise<Result<Preferences>>) => void; chooseProject: () => void;
  install: InstallState; setInstall: DraftSetter;
}) {
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<keyof Messages | null>(null);
  const [transaction, setTransaction] = useState<Transaction | null>(null);
  const [batchAdoptOpen, setBatchAdoptOpen] = useState(false);
  const [bundleExported, setBundleExported] = useState<ExportBundleResult | null>(null);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [frozenVerify, setFrozenVerify] = useState(false);
  const [failOn, setFailOn] = useState(preferences.defaultFailOn);
  const available = preferences.scope === 'user' || Boolean(preferences.activeProjectPath);
  const refresh = () => { setLoading(true); setRevision(value => value + 1); setVerify(null); };
  const invalidateInstall = () => setInstall(state => ({ ...state, preview: null }));
  useEffect(() => {
    if (!available) return;
    let active = true;
    setLoading(true);
    void window.skillhub.projectSummary().then(result => {
      if (!active) return;
      if (result.ok) setSummary(result.data);
      else { setSummary(null); setError(result.error.message); }
    }).catch(cause => { if (active) { setSummary(null); setError(String(cause)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [available, revision]);

  async function run<T>(action: () => Promise<Result<T>>, success: (data: T) => void, mutation = false) {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await action();
      if (result.ok) success(result.data);
      else setError(result.error.message);
    } catch (cause) { setError(String(cause)); }
    finally {
      if (mutation) { setTransaction(null); invalidateInstall(); refresh(); }
      setBusy(false);
    }
  }

  const disabled = busy || loading || !summary || summary.pendingRecovery;
  function previewInstall() {
    if (!summary || disabled) return;
    const key = installKey(install.draft, preferences, summary);
    invalidateInstall();
    void run(() => window.skillhub.addSkill({ ...installInput(install.draft, preferences, summary), dryRun: true }),
      plan => setInstall(state => ({ ...state, preview: { key, plan } })));
  }
  function applyInstall() {
    if (!summary || disabled || install.preview?.key !== installKey(install.draft, preferences, summary) ||
      planState(install.preview.plan) !== 'pass') return;
    void run(() => window.skillhub.addSkill({ ...installInput(install.draft, preferences, summary), dryRun: false }), result => {
      if (result.applied) setNotice('operationComplete');
      else setError(result.policyFailed ? t.policyBlocked : t.scanIncomplete);
    }, true);
  }
  function previewTransaction() {
    if (disabled || !transaction) return;
    if (transaction.kind === 'initialize') {
      void run(() => window.skillhub.initialize({ agents: transaction.agents, dryRun: true }),
        plan => setTransaction({ ...transaction, plan }));
    } else if (transaction.kind === 'restore') {
      void run(() => window.skillhub.restore({ ...transaction.options, dryRun: true }),
        plan => setTransaction({ ...transaction, plan }));
    }
  }
  function confirmTransaction() {
    if (disabled || !transaction?.plan) return;
    const completed = () => { setTransaction(null); setNotice('operationComplete'); };
    const scanned = (result: RestorePlan | ImportPlan) => {
      setTransaction(null);
      if (result.applied) completed();
      else setError(result.policyFailed ? t.policyBlocked : t.scanIncomplete);
    };
    switch (transaction.kind) {
      case 'initialize':
        void run(() => window.skillhub.initialize({ agents: transaction.agents, dryRun: false }), completed, true); break;
      case 'restore':
        if (planState(transaction.plan) === 'pass') void run(() => window.skillhub.restore({ ...transaction.options, dryRun: false }), scanned, true); break;
      case 'import':
        if (planState(transaction.plan) === 'pass') void run(() => window.skillhub.importVercelLock({ file: transaction.file, dryRun: false }), scanned, true); break;
      case 'bundle':
        if (planState(transaction.plan) === 'pass') {
          void run(() => window.skillhub.importBundle({
            file: transaction.file,
            applyBundlePolicy: transaction.applyBundlePolicy,
            adopt: transaction.adopt,
            approve: transaction.plan.approvalToken,
            dryRun: false,
          }), result => {
            setTransaction(null);
            if (result.applied) completed();
            else setError(result.policyViolations.join('; ') || (result.policyFailed ? t.policyBlocked : t.scanIncomplete));
          }, true);
        }
        break;
      case 'uninstall':
        void run(() => window.skillhub.removeSkill({ name: transaction.name, dryRun: false }), completed, true); break;
    }
  }

  return <div className="library-panes projects-panes">
    <aside className="library-list" aria-label={t.projects}>
      <header className="pane-header"><h1>{t.projects}</h1></header>
      <div className="project-list-tools"><button disabled={busy} onClick={chooseProject}>＋ {t.selectProject}</button>
        <p className="meta muted">{t.removeProjectNote}</p></div>
      <div className="skill-list">
        {!preferences.projects.length && <p className="pane-message muted">{t.noProjects}</p>}
        {preferences.projects.map(project => {
          const active = preferences.activeProjectPath === project;
          return <div className={'project-list-row' + (active ? ' active-project' : '')} key={project}>
            <button className="project-switch" title={project} disabled={busy || (active && preferences.scope === 'project')}
              onClick={() => change(() => window.skillhub.switchProject({ path: project }))}>
              <strong>{project.split(/[\\/]/).filter(Boolean).at(-1) ?? project}</strong>
              <span className="mono meta muted">{project}</span>{active && <span className="chip status-tracked">● {t.activeProject}</span>}
            </button>
            <button disabled={busy} title={t.removeProjectNote} onClick={() => change(() => window.skillhub.removeProject({ path: project }))}>{t.removeFromList}</button>
          </div>;
        })}
      </div>
    </aside>
    <main className="detail project-overview" aria-label={t.workspaceOverview}>
      <header className="pane-header library-header"><div><h1>{t.workspaceOverview}</h1><p className="muted meta">{preferences.scope === 'user' ? t.userScope : t.projectScope}</p></div>
        <button disabled={busy || loading || !available} title={t.refresh} aria-label={t.refresh} onClick={() => { setError(null); invalidateInstall(); refresh(); }}>↻</button></header>
      <div className="detail-body" aria-busy={busy || (available && loading)}>
        {busy && <p className="pane-message muted" role="status">{t.working}</p>}
        {summary?.pendingRecovery && <div className="workspace-banner" role="alert"><strong>⚠ {t.recovery}</strong>
          <button disabled={busy || loading} onClick={() => void run(() => window.skillhub.recover(), () => setNotice('operationComplete'), true)}>{t.recover}</button></div>}
        {error && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong><span>{error}</span></div>}
        {notice && <p className="pane-message muted" role="status">{t[notice]}</p>}
        {!available ? <p className="pane-message muted">{t.noProject}</p> : !summary ? <p className="pane-message muted">{loading ? t.loading : t.unavailable}</p> : <>
          <section className="inspector-section project-plan">
            <dl className="metadata-grid"><dt>{t.rootPath}</dt><dd><CopyValue value={summary.root} t={t} /></dd>
              <dt>{t.status}</dt><dd><span className="chip">{summary.initialized ? t.initialized : t.notInitialized}</span></dd></dl>
            <div className="workspace-counts">{([[t.lockedSkills, summary.lock.skills.length], [t.deployed, summary.deployments.length], [t.history, summary.historyCount]] as const).map(([label, count]) =>
              <div key={label}><strong className="mono">{count}</strong><span>{label}</span></div>)}</div>
            {summary.warnings.length > 0 && <div className="notice"><strong>{t.warnings}</strong><ul>{summary.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
            {bundleExported && <div className="coverage-banner risk-pass">
              <strong>{t.bundleExportedTitle}</strong> <span className="mono">{bundleExported.skills.length}</span> {t.skillGroups} ({bundleExported.bytes} {t.bytes})
              <div style={{ marginTop: 4 }}><CopyValue value={bundleExported.outputPath} t={t} /></div>
              {bundleExported.skills.some(s => s.secretFindingsCount > 0) && <p className="notice" style={{ marginTop: 6 }}>{t.bundleSecretWarning}</p>}
            </div>}
            <div className="project-actions">
              <button disabled={disabled || summary.initialized} onClick={() => setTransaction({ kind: 'initialize', agents: summary.manifest.agents })}>{t.initialize}</button>
              <button disabled={busy || loading} onClick={() => { setVerify(null); void run(() => window.skillhub.verify({ failOn, frozen: frozenVerify }), setVerify); }}>{t.verify}</button>
              <label className="check-label"><input type="checkbox" disabled={busy || loading} checked={frozenVerify} onChange={event => { setFrozenVerify(event.target.checked); setVerify(null); }} />{t.frozenVerify}</label>
              <button disabled={disabled || !summary.initialized} onClick={() => setTransaction({ kind: 'restore', options: { offline: false, adopt: false } })}>{t.restore}</button>
              <button disabled={disabled} onClick={() => setBatchAdoptOpen(true)}>{t.batchAdoptOpenBtn}</button>
              <button disabled={disabled || !summary.lock.skills.length} onClick={() => {
                setBundleExported(null);
                void run(() => window.skillhub.exportBundle({}), res => { setBundleExported(res); setNotice('operationComplete'); });
              }}>{t.bundleExportBtn}</button>
              <button disabled={disabled} onClick={() => void run(async () => {
                const selected = await window.skillhub.chooseFile({ purpose: 'bundle' });
                if (!selected.ok || !selected.data) return selected.ok ? { ok: true, data: null } as const : selected;
                const result = await window.skillhub.inspectBundle({ file: selected.data });
                return result.ok
                  ? { ok: true, data: { kind: 'bundle', file: selected.data, applyBundlePolicy: false, adopt: false, plan: result.data } as const } as const
                  : result;
              }, result => { if (result) setTransaction(result); })}>{t.bundleImportBtn}</button>
              <button disabled={disabled || preferences.scope !== 'project'} title={preferences.scope === 'user' ? t.importProjectOnly : undefined}
                onClick={() => void run(async () => {
                  const selected = await window.skillhub.chooseFile({ purpose: 'lock' });
                  if (!selected.ok || !selected.data) return selected.ok ? { ok: true, data: null } as const : selected;
                  const result = await window.skillhub.importVercelLock({ file: selected.data, dryRun: true });
                  return result.ok ? { ok: true, data: { kind: 'import', file: selected.data, plan: result.data } as const } as const : result;
                }, result => { if (result) setTransaction(result); })}>{t.importLock}</button>
            </div>
            <ScanPolicy failOn={failOn} setFailOn={value => { setFailOn(value); setVerify(null); }} t={t} disabled={busy || loading} />
            <div className="project-actions"><strong>{t.verify}</strong><StateBadge state={verifyState(verify)} t={t} /></div>
            {verify && <><p className="meta muted">{t.checkedSkills} <span className="mono">{verify.checked}</span> · {t.scanner} {verify.scannerVersion}</p>
              {verify.issues.length > 0 && <div className="notice"><strong>{t.issues}</strong><ul>{verify.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></div>}
              {verify.policyViolations.length > 0 && <div className="notice"><strong>{t.policyViolations}</strong><ul>{verify.policyViolations.map((v, index) => <li key={index}>{v}</li>)}</ul></div>}
              <Findings findings={verify.findings} t={t} /></>}
          </section>
          <section className="inspector-section">
            <div className="section-heading"><h2>{t.lockedSkills}</h2><span className="mono muted">{summary.lock.skills.length}</span></div>
            <div className="location-list">{!summary.lock.skills.length && <p className="muted">{t.noLockedSkills}</p>}
              {summary.lock.skills.map(skill => <div className="location" key={skill.name}>
                <div className="location-heading"><strong>{skill.name}</strong>{skill.enabled === false && <span className="chip">{t.disabled}</span>}
                  <div className="project-actions">
                    <button disabled={disabled} onClick={() => void run(() => window.skillhub.setSkillEnabled({ name: skill.name, enabled: skill.enabled === false, offline: true, dryRun: false }), () => setNotice('operationComplete'), true)}>
                      {skill.enabled === false ? t.enableSkill : t.disableSkill}
                    </button>
                    <button className="uninstall-button" disabled={disabled}
                      onClick={() => void run(() => window.skillhub.removeSkill({ name: skill.name, dryRun: true }),
                        plan => setTransaction({ kind: 'uninstall', name: skill.name, plan }))}>{t.uninstall}</button>
                  </div>
                </div>
                <div className="project-actions"><span className="chip">{t[skill.source.kind]}</span>
                  <CopyValue value={skill.source.kind === 'github' ? skill.source.repo : skill.source.path} t={t} /></div>
                <div className="chips">{skill.agents.map(agent => <span key={agent} className="chip agent-chip">{agent}</span>)}</div>
                <div className="meta muted">{t.digest} <CopyValue value={skill.digest} display={middleEllipsis(skill.digest, 20)} t={t} /></div>
              </div>)}
            </div>
          </section>
          <InstallWizard summary={summary} prefs={preferences} state={install} setState={setInstall} t={t} disabled={disabled}
            preview={previewInstall} apply={applyInstall} choose={() => void run(() => window.skillhub.chooseDirectory({ purpose: 'source' }),
              folder => { if (folder) setInstall(state => editInstall(state, { folder })); })} />
          {summary.initialized && <ProjectGovernance key={revision} summary={summary} t={t} disabled={disabled}
            onChanged={() => { setNotice('operationComplete'); refresh(); }} onError={msg => setError(msg)} />}
        </>}
      </div>
      {transaction && <Confirmation title={transaction.kind === 'import' ? t.importLock : transaction.kind === 'bundle' ? t.bundleImportBtn : t[transaction.kind]} busy={busy} close={() => setTransaction(null)} t={t}>
        {transaction.kind === 'initialize' && <>
          <AgentChecks label={t.defaultAgents} selected={transaction.agents} change={value => setTransaction({ ...transaction, agents: value, plan: undefined })} t={t} disabled={busy} />
          {transaction.plan && <div className="project-plan"><p>{t.initializePreview}</p><div className="chips">{transaction.plan.manifest.agents.map(agent => <span className="chip" key={agent}>{agent}</span>)}</div></div>}
        </>}
        {transaction.kind === 'restore' && <>
          <OptionChecks options={transaction.options} change={patch => setTransaction({ ...transaction, options: { ...transaction.options, ...patch }, plan: undefined })} t={t} disabled={busy} />
          {transaction.plan && <ScanPlan plan={transaction.plan} findings={transaction.plan.findings.flatMap(entry => entry.findings.map(finding => ({ ...finding, name: entry.name })))} t={t} />}
        </>}
        {transaction.kind === 'import' && <><CopyValue value={transaction.file} t={t} /><ScanPlan plan={transaction.plan}
          findings={transaction.plan.imported.flatMap(entry => entry.report.findings.map(finding => ({ ...finding, name: entry.skill.name })))} t={t} /></>}
        {transaction.kind === 'bundle' && <div className="project-plan">
          <CopyValue value={transaction.file} t={t} />
          <div className="chips">
            {transaction.plan.skills.map(entry => <span key={entry.skill.name} className="chip">
              {entry.skill.name} · {entry.originKind}{entry.skill.enabled === false ? ` · ${t.disabled}` : ''}
            </span>)}
          </div>
          {transaction.plan.conflicts.length > 0 && <div className="notice">
            <strong>{t.conflict}</strong>
            <ul>{transaction.plan.conflicts.map(msg => <li key={msg}>{msg}</li>)}</ul>
          </div>}
          {transaction.plan.bundlePolicy && !transaction.plan.existingPolicy && <label className="check-label">
            <input type="checkbox" disabled={busy} checked={transaction.applyBundlePolicy}
              onChange={event => {
                const applyBundlePolicy = event.target.checked;
                void run(() => window.skillhub.inspectBundle({ file: transaction.file, applyBundlePolicy, adopt: transaction.adopt }),
                  plan => setTransaction({ ...transaction, applyBundlePolicy, plan }));
              }} />{t.bundleApplyPolicy}
          </label>}
          <label className="check-label" title={t.adoptHelp}>
            <input type="checkbox" disabled={busy} checked={transaction.adopt}
              onChange={event => {
                const adopt = event.target.checked;
                void run(() => window.skillhub.inspectBundle({ file: transaction.file, applyBundlePolicy: transaction.applyBundlePolicy, adopt }),
                  plan => setTransaction({ ...transaction, adopt, plan }));
              }} />{t.adoptExisting}
          </label>
          <div className="review-token"><span className="meta muted">{t.approvalToken}</span>
            <CopyValue value={transaction.plan.approvalToken} display={middleEllipsis(transaction.plan.approvalToken, 24)} t={t} /></div>
          {transaction.plan.policyViolations.length > 0 && <div className="workspace-banner" role="alert">
            <strong>{t.policyBlocked}</strong>
            <ul>{transaction.plan.policyViolations.map(v => <li key={v}>{v}</li>)}</ul>
          </div>}
          <ScanPlan plan={transaction.plan}
            findings={transaction.plan.skills.flatMap(entry => entry.findings.map(finding => ({ ...finding, name: entry.skill.name })))} t={t} />
        </div>}
        {transaction.kind === 'uninstall' && <><p>{t.uninstallConfirm} <strong>{transaction.name}</strong></p><Changes changes={transaction.plan.changes} t={t} /></>}
        {busy && <p className="muted" role="status">{t.working}</p>}
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button disabled={busy} onClick={() => setTransaction(null)}>{t.cancel}</button>
          {(transaction.kind === 'initialize' || transaction.kind === 'restore') && <button disabled={disabled || (transaction.kind === 'initialize' && !transaction.agents.length)} onClick={previewTransaction}>{t.previewPlan}</button>}
          {transaction.plan && <button className="primary" disabled={disabled || ('coverageComplete' in transaction.plan && planState(transaction.plan) !== 'pass')}
            onClick={confirmTransaction}>{t.confirmApply}</button>}
        </div>
      </Confirmation>}
      <BatchAdoptModal open={batchAdoptOpen} onClose={() => setBatchAdoptOpen(false)}
        onAdopted={() => { setNotice('operationComplete'); refresh(); }}
        t={t} defaultEngine={preferences.scannerEngine} defaultFailOn={preferences.defaultFailOn} />
    </main>
  </div>;
}
