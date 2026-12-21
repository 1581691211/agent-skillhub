import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--exe' || !args[1])) {
  throw new Error('Usage: node apps/desktop/scripts/smoke.mjs [--exe <path>]');
}
const executable = await realpath(resolve(args[1] ?? join(desktop, 'node_modules/electron/dist/electron.exe')));
const development = basename(executable).toLowerCase() === 'electron.exe';
const root = await mkdtemp(join(tmpdir(), 'skillhub-desktop-smoke-'));
const reportPath = join(root, 'report.json');
const fixture = join(root, 'fixture');
const home = join(fixture, 'data');
const userHome = join(fixture, 'user');
const project = join(fixture, 'project');
const source = join(fixture, 'desktop-smoke');
const profile = join(root, 'electron-profile');

console.log('Desktop smoke report: ' + reportPath);

let exit;
let stderr = '';
try {
  await Promise.all([home, userHome, project, source, profile].map(dir => mkdir(dir, { recursive: true })));
  process.env.SKILLHUB_HOME = home;
  process.env.SKILLHUB_USER_HOME = userHome;
  const { createContext, initialize, addSkill, verify, projectSummary } = await import('@skillhub/core');
  const context = await createContext(project, 'project');
  await writeFile(join(source, 'SKILL.md'), [
    '---',
    'name: desktop-smoke',
    'description: Portable desktop smoke fixture',
    '---',
    '# Desktop smoke preview',
    '',
    '**Safe Markdown**',
    '',
    '<b data-smoke-html>Literal HTML</b>',
    '',
    '![Blocked image](https://example.invalid/smoke.png)',
    '[Blocked link](javascript:smoke)',
    '',
  ].join('\n'));
  await initialize(context, ['codex']);
  const installed = await addSkill(context, source, { offline: true, engine: 'builtin', failOn: 'high' });
  assert.equal(installed.applied, true, 'Core must apply the fixture installation');
  assert.equal((await verify(context, 'high')).ok, true, 'Core must verify the installed skill');
  assert.equal((await projectSummary(context)).lock.skills[0]?.name, 'desktop-smoke');
  if (process.env.SKILLHUB_DESKTOP_SMOKE_SCREENSHOTS) {
    await writeFile(join(source, 'SKILL.md'), [
      '---',
      'name: desktop-smoke',
      'description: Portable desktop smoke fixture',
      '---',
      '# Desktop smoke preview',
      '',
      '**Safe Markdown** with reviewed update changes.',
      '',
      '## Added checklist',
      '- Verify exact SHA-256 tree digest before deployment',
      '- Review unified patch and risk delta with approval token',
      '',
    ].join('\n'));
  }
  await writeFile(join(home, 'desktop.json'), JSON.stringify({
    projects: [context.root],
    activeProjectPath: context.root,
    scope: 'project',
    theme: 'dark',
    language: 'en',
    scannerEngine: 'builtin',
    scannerPath: null,
    defaultFailOn: 'high',
  }, null, 2));

  const env = { ...process.env, SKILLHUB_DESKTOP_SMOKE_REPORT: reportPath };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, development ? [desktop] : [], {
    cwd: project,
    env,
    stdio: ['ignore', 'inherit', 'pipe'],
    windowsHide: false,
  });
  child.stderr.on('data', chunk => {
    process.stderr.write(chunk);
    stderr = (stderr + chunk.toString()).slice(-16_384);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 40_000);
  try {
    exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(timedOut, false, 'Electron exceeded its 40-second timeout');
  const report = JSON.parse(await readFile(reportPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('Electron exited before writing a smoke report (code ' + exit.code + ')');
  }));
  console.log(JSON.stringify(report, null, 2));
  assert.equal(exit.code, 0, 'Electron exited unsuccessfully: ' + (report.failure ?? exit.signal));
  assert.equal(report.ok, true);
  assert.equal(report.packaged, !development);
  assert.ok(Object.values(report.errors).every(errors => errors.length === 0));
  const preferences = JSON.parse(await readFile(join(home, 'desktop.json'), 'utf8'));
  assert.equal(preferences.language, 'en');
  assert.equal(preferences.theme, 'dark');
  console.log('Desktop smoke passed.');

  // Preserve the report as evidence; discard only this run's isolated data.
  await Promise.all([fixture, profile].map(dir => rm(dir, { recursive: true, force: true, maxRetries: 3 })));
} catch (error) {
  console.error(error);
  // When Electron could not start, still leave a structured failure report.
  await writeFile(reportPath, JSON.stringify({
    ok: false, executable, exit, failure: String(error), stderr,
  }, null, 2) + '\n', { flag: 'wx' })
    .catch(writeError => { if (writeError.code !== 'EEXIST') console.error(writeError); });
  process.exitCode = 1;
}
