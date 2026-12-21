import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AgentId, BatchAdoptResult, ScanAdoptCandidatesResult } from '@skillhub/core';
import type { Preferences } from '../../backend/preferences.js';
import type { Messages } from '../i18n.js';
import { CopyValue, middleEllipsis } from './CopyValue.js';
import { agents, engines, thresholds, type CheckState } from '../views/projectsModel.js';
import {
  batchCheckState, batchPlanKey, buildBatchSelections, canCommitBatch, initBatchChoices,
  type BatchChoices,
} from './batchAdoptModel.js';

function StateBadge({ state, t }: { state: CheckState; t: Messages }) {
  return <span className={'risk-badge risk-' + state}>
    <span aria-hidden="true">{state === 'pass' ? '✓' : state === 'fail' ? '!' : '?'}</span> {t[state]}
  </span>;
}

export function BatchAdoptModal({ open, onClose, onAdopted, t, defaultEngine = 'builtin', defaultFailOn = 'high' }: {
  open: boolean;
  onClose: () => void;
  onAdopted: (count: number) => void;
  t: Messages;
  defaultEngine?: Preferences['scannerEngine'];
  defaultFailOn?: Preferences['defaultFailOn'];
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const [scan, setScan] = useState<ScanAdoptCandidatesResult | null>(null);
  const [choices, setChoices] = useState<BatchChoices>({});
  const [engine, setEngine] = useState<Preferences['scannerEngine']>(defaultEngine);
  const [failOn, setFailOn] = useState<Preferences['defaultFailOn']>(defaultFailOn);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; result: BatchAdoptResult } | null>(null);

  useEffect(() => {
    setEngine(defaultEngine);
    setFailOn(defaultFailOn);
  }, [defaultEngine, defaultFailOn]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  async function loadScan() {
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await window.skillhub.scanAdoptCandidates();
      if (res.ok) {
        setScan(res.data);
        setChoices(initBatchChoices(res.data));
      } else {
        setError(res.error.message);
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) void loadScan();
  }, [open]);

  const selections = useMemo(() => buildBatchSelections(scan, choices), [scan, choices]);
  const currentKey = useMemo(() => batchPlanKey(selections, engine, failOn), [selections, engine, failOn]);
  const previewStale = Boolean(preview && preview.key !== currentKey);
  const commitAllowed = canCommitBatch(preview, currentKey);
  const working = loading || submitting;

  function selectAllReady() {
    if (!scan) return;
    setChoices(prev => {
      const next: BatchChoices = { ...prev };
      for (const group of scan.groups) {
        if (group.alreadyLocked) continue;
        if (!group.conflict && group.variants[0]) {
          next[group.name] = {
            selected: true,
            variantDigest: group.variants[0].digest,
            agents: prev[group.name]?.agents.length ? prev[group.name]!.agents : [...group.variants[0].defaultTargetAgents],
          };
        }
      }
      return next;
    });
  }

  function clearAll() {
    setChoices(prev => {
      const next: BatchChoices = {};
      for (const [name, choice] of Object.entries(prev)) {
        next[name] = { ...choice, selected: false };
      }
      return next;
    });
  }

  function pickVariant(name: string, digest: string, defaultAgents: AgentId[]) {
    setChoices(prev => ({
      ...prev,
      [name]: {
        selected: true,
        variantDigest: digest,
        agents: [...defaultAgents],
      },
    }));
  }

  function toggleGroup(name: string, checked: boolean) {
    setChoices(prev => {
      const current = prev[name];
      if (!current) return prev;
      return { ...prev, [name]: { ...current, selected: checked } };
    });
  }

  function toggleTargetAgent(name: string, agent: AgentId, checked: boolean) {
    setChoices(prev => {
      const current = prev[name];
      if (!current) return prev;
      const nextAgents = checked
        ? [...new Set([...current.agents, agent])]
        : current.agents.filter(item => item !== agent);
      if (!nextAgents.length) return prev;
      return { ...prev, [name]: { ...current, agents: nextAgents } };
    });
  }

  async function runPreview() {
    if (!selections.length) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await window.skillhub.adoptBatch({
        selections,
        engine,
        failOn,
        dryRun: true,
      });
      if (res.ok) {
        setPreview({ key: currentKey, result: res.data });
        requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
      }
      else setError(res.error.message);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSubmitting(false);
    }
  }

  async function runCommit() {
    if (!commitAllowed || !preview) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await window.skillhub.adoptBatch({
        selections,
        engine,
        failOn,
        approve: preview.result.approvalToken,
        dryRun: false,
      });
      if (res.ok && res.data.applied) {
        onAdopted(res.data.adopted.length);
        onClose();
      } else if (res.ok) {
        setError(res.data.policyViolations.join('; ') || t.policyBlocked);
      } else {
        setError(res.error.message);
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSubmitting(false);
    }
  }

  const adoptableGroups = scan?.groups.filter(group => !group.alreadyLocked) ?? [];

  return <dialog ref={dialogRef} className="link-dialog batch-adopt-dialog" aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); if (!working) onClose(); }}>
    <div className="section-heading">
      <div>
        <h2 id={headingId}>{t.batchAdoptTitle}</h2>
        <p className="meta muted">{t.batchAdoptSafetyNote}</p>
      </div>
      <button className="icon-button" disabled={working} aria-label={t.cancel} onClick={onClose}>✕</button>
    </div>

    {error && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong><span>{error}</span></div>}
    {loading && <p className="pane-message muted" role="status">{t.loading}</p>}

    {!loading && scan && <div className="batch-adopt-body">
      <div className="workspace-counts batch-adopt-counts">
        <div><strong className="mono">{scan.summary.totalGroups}</strong><span>{t.batchAdoptFound}</span></div>
        <div><strong className="mono">{scan.summary.readyGroups}</strong><span>{t.batchAdoptReady}</span></div>
        <div><strong className="mono">{scan.summary.conflictGroups}</strong><span>{t.batchAdoptConflicts}</span></div>
        <div><strong className="mono">{scan.summary.externalLinkCount + scan.summary.invalidCount}</strong><span>{t.batchAdoptSkipped}</span></div>
      </div>

      {scan.pendingRecovery && <div className="workspace-banner" role="alert"><strong>⚠ {t.recovery}</strong></div>}

      <div className="batch-adopt-toolbar">
        <div className="project-actions">
          <button disabled={working || !adoptableGroups.length} onClick={selectAllReady}>{t.batchAdoptSelectReady}</button>
          <button disabled={working || !selections.length} onClick={clearAll}>{t.batchAdoptClearSelection}</button>
          <button disabled={working} onClick={() => void loadScan()}>↻ {t.refresh}</button>
          <span className="meta muted">{t.batchAdoptSelectedCount} <strong className="mono">{selections.length}</strong></span>
        </div>
        <div className="project-actions">
          <label className="meta muted">{t.scannerEngine}{' '}
            <select disabled={working} value={engine} onChange={event => setEngine(event.target.value as Preferences['scannerEngine'])}>
              {engines.map(value => <option key={value} value={value}>{t[value]}</option>)}
            </select>
          </label>
          <label className="meta muted">{t.failOn}{' '}
            <select disabled={working} value={failOn} onChange={event => setFailOn(event.target.value as Preferences['defaultFailOn'])}>
              {thresholds.map(value => <option key={value} value={value}>{t[value]}</option>)}
            </select>
          </label>
        </div>
      </div>

      {!adoptableGroups.length ? <p className="pane-message muted">{t.batchAdoptEmpty}</p> : <div className="batch-adopt-list">
        {adoptableGroups.map(group => {
          const choice = choices[group.name];
          const canCheck = Boolean(choice?.variantDigest);
          return <div key={group.name} className={'location batch-adopt-row' + (group.conflict ? ' conflict-row' : '')}>
            <div className="location-heading">
              <label className="check-label">
                <input type="checkbox" disabled={working || !canCheck}
                  checked={Boolean(choice?.selected && canCheck)}
                  onChange={event => toggleGroup(group.name, event.target.checked)} />
                <strong>{group.name}</strong>
              </label>
              {group.conflict && <span className="chip conflict">{t.conflict} · {group.variants.length}</span>}
              {!group.conflict && group.variants[0] && <>
                <span className="chip mono">{middleEllipsis(group.variants[0].digest, 18)}</span>
                <span className="chip">{group.variants[0].filesCount} {t.files}</span>
                {group.variants[0].findingsCount > 0 && <span className="risk-badge risk-medium">{group.variants[0].findingsCount} {t.findings}</span>}
              </>}
            </div>

            {group.description && <p className="meta muted">{group.description}</p>}

            {group.conflict ? <div className="batch-conflict-variants">
              <p className="meta muted">{t.batchAdoptChooseConflict}</p>
              {group.variants.map((variant, index) => <label key={variant.digest} className="batch-variant-option">
                <input type="radio" name={`variant-${group.name}`} disabled={working}
                  checked={choice?.variantDigest === variant.digest}
                  onChange={() => pickVariant(group.name, variant.digest, variant.defaultTargetAgents)} />
                <div className="batch-variant-meta">
                  <div className="chips">
                    <strong>{variant.primaryAgent}</strong>
                    {variant.primaryLegacy && <span className="chip">{t.legacy}</span>}
                    <span className="chip mono">{middleEllipsis(variant.digest, 18)}</span>
                    <span className="chip">{variant.filesCount} {t.files}</span>
                    {variant.diffFromFirst && <span className="chip conflict mono">
                      +{variant.diffFromFirst.added} ~{variant.diffFromFirst.modified} -{variant.diffFromFirst.deleted}
                    </span>}
                    {index === 0 && <span className="chip">{t.baseline}</span>}
                  </div>
                  <div className="meta mono muted">{middleEllipsis(variant.primaryPath, 68)}</div>
                </div>
              </label>)}
            </div> : group.variants[0] && <div className="meta muted">
              {group.variants[0].locations.map(loc => `${loc.agent}${loc.legacy ? ` (${t.legacy})` : ''}: ${loc.path}`).join(' · ')}
            </div>}

            {choice?.selected && choice.variantDigest && <div className="batch-agent-targets">
              <span className="meta muted">{t.targetAgents}:</span>
              {agents.map(agent => <label key={agent} className="check-label meta">
                <input type="checkbox" disabled={working} checked={choice.agents.includes(agent)}
                  onChange={event => toggleTargetAgent(group.name, agent, event.target.checked)} />
                {agent}
              </label>)}
            </div>}
          </div>;
        })}
      </div>}

      {scan.skipped.length > 0 && <details className="discover-options">
        <summary>{t.batchAdoptSkippedDetails} ({scan.skipped.length})</summary>
        <ul className="meta muted" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
          {scan.skipped.map((item, index) => <li key={index} className="mono">
            {item.name} [{item.agent} · {item.status}] — {item.issue ?? item.path}
          </li>)}
        </ul>
      </details>}

      {preview && <div ref={previewRef} className="project-plan batch-adopt-preview">
        <div className="section-heading">
          <h3>{t.plannedChanges} <span className="mono muted">{preview.result.changes.length}</span></h3>
          <StateBadge state={batchCheckState(preview.result)} t={t} />
        </div>
        <div className={'coverage-banner risk-' + (preview.result.coverageComplete ? 'pass' : 'unknown')}>
          <span aria-hidden="true">{preview.result.coverageComplete ? '✓' : '?'}</span>{' '}
          {preview.result.coverageComplete ? t.coverageComplete : t.scanIncomplete}
        </div>
        {previewStale && <div className="notice">{t.discoverTokenStale}</div>}
        {preview.result.policyFailed && <div className="workspace-banner" role="alert">
          <strong>{t.policyBlocked}</strong>
          <ul>
            {preview.result.policyViolations.map(item => <li key={item}>{item}</li>)}
            {preview.result.adopted.flatMap(member => member.findings.map((finding, idx) =>
              <li key={`${member.skill.name}-${idx}`} className="mono">
                [{member.skill.name}] {t[finding.severity]} · {finding.rule}: {finding.message}
              </li>))}
          </ul>
        </div>}
        <div className="review-token">
          <span className="meta muted">{t.approvalToken}</span>
          <CopyValue value={preview.result.approvalToken} display={middleEllipsis(preview.result.approvalToken, 24)} t={t} />
        </div>
        {preview.result.changes.length > 0 && <div className="location-list">
          {preview.result.changes.map((change, index) => <div key={index} className="location">
            <div className="location-heading">
              <strong>{change.name}</strong>
              <span className={'chip change-' + change.action}>{t[change.action]}</span>
              {change.requestedAgents.map(agent => <span key={agent} className="chip agent-chip">{agent}</span>)}
            </div>
            <div className="meta mono muted">{change.path}</div>
          </div>)}
        </div>}
      </div>}

      <div className="batch-adopt-footer">
        <span className="meta muted">
          {!selections.length
            ? t.batchAdoptNeedSelection
            : !preview || previewStale
              ? t.batchAdoptNeedPreview
              : !preview.result.coverageComplete
                ? t.scanIncomplete
                : preview.result.policyFailed
                  ? t.batchAdoptBlockedHint
                  : t.batchAdoptReadyToCommit}
        </span>
        <div className="dialog-actions">
          <button disabled={working} onClick={onClose}>{t.cancel}</button>
          <button className={!commitAllowed ? 'primary' : undefined}
            disabled={working || !selections.length || scan.pendingRecovery}
            onClick={() => void runPreview()}>
            {submitting ? t.working : t.previewPlan}
          </button>
          <button className={commitAllowed ? 'primary' : undefined}
            disabled={working || !commitAllowed || scan.pendingRecovery}
            onClick={() => void runCommit()}>
            {submitting ? t.working : t.batchAdoptConfirmBtn}
          </button>
        </div>
      </div>
    </div>}
  </dialog>;
}
