import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  AgentId, CandidateReadyResult, DiscoverCatalogResult, DiscoverCategory,
  DiscoverSearchItem, DiscoverSearchResult,
} from '@skillhub/core';
import type { Preferences } from '../../backend/preferences.js';
import { CopyValue, middleEllipsis } from '../components/CopyValue.js';
import { SafeMarkdown } from '../components/SafeMarkdown.js';
import type { Messages } from '../i18n.js';
import { agents, engines, thresholds, workspaceKey, type CheckState } from './projectsModel.js';
import {
  canInstallCandidate, candidateCheckState, discoverPreviewKey, formatInstallCount,
  formatSearchMeta, initialDiscoverDraft, isCandidateStale, isSelectSkillResult,
  marketCategories, publisherInitial,
  type DiscoverDraft, type DiscoverPreviewRecord,
} from './discoverModel.js';

const categoryCache = new Map<DiscoverCategory, DiscoverCatalogResult>();
const descriptionCache = new Map<string, string>();
const descriptionMisses = new Set<string>();

function StateBadge({ state, t }: { state: CheckState; t: Messages }) {
  return <span className={'risk-badge risk-' + state}>
    <span aria-hidden="true">{state === 'pass' ? '✓' : state === 'fail' ? '!' : '?'}</span> {t[state]}
  </span>;
}

