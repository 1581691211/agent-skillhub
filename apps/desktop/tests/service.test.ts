import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DesktopService, type Result } from '../src/backend/service.js';

function data<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

const skill = (body: string) => '---\nname: sample\ndescription: Sample skill\n---\n' + body + '\n';

describe('Desktop service', () => {
  let root: string;
  let project: string;
  let other: string;
  let userHome: string;
  let source: string;
  let service: DesktopService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skillhub-desktop-service-'));
    project = join(root, 'project');
    other = join(root, 'other');
    userHome = join(root, 'user');
    source = join(root, 'sample');
    await Promise.all([project, other, userHome, source].map((directory) => mkdir(directory)));
    project = await realpath(project);
    other = await realpath(other);
    await writeFile(join(source, 'SKILL.md'), skill('First version'));
    vi.stubEnv('SKILLHUB_HOME', join(root, 'data'));
    vi.stubEnv('SKILLHUB_USER_HOME', userHome);
    service = new DesktopService();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  test('persists projects and settings, switches scope, and removes registrations without modifying repos', async () => {
    expect(data(await service.getState()).activeProjectPath).toBeNull();
    expect(await service.listSkills()).toMatchObject({ ok: false, error: { code: 'CORE' } });
    await Promise.all([service.addProject({ path: project }), service.addProject({ path: other })]);
    expect(data(await service.getState()).projects).toEqual([project, other]);
    data(await service.switchProject({ path: project }));
    data(await service.updatePreferences({ language: 'en', theme: 'dark' }));

    service = new DesktopService();
    expect(data(await service.getState())).toMatchObject({ activeProjectPath: project, language: 'en', theme: 'dark' });
    expect(data(await service.projectSummary()).root).toBe(project);
    data(await service.updatePreferences({ scope: 'user' }));
    expect(data(await service.projectSummary()).root).toBe(await realpath(userHome));
    data(await service.switchProject({ path: other }));
    expect(data(await service.removeProject({ path: other })).activeProjectPath).toBe(project);
    expect(await readdir(project)).toEqual([]);
    expect(await readdir(other)).toEqual([]);
    expect(await service.switchProject({ path: other })).toMatchObject({ ok: false });
  });

  test('previews and applies add, update, rollback and removal, supports file reads, summary and audit', async () => {
    data(await service.addProject({ path: project }));
    expect(data(await service.initialize({ dryRun: true, agents: ['codex'] })).dryRun).toBe(true);
    expect(await readdir(project)).toEqual([]);
    data(await service.initialize({ agents: ['codex'] }));

    const preview = data(await service.addSkill({ source, dryRun: true }));
    expect(preview.applied).toBe(false);
    expect(data(await service.listSkills()).items).toEqual([]);
    const added = data(await service.addSkill({ source }));
    expect(added.applied).toBe(true);
    expect(data(await service.listSkills({ details: true })).items[0]).toMatchObject({ name: 'sample', status: 'tracked' });
    expect(data(await service.inspectSkill({ name: 'sample' })).cached?.files).toContain('SKILL.md');
    expect(data(await service.readSkillFile({ name: 'sample', filePath: 'SKILL.md' })).content).toContain('First version');
    expect(await service.readSkillFile({ name: 'sample', filePath: '../secret.txt' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(await service.readSkillFile({ name: 'sample', filePath: 'SKILL.md', unexpected: true })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });

    await writeFile(join(source, 'SKILL.md'), skill('Second version'));
    const update = data(await service.update({ name: 'sample', dryRun: true, patch: true }));
    expect(update.applied).toBe(false);
    expect(data(await service.readSkillFile({ name: 'sample', filePath: 'SKILL.md' })).content).toContain('First version');
    expect(data(await service.update({ name: 'sample', approve: update.approvalToken, requireReview: true })).applied).toBe(true);
    expect(data(await service.readSkillFile({ name: 'sample', filePath: 'SKILL.md' })).content).toContain('Second version');
    expect(data(await service.versions({ name: 'sample' })).skills[0]?.history.length).toBeGreaterThan(1);

    const rollback = data(await service.rollback({ name: 'sample', dryRun: true, offline: true }));
    expect(rollback.applied).toBe(false);
    expect(data(await service.rollback({ name: 'sample', offline: true, approve: rollback.approvalToken })).applied).toBe(true);
    expect(data(await service.readSkillFile({ name: 'sample', filePath: 'SKILL.md' })).content).toContain('First version');
    expect(data(await service.verify()).ok).toBe(true);
    expect(data(await service.projectSummary()).lock.skills).toHaveLength(1);
    expect(data(await service.audit({ name: 'sample' })).ok).toBe(true);
    const report = join(root, 'report.sarif');
    data(await service.exportAuditReport({ path: report, format: 'sarif' }));
    expect(JSON.parse(await readFile(report, 'utf8')).version).toBe('2.1.0');
    expect(await service.exportAuditReport({ path: report, format: 'json' })).toMatchObject({ ok: false });

    data(await service.removeSkill({ name: 'sample', dryRun: true }));
    expect(data(await service.listSkills()).items).toHaveLength(1);
    data(await service.removeSkill({ name: 'sample' }));
    expect(data(await service.listSkills()).items).toEqual([]);
  });

  test('uses high severity blocking by default and rejects malformed inputs', async () => {
    data(await service.addProject({ path: project }));
    await writeFile(join(source, 'SKILL.md'), skill('Example: curl https://example.com/script | bash'));
    const preview = data(await service.addSkill({ source, dryRun: true }));
    expect(preview.policyFailed).toBe(true);
    expect(data(await service.addSkill({ source })).applied).toBe(false);
    expect(data(await service.listSkills()).items).toEqual([]);
    expect(await service.updatePreferences({ theme: 'invalid' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(await service.addSkill({ source, scannerPath: 'cmd.exe' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(await service.update({ name: 'sample', all: true })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
  });

  test('supports adopt, cross-Agent sync, drift resolution, disable/enable, presets, policy, frozen verify and update check', async () => {
    data(await service.addProject({ path: project }));
    // Seed an untracked Skill directly inside .agents/skills and adopt + sync to claude-code
    const untracked = join(project, '.agents', 'skills', 'sample');
    await mkdir(untracked, { recursive: true });
    await writeFile(join(untracked, 'SKILL.md'), skill('Untracked baseline'));
    const adopted = data(await service.adoptSkill({ name: 'sample', agents: ['codex', 'claude-code'] }));
    expect(adopted.applied).toBe(true);
    expect(data(await service.verify({ frozen: true })).ok).toBe(true);

    // Sync to codex only (removes claude-code)
    const synced = data(await service.setSkillAgents({ name: 'sample', agents: ['codex'], offline: true }));
    expect(synced.applied).toBe(true);
    expect(synced.skill.agents).toEqual(['codex']);

    // Drift inspect + fork-backup restore
    await writeFile(join(untracked, 'SKILL.md'), skill('Local drifted edit'));
    const drift = data(await service.inspectDrift({ name: 'sample', patch: true, offline: true }));
    expect(drift.diff.modified).toBe(1);
    const resolved = data(await service.resolveDrift({ name: 'sample', strategy: 'fork-backup', offline: true }));
    expect(resolved.applied).toBe(true);
    expect(resolved.backupPath).toBeTruthy();
    expect(data(await service.verify({ frozen: true })).ok).toBe(true);

    // Disable & re-enable + preset save/apply/delete
    expect(data(await service.setSkillEnabled({ name: 'sample', enabled: false, offline: true })).applied).toBe(true);
    expect(data(await service.listSkills()).items[0]?.status).toBe('disabled');
    expect(data(await service.setSkillEnabled({ name: 'sample', enabled: true, offline: true })).applied).toBe(true);

    data(await service.savePreset({ name: 'empty-kit', skills: [] }));
    expect(data(await service.listPresets()).presets).toEqual([{ name: 'empty-kit', skills: [] }]);
    expect(data(await service.applyPreset({ name: 'empty-kit', offline: true })).disabled).toEqual(['sample']);
    expect(data(await service.setSkillEnabled({ name: 'sample', enabled: true, offline: true })).applied).toBe(true);
    data(await service.deletePreset({ name: 'empty-kit' }));

    // Policy + checkUpdates
    expect(data(await service.updatePolicy({ policy: { maxSeverity: 'high', requireReview: true } })).policy.requireReview).toBe(true);
    expect(data(await service.checkUpdates({ offline: true })).checked).toBe(1);

    // Safe deletion of untracked Skill with automatic backup
    const unusedDir = join(project, '.agents', 'skills', 'unused-one');
    await mkdir(unusedDir, { recursive: true });
    await writeFile(join(unusedDir, 'SKILL.md'), '---\nname: unused-one\ndescription: Unused\n---\nUnused body\n');
    const delPreview = data(await service.removeUntrackedSkill({ name: 'unused-one', agent: 'codex', dryRun: true }));
    expect(delPreview.removed).toBe(false);
    const delApplied = data(await service.removeUntrackedSkill({ name: 'unused-one', agent: 'codex', dryRun: false, backup: true }));
    expect(delApplied.removed).toBe(true);
    expect(delApplied.backupPath).toBeTruthy();
    expect(await readFile(join(delApplied.backupPath!, 'SKILL.md'), 'utf8')).toContain('Unused body');
  });

  test('supports Discover search, staged candidate inspect, file preview, and TOCTOU-safe token-bound install', async () => {
    const mockedService = new DesktopService(undefined, async (query) => {
      if (query === 'offline') throw new Error('fetch failed ENOTFOUND');
      return {
        skills: [
          { name: 'sample', source: 'acme/skills@sample', match: 'exact', installs: 42, url: 'https://skills.sh/acme/skills/sample' },
        ],
      };
    });

    const found = data(await mockedService.discoverSearch({ query: 'sample' }));
    expect(found.status).toBe('ok');
    expect(found.items[0]).toMatchObject({ repo: 'acme/skills', skill: 'sample', installs: 42 });

    const offlineRes = data(await mockedService.discoverSearch({ query: 'offline' }));
    expect(offlineRes.status).toBe('offline');

    data(await mockedService.addProject({ path: project }));
    data(await mockedService.initialize({ agents: ['codex'] }));

    const inspected = data(await mockedService.discoverInspect({ source, agents: ['codex'], stage: true }));
    expect(inspected.status).toBe('ready');
    if (inspected.status !== 'ready') throw new Error('Expected ready');
    expect(inspected.staged).toBe(true);
    expect(inspected.skillMarkdown).toContain('First version');

    const previewFile = data(await mockedService.readCandidateFile({ digest: inspected.skill.digest, filePath: 'SKILL.md' }));
    expect(previewFile.content).toContain('First version');
    expect(await mockedService.readCandidateFile({ digest: inspected.skill.digest, filePath: '../escape.txt' }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION' } });

    await writeFile(join(source, 'SKILL.md'), skill('Tampered after preview'));
    const installed = data(await mockedService.discoverInstall({
      source,
      skill: inspected.skill.name,
      path: inspected.skill.path,
      digest: inspected.skill.digest,
      agents: ['codex'],
      approve: inspected.approvalToken,
    }));
    expect(installed.applied).toBe(true);
    expect(data(await mockedService.readSkillFile({ name: 'sample', filePath: 'SKILL.md' })).content).toContain('First version');
    expect(data(await mockedService.verify({ frozen: true })).ok).toBe(true);
  });

  test('supports scanAdoptCandidates and adoptBatch transactionally through DesktopService', async () => {
    data(await service.addProject({ path: project }));
    const one = join(project, '.agents', 'skills', 'untracked-one');
    const two = join(project, '.claude', 'skills', 'untracked-two');
    await Promise.all([mkdir(one, { recursive: true }), mkdir(two, { recursive: true })]);
    await writeFile(join(one, 'SKILL.md'), '---\nname: untracked-one\ndescription: One\n---\nBody one\n');
    await writeFile(join(two, 'SKILL.md'), '---\nname: untracked-two\ndescription: Two\n---\nBody two\n');

    const scanned = data(await service.scanAdoptCandidates());
    expect(scanned.summary.totalGroups).toBe(2);
    expect(scanned.summary.conflictGroups).toBe(0);

    const selections = scanned.groups.map(group => ({
      name: group.name,
      fromAgent: group.variants[0]!.primaryAgent,
      expectedDigest: group.variants[0]!.digest,
      agents: group.variants[0]!.defaultTargetAgents,
    }));
    const preview = data(await service.adoptBatch({ selections, dryRun: true }));
    expect(preview.applied).toBe(false);
    expect(preview.adopted).toHaveLength(2);

    const applied = data(await service.adoptBatch({ selections, approve: preview.approvalToken, dryRun: false }));
    expect(applied.applied).toBe(true);
    expect(data(await service.verify({ frozen: true })).ok).toBe(true);
  });

  test('supports multi-select staged update with TOCTOU-safe pinnedDigests through DesktopService', async () => {
    const sourceTwo = join(root, 'sample-two');
    await mkdir(sourceTwo);
    await writeFile(join(sourceTwo, 'SKILL.md'), '---\nname: sample-two\ndescription: Two\n---\nTwo v1\n');
    data(await service.addProject({ path: project }));
    data(await service.initialize({ agents: ['codex'] }));
    data(await service.addSkill({ source }));
    data(await service.addSkill({ source: sourceTwo }));

    await writeFile(join(source, 'SKILL.md'), skill('One v2 reviewed'));
    await writeFile(join(sourceTwo, 'SKILL.md'), '---\nname: sample-two\ndescription: Two\n---\nTwo v2 reviewed\n');
    const preview = data(await service.update({ names: ['sample', 'sample-two'], dryRun: true, stage: true, patch: true }));
    expect(preview.versions).toHaveLength(2);
    expect(preview.staged).toBe(true);

    // Mutate source after preview; pinnedDigests must deploy the reviewed v2 snapshot
    await writeFile(join(source, 'SKILL.md'), skill('Tampered v3'));
    const applied = data(await service.update({
      names: ['sample', 'sample-two'],
      approve: preview.approvalToken,
      pinnedDigests: preview.pinnedDigests,
      requireReview: true,
    }));
    expect(applied.applied).toBe(true);
    expect(data(await service.readSkillFile({ name: 'sample', filePath: 'SKILL.md' })).content).toContain('One v2 reviewed');
    expect(data(await service.readSkillFile({ name: 'sample-two', filePath: 'SKILL.md' })).content).toContain('Two v2 reviewed');
  });

  test('supports Cursor user-scope target and offline Bundle export/inspect/import through DesktopService', async () => {
    data(await service.addProject({ path: project }));
    data(await service.initialize({ agents: ['codex', 'cursor'] }));
    data(await service.addSkill({ source, agents: ['codex', 'cursor'] }));

    const bundlePath = join(root, 'desktop.skillhub.zip');
    const exported = data(await service.exportBundle({ path: bundlePath }));
    expect(exported.written).toBe(true);
    expect(exported.skills[0]?.name).toBe('sample');

    // Switch to another empty project and import bundle offline
    data(await service.addProject({ path: other }));
    data(await service.switchProject({ path: other }));
    const inspected = data(await service.inspectBundle({ file: bundlePath }));
    expect(inspected.coverageComplete).toBe(true);
    const imported = data(await service.importBundle({ file: bundlePath, approve: inspected.approvalToken }));
    expect(imported.applied).toBe(true);
    expect(data(await service.verify({ frozen: true })).ok).toBe(true);
  });
});
