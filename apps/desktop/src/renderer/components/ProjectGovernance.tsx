import { useState } from 'react';
import type { Policy, RiskThreshold } from '@skillhub/core';
import type { Messages } from '../i18n.js';
import type { ProjectSummary } from '../views/libraryModel.js';
import { thresholds } from '../views/projectsModel.js';

export function ProjectGovernance({ summary, t, disabled, onChanged, onError }: {
  summary: ProjectSummary; t: Messages; disabled: boolean; onChanged: () => void; onError: (message: string) => void;
}) {
  const presets = Object.entries(summary.manifest.presets ?? {}).sort(([a], [b]) => a.localeCompare(b, 'en'));
  const lockedNames = summary.lock.skills.map(skill => skill.name);
  const [presetName, setPresetName] = useState('');
  const [presetSkills, setPresetSkills] = useState<string[]>(() => summary.lock.skills.filter(s => s.enabled !== false).map(s => s.name));

  const currentPolicy = summary.manifest.policy ?? {};
  const [maxSeverity, setMaxSeverity] = useState<RiskThreshold>(currentPolicy.maxSeverity ?? 'none');
  const [allowGithub, setAllowGithub] = useState(!currentPolicy.allowedSources || currentPolicy.allowedSources.includes('github'));
  const [allowLocal, setAllowLocal] = useState(!currentPolicy.allowedSources || currentPolicy.allowedSources.includes('local'));
  const [allowedRepos, setAllowedRepos] = useState((currentPolicy.allowedRepos ?? []).join(', '));
  const [requireReview, setRequireReview] = useState(Boolean(currentPolicy.requireReview));
  const [requireCompleteAudit, setRequireCompleteAudit] = useState(Boolean(currentPolicy.requireCompleteAudit));
  const [busy, setBusy] = useState(false);

  const locked = disabled || busy || !summary.initialized;

  async function exec<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>) {
    setBusy(true);
    try {
      const result = await fn();
      if (!result.ok) onError(result.error.message);
      else onChanged();
    } catch (cause) { onError(String(cause)); }
    finally { setBusy(false); }
  }

  function handleSavePolicy() {
    const allowedSources: Array<'github' | 'local'> = [];
    if (allowGithub) allowedSources.push('github');
    if (allowLocal) allowedSources.push('local');
    const repos = allowedRepos.split(',').map(item => item.trim()).filter(Boolean);
    const next: Policy = {
      ...(maxSeverity !== 'none' && { maxSeverity }),
      ...(allowedSources.length > 0 && allowedSources.length < 2 && { allowedSources }),
      ...(repos.length > 0 && { allowedRepos: repos }),
      ...(requireReview && { requireReview: true }),
      ...(requireCompleteAudit && { requireCompleteAudit: true }),
    };
    void exec(() => window.skillhub.updatePolicy({ policy: next, dryRun: false }));
  }

  return <>
    <section className="inspector-section">
      <div className="section-heading"><h2>{t.presets}</h2><span className="mono muted">{presets.length}</span></div>
      {!presets.length ? <p className="muted">{t.noPresets}</p> : <div className="location-list">
        {presets.map(([name, skills]) => <div className="location" key={name}>
          <div className="location-heading"><strong>{name}</strong>
            <div className="project-actions">
              <button disabled={locked} onClick={() => void exec(() => window.skillhub.applyPreset({ name, offline: true, dryRun: false }))}>{t.applyPreset}</button>
              <button disabled={locked} onClick={() => void exec(() => window.skillhub.deletePreset({ name, dryRun: false }))}>{t.deletePreset}</button>
            </div>
          </div>
          <div className="chips">{skills.length ? skills.map(s => <span className="chip" key={s}>{s}</span>) : <span className="meta muted">—</span>}</div>
        </div>)}
      </div>}
      {lockedNames.length > 0 && <div className="project-plan">
        <div className="project-fields">
          <label>{t.presetName}<input disabled={locked} value={presetName} placeholder="frontend-kit" onChange={e => setPresetName(e.target.value)} /></label>
        </div>
        <div className="project-actions">
          {lockedNames.map(name => <label className="check-label" key={name}>
            <input type="checkbox" disabled={locked} checked={presetSkills.includes(name)}
              onChange={e => setPresetSkills(prev => e.target.checked ? [...prev, name] : prev.filter(item => item !== name))} />{name}
          </label>)}
        </div>
        <button disabled={locked || !presetName.trim()} onClick={() => {
          const target = presetName.trim();
          setPresetName('');
          void exec(() => window.skillhub.savePreset({ name: target, skills: presetSkills.filter(s => lockedNames.includes(s)), dryRun: false }));
        }}>{t.savePreset}</button>
      </div>}
    </section>

    <section className="inspector-section">
      <div className="section-heading"><h2>{t.repoPolicy}</h2></div>
      <div className="project-fields">
        <label>{t.maxSeverity}<select disabled={locked} value={maxSeverity} onChange={e => setMaxSeverity(e.target.value as RiskThreshold)}>
          {thresholds.map(level => <option key={level} value={level}>{t[level]}</option>)}
        </select></label>
        <label className="wide-field">{t.allowedRepos}<input disabled={locked} value={allowedRepos} placeholder="vercel-labs/*, owner/repo"
          onChange={e => setAllowedRepos(e.target.value)} /></label>
      </div>
      <div className="project-actions">
        <span className="meta muted">{t.allowedSources}:</span>
        <label className="check-label"><input type="checkbox" disabled={locked} checked={allowGithub} onChange={e => setAllowGithub(e.target.checked)} />{t.github}</label>
        <label className="check-label"><input type="checkbox" disabled={locked} checked={allowLocal} onChange={e => setAllowLocal(e.target.checked)} />{t.local}</label>
      </div>
      <div className="project-actions">
        <label className="check-label"><input type="checkbox" disabled={locked} checked={requireReview} onChange={e => setRequireReview(e.target.checked)} />{t.requireReviewPolicy}</label>
        <label className="check-label"><input type="checkbox" disabled={locked} checked={requireCompleteAudit} onChange={e => setRequireCompleteAudit(e.target.checked)} />{t.requireCompleteAuditPolicy}</label>
      </div>
      <div className="project-actions">
        <button className="primary" disabled={locked || (!allowGithub && !allowLocal)} onClick={handleSavePolicy}>{t.savePolicy}</button>
        <button disabled={locked} onClick={() => void exec(() => window.skillhub.updatePolicy({ policy: null, dryRun: false }))}>{t.clearPolicy}</button>
      </div>
    </section>
  </>;
}
