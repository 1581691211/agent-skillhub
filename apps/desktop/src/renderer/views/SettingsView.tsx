import { useEffect, useState } from 'react';
import type { Preferences } from '../../backend/preferences.js';
import type { Result } from '../../backend/service.js';
import type { DesktopApi } from '../../shared/api.js';
import type { Messages } from '../i18n.js';
import { CopyValue } from '../components/CopyValue.js';
import { engines, thresholds } from './projectsModel.js';

type ScannerCheck = Extract<Awaited<ReturnType<DesktopApi['checkCiscoScanner']>>, { ok: true }>['data'];

export function SettingsView({ preferences, t, busy, setBusy, change }: {
  preferences: Preferences; t: Messages; busy: boolean; setBusy: (value: boolean) => void;
  change: (action: () => Promise<Result<Preferences>>) => void;
}) {
  const [dataHome, setDataHome] = useState<string | null>(null);
  const [pathsError, setPathsError] = useState<string | null>(null);
  const [pathRefresh, setPathRefresh] = useState(0);
  const [check, setCheck] = useState<ScannerCheck | null>(null);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let active = true;
    setPathsError(null);
    void window.skillhub.getDataHome().then(result => {
      if (!active) return;
      if (result.ok) setDataHome(result.data);
      else setPathsError(result.error.message);
    }).catch(cause => { if (active) setPathsError(String(cause)); });
    return () => { active = false; };
  }, [pathRefresh]);

  useEffect(() => { setCheck(null); setScannerError(null); }, [preferences.scannerPath]);

  function chooseScanner() {
    change(async () => {
      const result = await window.skillhub.chooseFile({ purpose: 'scanner' });
      if (!result.ok) return result;
      return result.data ? window.skillhub.updatePreferences({ scannerPath: result.data }) : { ok: true, data: preferences };
    });
  }

  async function testScanner() {
    setBusy(true);
    setTesting(true);
    setCheck(null);
    setScannerError(null);
    try {
      const result = await window.skillhub.checkCiscoScanner();
      if (result.ok) setCheck(result.data);
      else setScannerError(result.error.message);
    } catch (cause) { setScannerError(String(cause)); }
    finally { setTesting(false); setBusy(false); }
  }

  return <main className="detail settings-view">
    <header className="pane-header"><div><h1>{t.settings}</h1><p className="muted">{t.settingsDescription}</p></div></header>
    <div className="detail-body settings-body">
      <section className="audit-card">
        <h2>{t.appearanceWorkspace}</h2>
        <div className="project-fields">
          <label>{t.theme}<select disabled={busy} value={preferences.theme} onChange={event => {
            const theme = event.target.value as Preferences['theme'];
            change(() => window.skillhub.updatePreferences({ theme }));
          }}>{(['system', 'light', 'dark'] as const).map(value => <option key={value} value={value}>{t[value]}</option>)}</select></label>
          <label>{t.language}<select disabled={busy} value={preferences.language} onChange={event => {
            const language = event.target.value as Preferences['language'];
            change(() => window.skillhub.updatePreferences({ language }));
          }}><option value="zh-CN">{t.chinese}</option><option value="en">{t.english}</option></select></label>
          <label>{t.defaultScope}<select disabled={busy} value={preferences.scope} onChange={event => {
            const scope = event.target.value as Preferences['scope'];
            change(() => window.skillhub.updatePreferences({ scope }));
          }}><option value="project">{t.projectScope}</option><option value="user">{t.userScope}</option></select></label>
        </div>
      </section>
      <section className="audit-card">
        <h2>{t.securityDefaults}</h2>
        <div className="project-fields">
          <label>{t.scannerEngine}<select disabled={busy} value={preferences.scannerEngine} onChange={event => {
            const scannerEngine = event.target.value as Preferences['scannerEngine'];
            change(() => window.skillhub.updatePreferences({ scannerEngine }));
          }}>{engines.map(value => <option key={value} value={value}>{t[value]}</option>)}</select></label>
          <label>{t.defaultFailOn}<select disabled={busy} value={preferences.defaultFailOn} onChange={event => {
            const defaultFailOn = event.target.value as Preferences['defaultFailOn'];
            change(() => window.skillhub.updatePreferences({ defaultFailOn }));
          }}>{thresholds.map(value => <option key={value} value={value}>{t[value]}</option>)}</select></label>
        </div>
      </section>
      <section className="audit-card">
        <div><h2>{t.ciscoScanner}</h2><p className="muted">{t.ciscoOptional}</p></div>
        <dl className="settings-paths">
          <dt>{t.scannerPath}</dt>
          <dd>{preferences.scannerPath ? <CopyValue key={preferences.scannerPath} value={preferences.scannerPath} t={t} /> : <span className="muted">{t.scannerAutoPath}</span>}</dd>
        </dl>
        <div className="project-actions">
          <button disabled={busy} onClick={chooseScanner}>{t.chooseExecutable}</button>
          <button disabled={busy || !preferences.scannerPath} onClick={() => change(() => window.skillhub.updatePreferences({ scannerPath: null }))}>{t.clear}</button>
          <button className="primary" disabled={busy} onClick={() => void testScanner()}>{t.testScanner}</button>
        </div>
        {testing && <p className="muted" role="status">{t.working}</p>}
        {scannerError && <div className="workspace-banner" role="alert"><strong>{t.operationError}</strong>{scannerError}</div>}
        {check && <div className={'coverage-banner risk-' + (check.complete ? 'pass' : 'unknown')} role={check.complete ? 'status' : 'alert'}>
          <strong>{check.complete ? '✓ ' + t.scannerAvailable : '? ' + t.scannerCheckIncomplete}</strong>
          <p>{t[check.complete ? 'scannerVersion' : 'requiredScannerVersion']} <span className="mono">{check.version}</span></p>
          {check.issues.length > 0 && <ul>{check.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
        </div>}
      </section>
      <section className="audit-card">
        <h2>{t.readOnlyPaths}</h2>
        <dl className="settings-paths">
          <dt>{t.dataHome} <span className="mono meta">(SKILLHUB_HOME)</span></dt>
          <dd>{dataHome ? <CopyValue value={dataHome} t={t} /> : pathsError
            ? <div className="project-actions" role="alert">{pathsError}<button disabled={busy} onClick={() => setPathRefresh(value => value + 1)}>{t.retry}</button></div>
            : <span className="muted">{t.loading}</span>}</dd>
          <dt>{t.activeProject}</dt>
          <dd>{preferences.activeProjectPath ? <CopyValue key={preferences.activeProjectPath} value={preferences.activeProjectPath} t={t} /> : <span className="muted">{t.noProject}</span>}</dd>
        </dl>
        <p className="muted">{t.desktopPreferencesNote}</p>
      </section>
    </div>
  </main>;
}