function CandidateFiles({ candidate, t }: { candidate: CandidateReadyResult; t: Messages }) {
  const [selected, setSelected] = useState<string>(() =>
    candidate.files.some(file => file.path === 'SKILL.md') ? 'SKILL.md' : candidate.files[0]?.path ?? '');
  const [raw, setRaw] = useState(false);
  const [loaded, setLoaded] = useState<{ path: string; size: number; binary: boolean; truncated: boolean; content: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const initial = candidate.files.some(file => file.path === 'SKILL.md') ? 'SKILL.md' : candidate.files[0]?.path ?? '';
    setSelected(initial);
    setRaw(false);
    setError(null);
    if (initial === 'SKILL.md' && candidate.skillMarkdown !== null) {
      const entry = candidate.files.find(file => file.path === 'SKILL.md');
      setLoaded({
        path: 'SKILL.md',
        size: entry?.size ?? candidate.skillMarkdown.length,
        binary: false,
        truncated: false,
        content: candidate.skillMarkdown,
      });
    } else {
      setLoaded(null);
    }
  }, [candidate.skill.digest, candidate.files, candidate.skillMarkdown]);

  useEffect(() => {
    if (!selected) return;
    if (selected === 'SKILL.md' && candidate.skillMarkdown !== null) {
      const entry = candidate.files.find(file => file.path === 'SKILL.md');
      setLoaded({
        path: 'SKILL.md',
        size: entry?.size ?? candidate.skillMarkdown.length,
        binary: false,
        truncated: false,
        content: candidate.skillMarkdown,
      });
      setError(null);
      setLoading(false);
      return;
    }
    if (!candidate.staged) {
      setLoaded(null);
      setError(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    void window.skillhub.readCandidateFile({ digest: candidate.skill.digest, filePath: selected }).then(res => {
      if (!active) return;
      if (res.ok) setLoaded(res.data);
      else setError(res.error.message);
    }).catch(cause => { if (active) setError(String(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selected, candidate.skill.digest, candidate.staged, candidate.skillMarkdown, candidate.files]);

  return <section className="inspector-section">
    <div className="section-heading"><h3>{t.files} <span className="mono muted">{candidate.files.length}</span></h3></div>
    <div className="file-workbench">
      <div className="tree-pane">
        <ul className="file-tree">
          {candidate.files.map(file => <li key={file.path}>
            <button title={file.path} aria-pressed={selected === file.path} onClick={() => { setSelected(file.path); setRaw(false); }}>
              <span aria-hidden="true">{file.binary ? '▣' : '▤'}</span>
              <span>{file.path}</span>
            </button>
          </li>)}
        </ul>
      </div>
      <div className="file-viewer">
        <div className="file-toolbar">
          <span className="mono file-name" title={selected || undefined}>{selected || t.selectFile}</span>
          {loaded && !loaded.binary && /\.(?:md|markdown)$/i.test(loaded.path) &&
            <button onClick={() => setRaw(value => !value)}>{raw ? t.preview : t.raw}</button>}
        </div>
        {error ? <div className="pane-message" role="alert"><strong>{t.fileError}</strong><p>{error}</p></div>
          : loading ? <p className="pane-message muted" role="status">{t.loading}</p>
          : !loaded ? <p className="pane-message muted">{t.selectFile}</p>
          : <>
            <div className="file-meta meta muted"><span className="mono">{loaded.size}</span> {t.bytes}</div>
            {loaded.binary && <div className="notice" role="status">{t.binary}</div>}
            {loaded.truncated && <div className="notice" role="status">{t.truncated}</div>}
            {!loaded.binary && loaded.content !== null && (/\.(?:md|markdown)$/i.test(loaded.path) && !raw
              ? <SafeMarkdown key={candidate.skill.digest + ':' + loaded.path} content={loaded.content} t={t} />
              : <pre className="raw-file">{loaded.content}</pre>)}
          </>}
      </div>
    </div>
  </section>;
}

function categoryLabel(category: DiscoverCategory, t: Messages): string {
  const map: Record<DiscoverCategory, string> = {
    featured: t.catFeatured,
    frontend: t.catFrontend,
    review: t.catReview,
    testing: t.catTesting,
    security: t.catSecurity,
    browser: t.catBrowser,
    cloud: t.catCloud,
  };
  return map[category];
}

export function DiscoverView({ preferences, t, busy, setBusy, onOpenLibrary }: {
  preferences: Preferences; t: Messages; busy: boolean; setBusy: (value: boolean) => void; onOpenLibrary: () => void;
}) {
  const ctxKey = workspaceKey(preferences);
  const available = preferences.scope === 'user' || Boolean(preferences.activeProjectPath);
  const [draft, setDraft] = useState<DiscoverDraft>(() => initialDiscoverDraft(preferences));
  const [category, setCategory] = useState<DiscoverCategory>('featured');
  const [catalogResult, setCatalogResult] = useState<DiscoverCatalogResult | null>(() => categoryCache.get('featured') ?? null);
  const [searchResult, setSearchResult] = useState<DiscoverSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [showDirectPanel, setShowDirectPanel] = useState<'none' | 'github' | 'options'>('none');
  const [preview, setPreview] = useState<DiscoverPreviewRecord | null>(null);
  const [lockedNames, setLockedNames] = useState<Set<string>>(() => new Set());
  const [descriptions, setDescriptions] = useState<Record<string, string>>(() => Object.fromEntries(descriptionCache));
  const [loadingDescSources, setLoadingDescSources] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [installedSkill, setInstalledSkill] = useState<{ name: string; digest: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const linkDialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const linkHeadingId = useId();

  useEffect(() => {
    setDraft(prev => ({ ...prev, engine: preferences.scannerEngine, failOn: preferences.defaultFailOn }));
  }, [preferences.scannerEngine, preferences.defaultFailOn]);

  const refreshLockedNames = useCallback(async () => {
    if (!available) {
      setLockedNames(new Set());
      return;
    }
    try {
      const summary = await window.skillhub.projectSummary();
      if (summary.ok) {
        setLockedNames(new Set(summary.data.lock.skills.map(item => item.name)));
      }
    } catch { /* Non-fatal badge hint only */ }
  }, [available]);

  useEffect(() => {
    setPreview(null);
    setInstalledSkill(null);
    setError(null);
    setConfirmOpen(false);
    void refreshLockedNames();
  }, [ctxKey, refreshLockedNames]);

  const loadCategory = useCallback(async (nextCategory: DiscoverCategory, force = false) => {
    setCategory(nextCategory);
    setSearchResult(null);
    if (!force) {
      const cached = categoryCache.get(nextCategory);
      if (cached) {
        setCatalogResult(cached);
        return;
      }
    }
    setSearching(true);
    try {
      const res = await window.skillhub.discoverCatalog({ category: nextCategory, limit: 24 });
      if (res.ok) {
        if (res.data.status === 'ok') categoryCache.set(nextCategory, res.data);
        setCatalogResult(res.data);
      } else {
        setCatalogResult({
          category: nextCategory,
          catalog: 'skills.sh',
          fetchedAt: new Date().toISOString(),
          status: 'error',
          items: [],
          error: res.error.message,
        });
      }
    } catch (cause) {
      setCatalogResult({
        category: nextCategory,
        catalog: 'skills.sh',
        fetchedAt: new Date().toISOString(),
        status: 'error',
        items: [],
        error: String(cause),
      });
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    void loadCategory('featured');
  }, [loadCategory]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirmOpen && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    if (!confirmOpen && dialog.open) dialog.close();
  }, [confirmOpen]);

  useEffect(() => {
    const dialog = linkDialogRef.current;
    if (!dialog) return;
    if (pendingUrl && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    if (!pendingUrl && dialog.open) dialog.close();
  }, [pendingUrl]);

  const working = busy || searching || inspecting;
  const stale = isCandidateStale(preview, draft, ctxKey);
  const readyToInstall = canInstallCandidate(preview, draft, ctxKey);
  const activeFeed = searchResult ?? catalogResult;
  const activeItems = activeFeed?.items ?? [];

  useEffect(() => {
    const missing = activeItems.filter(
      (item): item is DiscoverSearchItem & { url: string } =>
        Boolean(item.url) && !descriptionCache.has(item.source) && !descriptionMisses.has(item.source),
    );
    if (!missing.length) return;
    let active = true;
    const batchSize = 6;
    setLoadingDescSources(new Set(missing.map(item => item.source)));

    void (async () => {
      for (let i = 0; i < missing.length && active; i += batchSize) {
        const batch = missing.slice(i, i + batchSize);
        try {
          const res = await window.skillhub.discoverDescriptions({
            items: batch.map(item => ({ source: item.source, url: item.url })),
          });
          if (!active) return;
          if (res.ok) {
            for (const item of batch) {
              const found = res.data[item.source];
              if (found) descriptionCache.set(item.source, found);
              else descriptionMisses.add(item.source);
            }
            if (Object.keys(res.data).length > 0) {
              setDescriptions(prev => ({ ...prev, ...res.data }));
            }
          }
        } catch {
          // Non-fatal: keep cards interactive even if description enrichment fails.
        } finally {
          if (active) {
            setLoadingDescSources(prev => {
              const next = new Set(prev);
              for (const item of batch) next.delete(item.source);
              return next;
            });
          }
        }
      }
    })();

    return () => { active = false; };
  }, [activeItems]);

  function toggleAgent(agent: AgentId, checked: boolean) {
    setDraft(prev => {
      const next = checked ? [...prev.agents, agent] : prev.agents.filter(item => item !== agent);
      return next.length ? { ...prev, agents: next } : prev;
    });
  }

  async function runSearch() {
    const q = draft.query.trim();
    if (!q) {
      setSearchResult(null);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await window.skillhub.discoverSearch({ query: q, limit: 24 });
      if (res.ok) setSearchResult(res.data);
      else setError(res.error.message);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSearching(false);
    }
  }

  async function runInspect(override?: Partial<DiscoverDraft>) {
    const nextDraft: DiscoverDraft = { ...draft, ...override };
    if (override) setDraft(nextDraft);
    const sourceText = nextDraft.source.trim();
    if (!sourceText || !available) return;
    setInspecting(true);
    setError(null);
    setInstalledSkill(null);
    try {
      const res = await window.skillhub.discoverInspect({
        source: sourceText,
        ...(nextDraft.skill.trim() && { skill: nextDraft.skill.trim() }),
        ...(nextDraft.ref.trim() && { ref: nextDraft.ref.trim() }),
        ...(nextDraft.commit.trim() && { commit: nextDraft.commit.trim() }),
        agents: nextDraft.agents,
        adopt: nextDraft.adopt,
        engine: nextDraft.engine,
        failOn: nextDraft.failOn,
        stage: true,
      });
      if (res.ok) {
        setPreview({
          key: discoverPreviewKey(nextDraft, ctxKey),
          sourceInput: sourceText,
          result: res.data,
        });
      } else {
        setError(res.error.message);
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setInspecting(false);
    }
  }

  async function selectCatalogItem(item: DiscoverSearchItem) {
    await runInspect({
      mode: 'search',
      source: item.repo,
      skill: item.skill,
      ref: '',
      commit: '',
    });
  }

  async function chooseLocalSource() {
    const picked = await window.skillhub.chooseDirectory({ purpose: 'source' });
    if (!picked.ok) {
      setError(picked.error.message);
      return;
    }
    if (picked.data) {
      await runInspect({ mode: 'local', source: picked.data, ref: '', skill: '', commit: '' });
    }
  }

  async function confirmInstall() {
    if (!readyToInstall) return;
    const candidate = preview.result;
    setBusy(true);
    setError(null);
    try {
      const res = await window.skillhub.discoverInstall({
        source: preview.sourceInput,
        skill: candidate.skill.name,
        ...(draft.ref.trim() && { ref: draft.ref.trim() }),
        ...(candidate.skill.commit && { commit: candidate.skill.commit }),
        path: candidate.skill.path,
        digest: candidate.skill.digest,
        agents: candidate.skill.agents,
        adopt: draft.adopt,
        approve: candidate.approvalToken,
        engine: draft.engine,
        failOn: draft.failOn,
      });
      if (res.ok && res.data.applied) {
        setConfirmOpen(false);
        setInstalledSkill({ name: res.data.skill.name, digest: res.data.skill.digest });
        await refreshLockedNames();
      } else if (res.ok) {
        setConfirmOpen(false);
        setError(res.data.policyViolations.join('; ') || t.policyBlocked);
      } else {
        setConfirmOpen(false);
        setError(res.error.message);
      }
    } catch (cause) {
      setConfirmOpen(false);
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  const ready = preview?.result.status === 'ready' ? preview.result : null;
  const selectSkill = preview && isSelectSkillResult(preview.result) ? preview.result : null;
  const drawerOpen = inspecting || Boolean(preview);

  return <div className="library-workspace discover-workspace">
    <header className="discover-topbar">
      <div className="discover-title-row">
        <div>
          <h1>{t.discover}</h1>
          <p className="meta muted">{t.discoverDescription}</p>
        </div>
        <div className="project-actions">
          <button aria-pressed={showDirectPanel === 'github'} disabled={working || !available}
            onClick={() => setShowDirectPanel(prev => prev === 'github' ? 'none' : 'github')}>
            ＋ {t.github}
          </button>
          <button disabled={working || !available} onClick={() => void chooseLocalSource()}>
            ＋ {t.localFolder}
          </button>
          <button aria-pressed={showDirectPanel === 'options'} disabled={working}
            onClick={() => setShowDirectPanel(prev => prev === 'options' ? 'none' : 'options')}>
            ⚙ {t.discoverInstallOptions}
          </button>
          <button disabled={working} title={t.refresh} onClick={() => {
            if (searchResult) void runSearch();
            else void loadCategory(category, true);
          }}>↻ {t.refresh}</button>
        </div>
      </div>

      <form className="discover-hero-search" onSubmit={event => { event.preventDefault(); void runSearch(); }}>
        <div className="search-box">
          <span aria-hidden="true">⌕</span>
          <input value={draft.query} disabled={busy} placeholder={t.discoverSearchPlaceholder}
            aria-label={t.discoverSearchPlaceholder}
            onChange={event => {
              const value = event.target.value;
              setDraft(prev => ({ ...prev, query: value }));
              if (!value.trim()) setSearchResult(null);
            }} />
          {draft.query && <button type="button" className="copy-button" onClick={() => {
            setDraft(prev => ({ ...prev, query: '' }));
            setSearchResult(null);
          }}>✕</button>}
        </div>
        <button className="primary" type="submit" disabled={working || !draft.query.trim()}>
          {searching ? t.working : t.discoverSearchBtn}
        </button>
      </form>

      <div className="discover-categories" role="tablist" aria-label={t.discoverCategoriesLabel}>
        {marketCategories.map(item => <button key={item} role="tab"
          className="category-pill"
          aria-selected={!searchResult && category === item}
          disabled={searching}
          onClick={() => {
            setDraft(prev => ({ ...prev, query: '' }));
            void loadCategory(item);
          }}>
          {categoryLabel(item, t)}
        </button>)}
      </div>

      {showDirectPanel === 'github' && <form className="discover-inline-panel" onSubmit={event => {
        event.preventDefault();
        void runInspect({ mode: 'github', commit: '' });
      }}>
        <label className="review-field">{t.repository}
          <input value={draft.source} disabled={working} placeholder="owner/repo or owner/repo@skill"
            onChange={event => setDraft(prev => ({ ...prev, source: event.target.value, commit: '' }))} />
        </label>
        <label className="review-field">{t.optionalRef}
          <input value={draft.ref} disabled={working} placeholder="main"
            onChange={event => setDraft(prev => ({ ...prev, ref: event.target.value, commit: '' }))} />
        </label>
        <label className="review-field">{t.optionalSkill}
          <input value={draft.skill} disabled={working} placeholder="skill-name"
            onChange={event => setDraft(prev => ({ ...prev, skill: event.target.value }))} />
        </label>
        <button className="primary" type="submit" disabled={working || !available || !draft.source.trim()}>
          {inspecting ? t.working : t.discoverInspectBtn}
        </button>
      </form>}

      {showDirectPanel === 'options' && <div className="discover-inline-panel discover-inline-options">
        <fieldset className="project-fieldset" disabled={working}>
          <legend>{t.targetAgents}</legend>
          <div className="project-actions">{agents.map(agent => <label className="check-label" key={agent}>
            <input type="checkbox" checked={draft.agents.includes(agent)}
              onChange={event => toggleAgent(agent, event.target.checked)} />{agent}
          </label>)}</div>
        </fieldset>
        <label className="review-field">{t.scannerEngine}
          <select disabled={working} value={draft.engine}
            onChange={event => setDraft(prev => ({ ...prev, engine: event.target.value as Preferences['scannerEngine'] }))}>
            {engines.map(value => <option key={value} value={value}>{t[value]}</option>)}
          </select>
        </label>
        <label className="review-field">{t.failOn}
          <select disabled={working} value={draft.failOn}
            onChange={event => setDraft(prev => ({ ...prev, failOn: event.target.value as Preferences['defaultFailOn'] }))}>
            {thresholds.map(value => <option key={value} value={value}>{t[value]}</option>)}
          </select>
        </label>
        <label className="check-label" title={t.adoptHelp}>
          <input type="checkbox" disabled={working} checked={draft.adopt}
            onChange={event => setDraft(prev => ({ ...prev, adopt: event.target.checked }))} />
          {t.adoptExisting}
        </label>
      </div>}
    </header>

    {!available && <div className="workspace-banner" role="alert"><strong>{t.noProject}</strong><span>{t.discoverSelectProjectHint}</span></div>}
    {error && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong><span>{error}</span></div>}
    {installedSkill && <div className="coverage-banner risk-pass discover-success" role="status">
      <div><strong>{t.discoverInstalled}</strong> <span className="mono">{installedSkill.name}</span> ({middleEllipsis(installedSkill.digest, 22)})</div>
      <button className="primary" onClick={onOpenLibrary}>{t.openInLibrary}</button>
    </div>}

    <div className={'discover-split' + (drawerOpen ? ' with-drawer' : '')}>
      <section className="discover-market" aria-label={t.discover}>
        <div className="discover-feed-bar meta muted">
          <span>
            {searchResult
              ? `${t.discoverSearchResultsFor} “${searchResult.query}”`
              : categoryLabel(category, t)}
            {activeFeed ? ` · ${formatSearchMeta(activeFeed)}` : ''}
          </span>
          <span className="mono">{activeItems.length} {t.skillGroups}</span>
        </div>

        {searching && !activeItems.length && <div className="empty-state" role="status">
          <div className="empty-icon" aria-hidden="true">✦</div>
          <p>{t.discoverLoadingCatalog}</p>
        </div>}

        {!searching && activeFeed && activeFeed.status !== 'ok' && <div className="empty-state">
          <div className="empty-icon" aria-hidden="true">✦</div>
          <strong>{activeFeed.status === 'empty' ? t.discoverEmptyResults : t.discoverCatalogUnavailable}</strong>
          {activeFeed.error && <p className="meta muted">{activeFeed.error}</p>}
          <p className="meta muted">{t.discoverFallbackHint}</p>
          <div className="project-actions">
            <button onClick={() => setShowDirectPanel('github')}>{t.github}</button>
            <button onClick={() => void chooseLocalSource()}>{t.localFolder}</button>
            <button onClick={() => searchResult ? void runSearch() : void loadCategory(category, true)}>{t.retry}</button>
          </div>
        </div>}

        {activeItems.length > 0 && <div className="market-grid">
          {activeItems.map(item => {
            const installed = lockedNames.has(item.skill);
            const active = ready?.skill.name === item.skill && ready.skill.source.kind === 'github' && ready.skill.source.repo === item.repo;
            const desc = item.description ?? descriptions[item.source];
            const descLoading = !desc && loadingDescSources.has(item.source);
            return <article key={item.source} className={'market-card' + (active ? ' active' : '')}>
              <div className="market-card-head">
                <span className="market-avatar" aria-hidden="true">{publisherInitial(item.repo)}</span>
                <div className="market-card-titles">
                  <strong title={item.name}>{item.name}</strong>
                  <span className="meta mono muted" title={item.repo}>{item.repo}</span>
                </div>
                {installed && <span className="risk-badge risk-pass">{t.discoverInstalledBadge}</span>}
              </div>
              <p className={'market-card-desc' + (desc ? '' : ' muted')} title={desc ?? undefined}>
                {desc ?? (descLoading ? t.discoverLoadingDesc : t.discoverNoDescFallback)}
              </p>
              <div className="market-card-meta">
                {item.installs !== undefined && <span className="chip">↓ <strong className="mono">{formatInstallCount(item.installs)}</strong> {t.discoverInstalls}</span>}
                <span className="chip">{t.discoverCatalogBadge}</span>
              </div>
              <div className="market-card-actions">
                <button className={active ? 'primary' : undefined} disabled={working || !available}
                  onClick={() => void selectCatalogItem(item)}>
                  {installed ? t.discoverInspectCandidate : t.discoverReviewInstallBtn}
                </button>
                {item.url && <button className="copy-button" title={item.url}
                  onClick={() => setPendingUrl(item.url!)}>↗</button>}
              </div>
            </article>;
          })}
        </div>}
      </section>

      {drawerOpen && <section className="detail discover-drawer" aria-label={t.details}>
        {inspecting && <div className="empty-state" role="status">
          <p>{t.discoverInspecting}</p>
        </div>}

        {!inspecting && selectSkill && <>
          <header className="pane-header detail-header library-header">
            <div>
              <h2>{t.discoverChooseSkill}</h2>
              <p className="meta muted mono">{selectSkill.source.kind === 'github' ? selectSkill.source.repo : selectSkill.source.path}{selectSkill.commit ? ` · ${selectSkill.commit.slice(0, 12)}` : ''}</p>
            </div>
            <button className="icon-button" aria-label={t.cancel} onClick={() => setPreview(null)}>✕</button>
          </header>
          <div className="detail-body">
            {selectSkill.policyViolations.length > 0 && <div className="workspace-banner" role="alert">
              <strong>{t.policyBlocked}</strong>
              <ul>{selectSkill.policyViolations.map(item => <li key={item}>{item}</li>)}</ul>
            </div>}
            <section className="inspector-section">
              <div className="section-heading"><h3>{t.discoverAvailableSkills} <span className="mono muted">{selectSkill.availableSkills.length}</span></h3></div>
              <div className="location-list">
                {selectSkill.availableSkills.map(entry => <div key={entry.name + ':' + entry.path} className="location">
                  <div className="location-heading">
                    <strong>{entry.name}</strong>
                    <span className="chip mono">{entry.path}</span>
                    {entry.duplicateCount > 0 && <span className="chip conflict">{t.conflict}</span>}
                  </div>
                  {entry.description && <p className="meta muted">{entry.description}</p>}
                  <div>
                    <button className="primary" disabled={working} onClick={() => void runInspect({
                      skill: entry.name,
                      commit: selectSkill.commit ?? '',
                    })}>{t.discoverInspectCandidate}</button>
                  </div>
                </div>)}
              </div>
            </section>
          </div>
        </>}

        {!inspecting && ready && <>
          <div className="review-sticky">
            <div className="section-heading">
              <div style={{ minWidth: 0 }}>
                <h2>{ready.skill.name}</h2>
                <p className="meta muted">{ready.evidence.declared.description}</p>
              </div>
              <div className="project-actions">
                <StateBadge state={candidateCheckState(ready)} t={t} />
                <button className="icon-button" aria-label={t.cancel} onClick={() => setPreview(null)}>✕</button>
              </div>
            </div>
            <div className="review-token">
              <span className="meta muted">{t.approvalToken}</span>
              <CopyValue value={ready.approvalToken} display={middleEllipsis(ready.approvalToken, 20)} t={t} />
              {stale && <span className="chip conflict">{t.discoverTokenStale}</span>}
              <button disabled={working} onClick={() => void runInspect()}>{t.discoverReinspect}</button>
              <button className="primary" disabled={working || !readyToInstall} onClick={() => setConfirmOpen(true)}>
                {t.discoverInstallReviewed}
              </button>
            </div>
          </div>

          {!ready.coverageComplete && <div className="coverage-banner risk-unknown" role="status">
            <span aria-hidden="true">?</span> {t.reviewIncomplete}
          </div>}

          <div className="detail-body">
            {(ready.conflictReason || ready.policyViolations.length > 0) && <div className="workspace-banner" role="alert">
              <strong>{ready.conflictReason ? t.conflict : t.policyBlocked}</strong>
              <ul>
                {ready.conflictReason && <li>{ready.conflictReason}</li>}
                {ready.policyViolations.map(item => <li key={item}>{item}</li>)}
              </ul>
            </div>}

            <section className="inspector-section">
              <div className="section-heading"><h3>{t.metadata}</h3>
                {ready.alreadyLocked && <span className="risk-badge risk-pass">{t.discoverInstalledBadge}</span>}
              </div>
              <dl className="metadata-grid">
                <dt>{t.source}</dt>
                <dd className="mono">{ready.skill.source.kind === 'github' ? `github:${ready.skill.source.repo}` : ready.skill.source.path}</dd>
                {ready.skill.commit && <><dt>{t.commit}</dt><dd><CopyValue value={ready.skill.commit} display={middleEllipsis(ready.skill.commit, 22)} t={t} /></dd></>}
                <dt>{t.digest}</dt>
                <dd><CopyValue value={ready.skill.digest} display={middleEllipsis(ready.skill.digest, 24)} t={t} /></dd>
                <dt>{t.targetAgents}</dt>
                <dd className="chips">{ready.skill.agents.map(agent => <span key={agent} className="chip agent-chip">{agent}</span>)}</dd>
                {ready.evidence.declared.license && <><dt>{t.license}</dt><dd>{ready.evidence.declared.license}</dd></>}
                {ready.evidence.declared.compatibility && <><dt>{t.compatibility}</dt><dd>{ready.evidence.declared.compatibility}</dd></>}
              </dl>
            </section>

            <section className="inspector-section">
              <div className="section-heading"><h3>{t.discoverRiskEvidence}</h3><span className="meta muted mono">{ready.scannerVersion}</span></div>
              <div className="workspace-counts">
                <div><span>{t.files}</span><strong className="mono">{ready.evidence.staticSignals.fileCount}</strong></div>
                <div><span>{t.discoverScriptFiles}</span><strong className="mono">{ready.evidence.staticSignals.scriptFiles.length}</strong></div>
                <div><span>{t.discoverHookFiles}</span><strong className="mono">{ready.evidence.staticSignals.hookFiles.length}</strong></div>
              </div>
              <p className="meta muted scan-note">{t.discoverStaticNotice}</p>

              {ready.evidence.highlights.length > 0 && <div className="location-list">
                {ready.evidence.highlights.map((item, index) => <div key={index} className="location">
                  <div className="location-heading">
                    <span className="chip conflict">{item.kind}</span>
                    <strong>{item.label}</strong>
                  </div>
                  <div className="meta mono muted">{item.detail}</div>
                </div>)}
              </div>}

              <div className="severity-grid" style={{ marginTop: 10 }}>
                {(['critical', 'high', 'medium', 'low', 'info'] as const).map(severity => <div key={severity} className={'severity risk-' + severity}>
                  <span>{t[severity]}</span>
                  <strong className="mono">{ready.findings.filter(finding => finding.severity === severity).length}</strong>
                </div>)}
              </div>

              {ready.findings.length > 0 && <div className="location-list" style={{ marginTop: 10 }}>
                {ready.findings.map((finding, index) => <div key={index} className="location">
                  <div className="location-heading">
                    <span className={'risk-badge risk-' + finding.severity}>{t[finding.severity]}</span>
                    <strong>{finding.rule}</strong>
                    <span className="chip">{finding.engine}</span>
                  </div>
                  <p>{finding.message}</p>
                  <span className="mono meta muted">{finding.file}{finding.line ? ':' + finding.line : ''}</span>
                </div>)}
              </div>}
            </section>

            <section className="inspector-section">
              <div className="section-heading"><h3>{t.plannedChanges} <span className="mono muted">{ready.changes.length}</span></h3></div>
              {!ready.changes.length && <p className="muted">{t.noChanges}</p>}
              <div className="location-list">
                {ready.changes.map((change, index) => <div key={index} className="location">
                  <div className="location-heading">
                    <strong>{change.name}</strong>
                    <span className={'chip change-' + change.action}>{t[change.action]}</span>
                    {change.requestedAgents.map(agent => <span key={agent} className="chip agent-chip">{agent}</span>)}
                  </div>
                  <div><CopyValue value={change.path} t={t} /></div>
                  <div className="meta muted">{t.visibleTo} {change.visibleTo.join(', ')}</div>
                </div>)}
              </div>
            </section>

            <CandidateFiles candidate={ready} t={t} />
          </div>
        </>}
      </section>}
    </div>

    <dialog ref={dialogRef} className="link-dialog project-dialog" aria-labelledby={headingId}
      onCancel={event => { event.preventDefault(); if (!busy) setConfirmOpen(false); }}>
      <h2 id={headingId}>{t.discoverConfirmTitle}</h2>
      {ready && <div className="project-plan">
        <p>{t.discoverConfirmBody}</p>
        <dl className="metadata-grid">
          <dt>{t.skillGroups}</dt><dd className="mono">{ready.skill.name}</dd>
          {ready.skill.commit && <><dt>{t.commit}</dt><dd className="mono">{ready.skill.commit}</dd></>}
          <dt>{t.digest}</dt><dd className="mono">{middleEllipsis(ready.skill.digest, 30)}</dd>
          <dt>{t.targetAgents}</dt><dd>{ready.skill.agents.join(', ')}</dd>
        </dl>
        <div className="dialog-actions">
          <button disabled={busy} onClick={() => setConfirmOpen(false)}>{t.cancel}</button>
          <button className="primary" disabled={busy || !readyToInstall} onClick={() => void confirmInstall()}>
            {busy ? t.working : t.confirmApply}
          </button>
        </div>
      </div>}
    </dialog>

    <dialog ref={linkDialogRef} className="link-dialog" aria-labelledby={linkHeadingId}
      onCancel={event => { event.preventDefault(); setPendingUrl(null); }}>
      <h2 id={linkHeadingId}>{t.externalTitle}</h2>
      <p>{t.externalDescription}</p>
      {pendingUrl && <p className="external-url mono">{pendingUrl}</p>}
      <div className="dialog-actions">
        <button onClick={() => setPendingUrl(null)}>{t.cancel}</button>
        <button className="primary" onClick={() => {
          const url = pendingUrl;
          setPendingUrl(null);
          if (url) void window.skillhub.openExternalUrl({ url });
        }}>{t.openLink}</button>
      </div>
    </dialog>
  </div>;
}
