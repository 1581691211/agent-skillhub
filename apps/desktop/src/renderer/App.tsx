import { useCallback, useEffect, useState } from 'react';
import type { Preferences } from '../backend/preferences.js';
import type { Result } from '../backend/service.js';
import { messages, sections, type Section, type Messages } from './i18n.js';
import { LibraryView } from './views/LibraryView.js';
import { DiscoverView } from './views/DiscoverView.js';
import { ProjectsView } from './views/ProjectsView.js';
import { ReviewView } from './views/ReviewView.js';
import { AuditView } from './views/AuditView.js';
import { SettingsView } from './views/SettingsView.js';
import { initialInstallState, workspaceKey } from './views/projectsModel.js';

const icons: Record<Section, string> = { library: '▤', discover: '✦', projects: '▱', review: '⇄', audit: '◈', settings: '⚙' };

function WorkspaceControls({ preferences, t, busy, change, choose }: {
  preferences: Preferences | null; t: Messages; busy: boolean;
  change: (action: () => Promise<Result<Preferences>>) => void; choose: () => void;
}) {
  return <div className="workspace-controls">
    <div className="eyebrow">{t.workspace}</div>
    <label className="control-label">{t.scope}</label>
    <div className="segmented" role="group" aria-label={t.scope}>
      {(['project', 'user'] as const).map(scope => <button key={scope} disabled={busy || !preferences}
        aria-pressed={preferences?.scope === scope} onClick={() => change(() => window.skillhub.updatePreferences({ scope }))}>
        {scope === 'project' ? t.projectScope : t.userScope}
      </button>)}
    </div>
    <select aria-label={t.projectScope} title={preferences?.activeProjectPath ?? t.noProject}
      value={preferences?.activeProjectPath ?? ''} disabled={busy || !preferences}
      onChange={event => {
        const path = event.target.value;
        if (path) change(() => window.skillhub.switchProject({ path }));
      }}>
      <option value="" disabled>{t.noProject}</option>
      {preferences?.projects.map(project => <option key={project} value={project}>{project}</option>)}
    </select>
    <button className="project-picker" disabled={busy || !preferences} onClick={choose}>＋ {t.selectProject}</button>
    <div className="quick-settings">
      <label title={t.theme}><span aria-hidden="true">◐</span><select aria-label={t.theme} value={preferences?.theme ?? 'system'} disabled={busy || !preferences}
        onChange={event => { const theme = event.target.value as Preferences['theme']; change(() => window.skillhub.updatePreferences({ theme })); }}>
        {(['system', 'light', 'dark'] as const).map(theme => <option key={theme} value={theme}>{t[theme]}</option>)}
      </select></label>
      <label title={t.language}><span aria-hidden="true">文</span><select aria-label={t.language} value={preferences?.language ?? 'zh-CN'} disabled={busy || !preferences}
        onChange={event => { const language = event.target.value as Preferences['language']; change(() => window.skillhub.updatePreferences({ language })); }}>
        <option value="zh-CN">{t.chinese}</option><option value="en">{t.english}</option>
      </select></label>
    </div>
  </div>;
}

export function App() {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [install, setInstall] = useState(initialInstallState);
  const [section, setSection] = useState<Section>('library');
  const [collapsed, setCollapsed] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const t = messages[preferences?.language ?? 'zh-CN'];

  const change = useCallback(async (action: () => Promise<Result<Preferences>>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (result.ok) {
        setPreferences(result.data);
      }
      else setError(result.error.message);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }, []);
  const contextKey = preferences ? workspaceKey(preferences) : '';
  useEffect(() => { setInstall(state => ({ ...state, preview: null })); }, [contextKey]);
  const load = useCallback(() => change(() => window.skillhub.getState()), [change]);
  useEffect(() => { void load(); }, [load]);

  function chooseProject() {
    void change(async () => {
      const selected = await window.skillhub.chooseDirectory({ purpose: 'project' });
      if (!selected.ok) return selected;
      return selected.data ? window.skillhub.addProject({ path: selected.data }) : window.skillhub.getState();
    });
  }

  useEffect(() => {
    document.documentElement.lang = preferences?.language ?? 'zh-CN';
    document.documentElement.dataset.theme = preferences?.theme ?? 'system';
  }, [preferences]);

  return <div className={'app' + (collapsed ? ' collapsed' : '')}>
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark" aria-hidden="true">S</span>{!collapsed && <strong>SkillHub</strong>}</div>
      <button className="collapse-button" title={collapsed ? t.expand : t.collapse} aria-label={collapsed ? t.expand : t.collapse}
        onClick={() => { setCollapsed(value => !value); setWorkspaceOpen(false); }}>{collapsed ? '»' : '«'}</button>
      <nav aria-label={t.workspace}>
        {sections.map(item => <button key={item} className="nav-item" aria-current={section === item ? 'page' : undefined}
          title={t[item]} aria-label={t[item]} disabled={busy} onClick={() => setSection(item)}><span className="nav-icon" aria-hidden="true">{icons[item]}</span>{!collapsed && t[item]}</button>)}
      </nav>
      <footer className="sidebar-footer">
        {collapsed && <button className="icon-button" aria-label={t.workspace} title={t.workspace} aria-expanded={workspaceOpen}
          onClick={() => setWorkspaceOpen(value => !value)}>◫</button>}
        {(!collapsed || workspaceOpen) && <div className={collapsed ? 'workspace-popover' : undefined}>
          <WorkspaceControls preferences={preferences} t={t} busy={busy} change={action => void change(action)} choose={chooseProject} />
        </div>}
      </footer>
    </aside>
    <div className="workspace-main">
      {error && <div className="workspace-banner" role="alert"><strong>{t.unavailable}</strong><span>{error}</span>
        <button onClick={() => void load()} disabled={busy}>{t.retry}</button></div>}
      {!preferences ? <div className="pane-message muted" role="status">{t.loading}</div> : section === 'library'
        ? <LibraryView key={preferences.scope + ':' + (preferences.scope === 'project' ? preferences.activeProjectPath : '')}
          available={preferences.scope === 'user' || Boolean(preferences.activeProjectPath)} t={t} />
        : section === 'discover'
          ? <DiscoverView key={contextKey} preferences={preferences} t={t} busy={busy} setBusy={setBusy}
            onOpenLibrary={() => setSection('library')} />
        : section === 'projects'
          ? <ProjectsView key={contextKey} preferences={preferences} t={t} busy={busy} setBusy={setBusy}
            change={action => void change(action)} chooseProject={chooseProject} install={install} setInstall={setInstall} />
          : section === 'review'
          ? <ReviewView key={contextKey} preferences={preferences} t={t} busy={busy} setBusy={setBusy} />
          : section === 'audit'
          ? <AuditView key={contextKey} preferences={preferences} t={t} busy={busy} setBusy={setBusy} />
          : <SettingsView preferences={preferences} t={t} busy={busy} setBusy={setBusy}
            change={action => void change(action)} />}
    </div>
  </div>;
}
