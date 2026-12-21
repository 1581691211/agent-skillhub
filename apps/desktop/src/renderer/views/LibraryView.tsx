import { useEffect, useMemo, useState } from 'react';
import type { Messages } from '../i18n.js';
import { BatchAdoptModal } from '../components/BatchAdoptModal.js';
import { SkillDetail } from './SkillDetail.js';
import { filterSkills, groupSkills, statuses, type Inventory, type ProjectSummary, type Status } from './libraryModel.js';

const PAGE_SIZE = 50;

export function LibraryView({ available, t }: { available: boolean; t: Messages }) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [error, setError] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [agent, setAgent] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchNotice, setBatchNotice] = useState<number | null>(null);

  useEffect(() => {
    if (!available) return;
    let active = true;
    setLoading(true);
    setError([]);
    const list = Promise.resolve().then(() => window.skillhub.listSkills({ details: true }));
    const project = Promise.resolve().then(() => window.skillhub.projectSummary());
    void Promise.allSettled([list, project] as const).then(([listResult, summaryResult]) => {
      if (!active) return;
      const errors: string[] = [];
      if (listResult.status === 'fulfilled' && listResult.value.ok) {
        const next = listResult.value.data;
        setInventory(next);
        setSelected(previous => previous && next.items.some(item => item.name === previous) ? previous : null);
      } else if (listResult.status === 'rejected') errors.push(String(listResult.reason));
      else if (!listResult.value.ok) errors.push(listResult.value.error.message);
      if (summaryResult.status === 'fulfilled' && summaryResult.value.ok) setSummary(summaryResult.value.data);
      else if (summaryResult.status === 'rejected') errors.push(String(summaryResult.reason));
      else if (!summaryResult.value.ok) errors.push(summaryResult.value.error.message);
      setError(errors);
      setLoading(false);
    });
    return () => { active = false; };
  }, [available, revision]);

  const groups = useMemo(() => groupSkills(inventory?.items ?? []), [inventory]);
  const agents = useMemo(() => [...new Set(groups.flatMap(group => group.agents))].sort(), [groups]);
  const filtered = useMemo(() => filterSkills(groups, { query, status, agent }), [groups, query, status, agent]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const warnings = [...new Set([...(inventory?.warnings ?? []), ...(summary?.warnings ?? [])])];
  const pending = inventory?.pendingRecovery || summary?.pendingRecovery;
  const lockedNames = useMemo(() => new Set(summary?.lock.skills.map(skill => skill.name) ?? []), [summary]);
  const untrackedAdoptableCount = useMemo(
    () => groups.filter(group => !lockedNames.has(group.name) && group.statuses.includes('untracked')).length,
    [groups, lockedNames],
  );
  const refresh = () => setRevision(value => value + 1);

  return <div className="library-workspace">
    {(pending || warnings.length > 0) && <div className="workspace-banner" role="alert">
      {pending && <strong><span aria-hidden="true">⚠</span> {t.recovery}</strong>}
      {warnings.length > 0 && <div><strong>{t.warnings}</strong><ul>{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></div>}
    </div>}
    {batchNotice !== null && <div className="coverage-banner risk-pass discover-success" role="status">
      <span><strong>{t.batchAdoptSuccess}</strong> <span className="mono">{batchNotice}</span> {t.skillGroups}</span>
      <button onClick={() => setBatchNotice(null)}>✕</button>
    </div>}
    {available && untrackedAdoptableCount > 0 && <div className="batch-adopt-banner">
      <span>{t.batchAdoptPromptPrefix} <strong className="mono">{untrackedAdoptableCount}</strong> {t.batchAdoptPromptSuffix}</span>
      <button className="primary" disabled={loading || pending} onClick={() => { setBatchNotice(null); setBatchOpen(true); }}>
        {t.batchAdoptOpenBtn}
      </button>
    </div>}
    <div className="library-panes">
      <main className="library-list" aria-label={t.library}>
        <header className="pane-header library-header"><div><h1>{t.library}</h1><div className="meta muted"><span className="mono">{groups.length}</span> {t.skillGroups} · <span className="mono">{inventory?.items.length ?? 0}</span> {t.locations}</div></div>
          <button className="icon-button" title={t.refresh} aria-label={t.refresh} disabled={!available || loading} onClick={refresh}>↻</button>
        </header>
        <div className="library-filters">
          <label className="search-box"><span aria-hidden="true">⌕</span><input type="search" aria-label={t.search} placeholder={t.search} value={query}
            onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
          <div className="filter-row">
            <select aria-label={t.status} value={status} onChange={event => { setStatus(event.target.value as Status | ''); setPage(0); }}>
              <option value="">{t.allStatuses}</option>{statuses.map(value => <option key={value} value={value}>{t[value]}</option>)}
            </select>
            <select aria-label={t.agent} value={agent} onChange={event => { setAgent(event.target.value); setPage(0); }}>
              <option value="">{t.allAgents}</option>{agents.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
        </div>
        {error.length > 0 && <div className="pane-message notice" role="alert"><strong>{t.loadError}</strong>
          {error.map((message, index) => <p key={index}>{message}</p>)}<button onClick={refresh}>{t.retry}</button>
        </div>}
        {inventory && !inventory.initialized && <div className="meta muted list-note">{t.notInitialized}</div>}
        <div className="skill-list" aria-busy={loading}>
          {!available ? <p className="pane-message muted">{t.noProject}</p> : loading && !inventory ? <p className="pane-message muted" role="status">{t.loading}</p>
            : !visible.length ? <p className="pane-message muted">{groups.length ? t.empty : t.noSkills}</p>
              : visible.map(group => <button className="skill-row" key={group.name} aria-pressed={selected === group.name} onClick={() => setSelected(group.name)}>
                <div className="skill-title"><span className="skill-symbol" aria-hidden="true">▧</span><strong title={group.name}>{group.name}</strong><span className="mono meta muted">{group.items.length}</span></div>
                {group.description && <p className="skill-description">{group.description}</p>}
                <div className="chips">{[...new Set([...group.items.map(item => item.agent), ...group.agents])].slice(0, 4).map(value => <span className="chip agent-chip" key={value}>{value}</span>)}
                  {group.agents.length > 4 && <span className="chip mono" title={group.agents.join(', ')}>+{group.agents.length - 4}</span>}</div>
                <div className="chips">{group.statuses.map(value => <span key={value} className={'status-badge status-' + value}><span aria-hidden="true">●</span> {t[value]}</span>)}
                  {group.shared && <span className="chip">{t.shared}</span>}{group.legacy && <span className="chip">{t.legacy}</span>}
                  {group.conflict && <span className="chip conflict">{t.conflict}</span>}
                </div>
              </button>)}
        </div>
        {pageCount > 1 && <div className="pagination">
          <button disabled={currentPage === 0} aria-label={t.previous} onClick={() => setPage(currentPage - 1)}>‹</button>
          <span className="mono">{currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, filtered.length)} / {filtered.length}</span>
          <button disabled={currentPage + 1 >= pageCount} aria-label={t.next} onClick={() => setPage(currentPage + 1)}>›</button>
        </div>}
      </main>
      <SkillDetail key={selected ?? ''} name={selected} revision={revision} t={t} onMutated={refresh} />
    </div>
    <BatchAdoptModal open={batchOpen} onClose={() => setBatchOpen(false)}
      onAdopted={(count) => { setBatchNotice(count); refresh(); }} t={t} />
  </div>;
}
