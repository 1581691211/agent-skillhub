import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const electron = await realpath(join(desktop, 'node_modules/electron/dist'));
const release = join(desktop, 'release');
const output = join(release, 'SkillHub-win32-x64');
const readManifest = async dir => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));

assert.equal(process.platform, 'win32', 'Windows packaging requires Windows');
const binary = await readFile(join(electron, 'electron.exe'));
assert.equal(binary.toString('ascii', 0, 2), 'MZ');
const peOffset = binary.readUInt32LE(0x3c);
assert.equal(binary.readUInt16LE(peOffset + 4), 0x8664, 'Expected the x64 Electron binary');

// Resolve package directories from the installed pnpm dependency graph, following
// junctions to their real directories before resolving transitive dependencies.
async function resolvePackage(from, name) {
  for (let dir = from; ; dir = dirname(dir)) {
    try {
      return await realpath(join(dir, 'node_modules', name));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (dir === dirname(dir)) throw new Error('Missing runtime dependency ' + name + ' from ' + from);
  }
}

const packages = new Map();
async function collect(from, name) {
  const source = await resolvePackage(from, name);
  if (packages.has(name)) {
    assert.equal(packages.get(name).source, source, 'Conflicting installed versions of ' + name);
    return;
  }
  const manifest = await readManifest(source);
  assert.equal(manifest.name, name);
  packages.set(name, { source, manifest });
  for (const dependency of Object.keys(manifest.dependencies ?? {}).sort()) {
    await collect(source, dependency);
  }
}

// React and React DOM are already bundled into the Vite renderer.
const runtimeNames = ['@skillhub/core', '@skillhub/scanner', 'zod'];
for (const name of runtimeNames) await collect(desktop, name);
assert.ok(!packages.has('electron'), 'Electron must not be duplicated inside the application');

function productionManifest(manifest) {
  const { devDependencies, scripts, ...production } = manifest;
  return production;
}

async function writeManifest(directory, manifest) {
  await writeFile(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
}

function assertInside(parent, target) {
  const child = relative(parent, target);
  assert.ok(child && child !== '..' && !child.startsWith('..\\') && !isAbsolute(child), 'Unsafe release path: ' + target);
}

await mkdir(release, { recursive: true });
assertInside(await realpath(desktop), await realpath(release));
const staging = await mkdtemp(join(release, '.SkillHub-win32-x64-'));
try {
  await cp(electron, staging, { recursive: true, dereference: true });
  await rename(join(staging, 'electron.exe'), join(staging, 'SkillHub.exe'));
  await rm(join(staging, 'resources', 'default_app.asar'), { force: true });

  const application = join(staging, 'resources', 'app');
  await mkdir(application, { recursive: true });
  const desktopManifest = await readManifest(desktop);
  await writeManifest(application, {
    name: desktopManifest.name,
    version: desktopManifest.version,
    private: true,
    type: desktopManifest.type,
    main: desktopManifest.main,
    dependencies: Object.fromEntries(runtimeNames.map(name => [name, packages.get(name).manifest.version])),
  });
  // Copy only the emitted desktop modules and Vite bundle, excluding caches.
  for (const folder of ['main', 'preload', 'renderer', 'backend', 'shared']) {
    await cp(join(desktop, 'dist', folder), join(application, 'dist', folder), { recursive: true });
  }

  for (const [name, { source, manifest }] of [...packages].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const destination = join(application, 'node_modules', name);
    if (name.startsWith('@skillhub/')) {
      await mkdir(destination, { recursive: true });
      await cp(join(source, 'dist'), join(destination, 'dist'), { recursive: true });
      await writeManifest(destination, productionManifest(manifest));
    } else {
      await cp(source, destination, {
        recursive: true,
        dereference: true,
        filter: file => basename(file) !== 'node_modules',
      });
    }
  }

  // Publish only a complete tree and remove any older portable build.
  const old = await realpath(output).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (old) {
    assertInside(await realpath(release), old);
    assert.equal(old, output, 'Unexpected linked portable output directory');
    await rm(output, { recursive: true, force: true });
  }
  await rename(staging, output);
  console.log('Windows portable executable: ' + join(output, 'SkillHub.exe'));
  console.log('Runtime dependencies: ' + [...packages.keys()].sort().join(', '));
} finally {
  assertInside(await realpath(release), staging);
  await rm(staging, { recursive: true, force: true });
}
