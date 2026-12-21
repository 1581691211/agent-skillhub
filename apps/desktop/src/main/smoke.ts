import { app, type BrowserWindow } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Invoked only by the opt-in smoke launcher, using the real renderer and IPC.
const skillName = 'desktop-smoke';
const timeoutMs = 35_000;

export async function runDesktopSmoke(window: BrowserWindow, rendererFile: string, reportPath: string) {
  const contents = window.webContents;
  const started = Date.now();
  const checks: string[] = [];
  const errors = {
    consoleErrors: [] as string[],
    pageErrors: [] as string[],
    loadFailures: [] as string[],
    rendererFailures: [] as string[],
  };
  let failure: string | undefined;
  let lastStep = 'init';
  const deadline = started + timeoutMs;
  const evaluate = <T>(expression: string): Promise<T> => contents.executeJavaScript(expression);

  async function waitFor(label: string, expression: string) {
    lastStep = 'waitFor: ' + label;
    while (Date.now() < deadline) {
      if (Object.values(errors).some(items => items.length)) throw new Error('Renderer error during ' + label);
      if (await evaluate<boolean>(expression)) {
        checks.push(label);
        return;
      }
      await delay(100);
    }
    throw new Error('Timed out waiting for ' + label);
  }

  async function click(selector: string) {
    await waitFor('Ready to click ' + selector,
      `Boolean(document.querySelector(${JSON.stringify(selector)} + ':not(:disabled)'))`);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  }

  async function select(selector: string, value: string) {
    const query = JSON.stringify(selector);
    const option = JSON.stringify(value);
    await waitFor('Ready to select ' + value,
      `(() => { const el = document.querySelector(${query}); return !!el && !el.disabled &&
        Array.from(el.options).some(option => option.value === ${option}); })()`);
    await evaluate(`(() => { const el = document.querySelector(${query}); el.value = ${option};
      el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  }

  async function navigate(section: string) {
    await click(`nav button[aria-label="${section}"]`);
  }

  contents.on('console-message', (details) => {
    if (details.level === 'error') errors.consoleErrors.push(details.message);
  });
  contents.on('did-fail-load', (_event, code, description, url) => {
    errors.loadFailures.push(`${code} ${description}: ${url}`);
  });
  contents.on('render-process-gone', (_event, details) => {
    errors.rendererFailures.push(details.reason);
  });

  let timer: NodeJS.Timeout | undefined;
  async function exercise() {
    lastStep = 'loadFile';
    await window.loadFile(rendererFile);
    lastStep = 'debugger.attach';
    contents.debugger.attach('1.3');
    contents.debugger.on('message', (_event, method, params) => {
      if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails;
        errors.pageErrors.push(details.exception?.description ?? details.text);
      }
    });
    lastStep = 'Runtime.enable';
    await contents.debugger.sendCommand('Runtime.enable');

    await waitFor('Sandboxed renderer and context bridge',
      "typeof window.skillhub === 'object' && window.require === undefined && window.process === undefined");
    await waitFor('Library displays installed tracked skill',
      `document.querySelector('.skill-row strong')?.textContent === '${skillName}' &&
       Boolean(document.querySelector('.skill-row .status-tracked'))`);
    await click('.skill-row');
    await waitFor('Detail renders safe Markdown preview',
      `(() => {
        const preview = document.querySelector('.file-viewer .markdown');
        return document.querySelector('.detail-header h2')?.textContent === '${skillName}' &&
          preview?.querySelector('h1')?.textContent === 'Desktop smoke preview' &&
          preview.querySelector('strong')?.textContent === 'Safe Markdown' &&
          preview.textContent.includes('<b data-smoke-html>Literal HTML</b>') &&
          preview.querySelectorAll('.markdown-blocked').length === 2 &&
          !preview.querySelector('img, a[href], [data-smoke-html]');
      })()`);
    const shotDir = process.env.SKILLHUB_DESKTOP_SMOKE_SCREENSHOTS;
    if (shotDir) {
      await mkdir(shotDir, { recursive: true });
      await delay(250);
      const libraryShot = await window.webContents.capturePage();
      await writeFile(join(shotDir, 'desktop-library.png'), libraryShot.toPNG());
    }

    await navigate('Discover');
    await waitFor('Discover renders marketplace search and categories',
      `document.querySelector('.discover-topbar h1')?.textContent === 'Discover' &&
       document.querySelectorAll('.discover-categories .category-pill').length === 7 &&
       Boolean(document.querySelector('.discover-hero-search input'))`);
    if (shotDir) {
      await delay(2500);
      const discoverShot = await window.webContents.capturePage();
      await writeFile(join(shotDir, 'desktop-discover.png'), discoverShot.toPNG());
    }

    await navigate('Projects');
    await waitFor('Projects shows initialized workspace and locked skill',
      `document.querySelector('.project-overview .metadata-grid .chip')?.textContent === 'Initialized' &&
       document.querySelector('.workspace-counts strong')?.textContent === '1' &&
       document.querySelector('.project-overview .location-heading strong')?.textContent === '${skillName}'`);

    await navigate('Review');
    await select('.review-targets .review-field select', skillName);
    await waitFor('Review displays installed version history',
      "Boolean(document.querySelector('.review-timeline li time[datetime]')) && " +
      "document.querySelector('.review-timeline .location-heading strong')?.textContent === 'Install' && " +
      "document.querySelector('.review-timeline .chip')?.textContent === 'Current version'");
    if (shotDir) {
      await click('.review-targets .project-actions button.primary');
      await waitFor('Review preview ready for screenshot',
        "Boolean(document.querySelector('.review-sticky .review-token .copy-value'))");
      await delay(250);
      const reviewShot = await window.webContents.capturePage();
      await writeFile(join(shotDir, 'desktop-review.png'), reviewShot.toPNG());
    }

    await navigate('Audit');
    await select('.audit-view .audit-filters select', skillName);
    await waitFor('Built-in scanner selected',
      "document.querySelector('.audit-view .audit-filters label:nth-child(2) select')?.value === 'builtin'");
    await click('.audit-view .project-actions button.primary');
    await waitFor('Audit scan passes with seeded subject',
      `Boolean(document.querySelector('.audit-banner.risk-pass')) &&
       document.querySelector('.audit-table tbody tr strong')?.textContent === '${skillName}' &&
       document.querySelector('.audit-table .audit-engine')?.textContent.includes('Built-in')`);

    await navigate('Settings');
    const language = '.settings-view .project-fields label:nth-child(2) select';
    const theme = '.settings-view .project-fields label:first-child select';
    await waitFor('Settings initially English and dark',
      "document.documentElement.lang === 'en' && document.documentElement.dataset.theme === 'dark' && " +
      "document.querySelector('.settings-view h1')?.textContent === 'Settings'");
    await select(language, 'zh-CN');
    await waitFor('Settings switches to Chinese',
      "document.documentElement.lang === 'zh-CN' && document.querySelector('.settings-view h1')?.textContent === '设置'");
    await select(theme, 'light');
    await waitFor('Settings switches to light theme', "document.documentElement.dataset.theme === 'light'");
    await select(language, 'en');
    await waitFor('Settings switches back to English',
      "document.documentElement.lang === 'en' && document.querySelector('.settings-view h1')?.textContent === 'Settings'");
    await select(theme, 'dark');
    await waitFor('Settings switches back to dark theme', "document.documentElement.dataset.theme === 'dark'");
    await delay(250);
    if (Object.values(errors).some(items => items.length)) throw new Error('Renderer errors detected');
    checks.push('Zero console errors, page errors and load failures');
  }

  try {
    await Promise.race([
      exercise(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Electron smoke timed out')), timeoutMs);
      }),
    ]);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
    if (contents.debugger.isAttached()) contents.debugger.detach();
    try {
      await writeFile(reportPath, JSON.stringify({
        ok: !failure,
        executable: process.execPath,
        packaged: app.isPackaged,
        durationMs: Date.now() - started,
        lastStep,
        checks,
        errors,
        failure,
      }, null, 2) + '\n');
    } catch (error) {
      console.error('Could not write desktop smoke report', error);
      failure = String(error);
    }
    app.exit(failure ? 1 : 0);
  }
}
