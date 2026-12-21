#!/usr/bin/env node
import { resolve } from 'node:path';
import { Command, CommanderError, Option } from 'commander';
import {
  addSkill, detectedLocations, createContext, errorMessage, initialize, inspect, recover, removeSkill, restore,
  scanScope, markNameConflicts, SkillHubError, verify, versions, update, rollback, audit, auditSarif, writeAuditReport, importVercelLock,
  type AgentId, type Change, type Scope, type UpdateOptions, type RollbackOptions, type ScanOptions, type ImportOptions,
} from '@skillhub/core';

type GlobalOptions = { cwd: string; scope?: Scope | 'all'; json?: boolean };
type RiskThreshold = 'none' | 'info' | 'low' | 'medium' | 'high' | 'critical';
const riskThresholds = ['none', 'info', 'low', 'medium', 'high', 'critical'];
const program = new Command();
program.name('skillhub').description('Manage and reproduce Agent Skills across projects.').version('0.2.0')
  .option('--cwd <directory>', 'Project root', process.cwd())
  .addOption(new Option('--scope <scope>', 'Target scope').choices(['project', 'user', 'all']))
  .option('--json', 'Machine-readable output')
  .showHelpAfterError().exitOverride();

function globalOptions(): GlobalOptions { return program.opts<GlobalOptions>(); }
function scope(defaultScope: Scope = 'project'): Scope {
  const selected = globalOptions().scope ?? defaultScope;
  if (selected === 'all') throw new SkillHubError('Choose project or user scope for this command');
  return selected;
}

function agents(value?: string): AgentId[] | undefined {
  if (value === undefined) return undefined;
  const ids = value.split(',').map((id) => id.trim());
  if (ids.some((id) => id !== 'codex' && id !== 'claude-code' && id !== 'gemini-cli')) throw new SkillHubError('Supported agents: codex, claude-code, gemini-cli');
  return ids as AgentId[];
}

function output<T extends object>(result: T, render: (data: T) => void): void {
  if (globalOptions().json) console.log(JSON.stringify({ schemaVersion: 1, ...result }, null, 2));
  else render(result);
}

function renderChanges(changes: Change[]): void {
  if (!changes.length) console.log('No deployment changes.');
  for (const change of changes) {
    console.log(`${change.action.padEnd(9)} ${change.name} → ${change.requestedAgents.join(', ')} (${change.path})`);
    if (change.visibleTo.length > 1 && change.newDigest) console.log(`  Shared directory: ${change.visibleTo.slice(0, 5).join(', ')}${change.visibleTo.length > 5 ? ` +${change.visibleTo.length - 5} registered agents` : ''}`);
  }
}

function renderFindings(findings: readonly { engine?: string; severity: string; file: string | null; line: number | null; message: string }[]) {
  for (const finding of findings) console.log(`${finding.severity.toUpperCase()} ${finding.engine ? `[${finding.engine}] ` : ''}${finding.file ?? '(Skill)'}${finding.line !== null ? `:${finding.line}` : ''} ${finding.message}`);
}

program.command('init').description('Initialize a SkillHub manifest and lockfile')
  .option('--agent <agents>', 'Default comma-separated agents')
  .option('--dry-run', 'Preview without changing files')
  .action(async (options: { agent?: string; dryRun?: boolean }) => {
    const result = await initialize(await createContext(globalOptions().cwd, scope()), agents(options.agent), !!options.dryRun);
    output(result, (data) => console.log(`${data.dryRun ? 'Would initialize' : data.alreadyInitialized ? 'Already initialized' : 'Initialized'} ${scope()} Skills for ${data.manifest.agents.join(', ')}`));
  });

scanOptions(program.command('add <source>').description('Stage, validate, lock and deploy a Skill'))
  .option('--skill <name>', 'Select one Skill from a repository')
  .option('--ref <ref>', 'GitHub branch, tag or full commit SHA')
  .option('--agent <agents>', 'Comma-separated target agents')
  .option('--dry-run', 'Preview without deploying or recording a lock')
  .option('--adopt', 'Take ownership of an existing directory with identical content')
  .option('--offline', 'Use stored content or a local source only')
  .action(async (source: string, options: ScanOptions & { skill?: string; ref?: string; agent?: string; dryRun?: boolean; adopt?: boolean; offline?: boolean }) => {
    const result = await addSkill(await createContext(globalOptions().cwd, scope()), source, { ...options, agents: agents(options.agent) });
    output(result, (data) => {
      console.log(`${!data.coverageComplete ? 'Incomplete scan; blocked' : data.policyFailed ? 'Policy blocked' : data.dryRun ? 'Plan for' : 'Locked'} ${data.skill.name} at ${data.skill.commit ?? 'local content'} (${data.skill.digest})`);
      renderChanges(data.changes);
      renderFindings(data.findings);
      for (const engine of data.audit.engines) for (const issue of engine.issues) console.log(`  ${engine.engine}: ${issue}`);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

async function inventory(defaultScope: Scope | 'all') {
  const selected = globalOptions().scope ?? defaultScope;
  const scopes: Scope[] = selected === 'all' ? ['project', 'user'] : [selected];
  const results = await Promise.all(scopes.map(async (item) => scanScope(await createContext(globalOptions().cwd, item))));
  const items = results.flatMap((result) => result.items);
  markNameConflicts(items);
  output({ scopes: results.map(({ items: _items, ...result }) => result), items }, (data) => {
    if (!data.items.length) console.log('No Skills discovered.');
    for (const item of data.items) {
      console.log(`${item.status.padEnd(13)} ${item.name} [${item.scope}/${item.agent}] ${item.path}${item.sameNameConflict ? ' (same-name conflict)' : ''}`);
      if (item.issue) console.log(`  ${item.issue}`);
    }
    for (const result of data.scopes) {
      if (result.pendingRecovery) console.log(`${result.scope}: run skillhub recover`);
      for (const warning of result.warnings) console.log(`Warning: ${warning}`);
    }
  });
}

program.command('scan').description('Discover installed Skills including external and legacy directories').action(() => inventory('all'));
program.command('list').description('List Skills and their deployment state').action(() => inventory('project'));

program.command('agents').description('Show managed and legacy Skill directories and shared visibility')
  .action(async () => {
    const selected = globalOptions().scope ?? 'all';
    const scopes: Scope[] = selected === 'all' ? ['project', 'user'] : [selected];
    const locations = (await Promise.all(scopes.map(async (item) => (await detectedLocations(await createContext(globalOptions().cwd, item))).map((location) => ({ ...location, scope: item }))))).flat();
    output({ locations }, (data) => data.locations.forEach((location) => console.log(`${location.scope}/${location.agent}${location.legacy ? ' (legacy)' : ''} [${location.detected ? 'detected' : 'available'}]: ${location.path}`)));
  });

program.command('inspect <name>').description('Inspect locked source, files and static findings')
  .action(async (name: string) => {
    const result = await inspect(await createContext(globalOptions().cwd, scope()), name);
    output(result, (data) => {
      console.log(data.name);
      if (data.locked) console.log(`${JSON.stringify(data.locked.source)}\n${data.locked.commit ?? ''} ${data.locked.digest}`);
      for (const location of data.locations) {
        console.log(`${location.status} ${location.path}`);
        for (const file of location.files ?? []) console.log(`  ${file}`);
        renderFindings(location.findings ?? []);
      }
      if (data.cached && !data.locations.some((location) => location.files)) {
        console.log('Cached files:');
        for (const file of data.cached.files) console.log(`  ${file}`);
        renderFindings(data.cached.findings);
      }
    });
  });

scanOptions(program.command('restore').description('Reconcile deployments with the fixed lockfile'))
  .option('--frozen', 'Require locked versions (always enabled)')
  .option('--dry-run', 'Preview without deployment')
  .option('--offline', 'Use cached or local content only')
  .option('--adopt', 'Take ownership of existing identical content')
  .action(async (options: ScanOptions & { frozen?: boolean; dryRun?: boolean; offline?: boolean; adopt?: boolean }) => {
    const result = await restore(await createContext(globalOptions().cwd, scope()), options);
    output(result, (data) => {
      console.log(!data.coverageComplete ? 'Incomplete scan; blocked frozen restore' : data.policyFailed ? 'Policy blocked frozen restore' : data.dryRun ? 'Frozen restore plan' : 'Frozen restore complete');
      renderChanges(data.changes);
      for (const finding of data.findings) {
        renderFindings(finding.findings);
        for (const engine of finding.audit.engines) for (const issue of engine.issues) console.log(`  ${engine.engine}: ${issue}`);
      }
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

program.command('verify').description('Verify the lockfile, actual deployments and optional risk threshold')
  .addOption(new Option('--fail-on <severity>', 'Fail when a finding meets this threshold').choices(riskThresholds).default('none'))
  .action(async (options: { failOn: RiskThreshold }) => {
    const result = await verify(await createContext(globalOptions().cwd, scope()), options.failOn);
    output(result, (data) => {
      console.log(`${data.ok ? 'Verified' : 'Verification failed'} (${data.checked} locked Skills)`);
      for (const issue of data.issues) console.log(`  ${issue}`);
      renderFindings(data.findings);
    });
    if (!result.ok) process.exitCode = result.issues.length ? 3 : 2;
  });

program.command('remove <name>').description('Remove a Skill and its owned deployments')
  .option('--dry-run', 'Preview without modifying files')
  .action(async (name: string, options: { dryRun?: boolean }) => {
    const result = await removeSkill(await createContext(globalOptions().cwd, scope()), name, !!options.dryRun);
    output(result, (data) => { console.log(`${data.dryRun ? 'Removal plan' : 'Removed'} ${data.name}`); renderChanges(data.changes); });
  });

program.command('recover').description('Recover an interrupted write transaction')
  .action(async () => {
    const result = await recover(await createContext(globalOptions().cwd, scope()));
    output(result, (data) => console.log(data.recovered ? 'Recovered interrupted transaction.' : 'No interrupted transaction.'));
  });

program.command('versions [name]').alias('history').description('Show active and historical locked versions')
  .action(async (name?: string) => {
    const result = await versions(await createContext(globalOptions().cwd, scope()), name);
    output(result, (data) => {
      if (!data.skills.length) console.log('No version history.');
      for (const skill of data.skills) {
        console.log(`${skill.name}: ${skill.current ? `current ${skill.current.commit ?? skill.current.digest}` : 'removed'}`);
        for (const record of skill.history) console.log(`  ${record.id} ${record.time} ${record.operation} ${record.skill.commit ?? record.skill.digest}${record.current ? ' [current]' : ''}${record.review ? ' [reviewed]' : ''}`);
      }
    });
  });

function scanOptions(command: Command): Command {
  return command.addOption(new Option('--engine <engine>', 'Select security scanner').choices(['builtin', 'cisco', 'both']).default('builtin'))
    .option('--scanner-path <path>', 'Path to the pinned Cisco scanner executable')
    .addOption(new Option('--fail-on <severity>', 'Block on findings at or above this severity').choices(riskThresholds).default('none'));
}

function upgradeOptions(command: Command): Command {
  return scanOptions(command).option('--dry-run', 'Preview without modifying deployments or version history')
    .option('--patch', 'Include bounded unified text patches in the report')
    .option('--adopt', 'Adopt matching unmanaged directories')
    .option('--offline', 'Use cached or local content only')
    .option('--approve <token>', 'Apply only the exact previewed and scanned change')
    .option('--require-review', 'Require a matching approval token before applying');
}

function renderUpgrade(result: Awaited<ReturnType<typeof update>>): void {
  output(result, (data) => {
    console.log(`${data.operation} ${data.applied ? 'applied' : data.dryRun ? 'preview' : 'blocked'}`);
    for (const version of data.versions) {
      console.log(`${version.after.name}: ${version.before.commit ?? version.before.digest} → ${version.after.commit ?? version.after.digest}`);
      console.log(`  Files: +${version.diff.added} ~${version.diff.modified} -${version.diff.deleted}`);
      for (const file of version.diff.files) {
        console.log(`  ${file.status.padEnd(8)} ${file.path} (${file.oldBytes} → ${file.newBytes} bytes)`);
        if (file.patch) console.log(file.patch);
        if (file.patchOmitted) console.log(`    Patch omitted: ${file.patchOmitted}`);
      }
      console.log(`  Risks: +${version.risk.introduced.length} -${version.risk.resolved.length} =${version.risk.retained.length}`);
      renderFindings(version.risk.introduced);
      for (const engine of [...version.oldAudit.engines, ...version.newAudit.engines]) for (const issue of engine.issues) console.log(`  ${engine.engine}: ${issue}`);
    }
    console.log(`Approval token: ${data.approvalToken}`);
    renderChanges(data.changes);
  });
  if (!result.coverageComplete) process.exitCode = 1;
  else if (result.policyFailed) process.exitCode = 2;
}

upgradeOptions(program.command('update [name]').description('Review and apply newer content from the configured source'))
  .option('--all', 'Update every locked Skill as one transaction')
  .option('--ref <ref>', 'Select a new GitHub branch, tag or commit')
  .action(async (name: string | undefined, options: UpdateOptions) => renderUpgrade(await update(await createContext(globalOptions().cwd, scope()), name, options)));

upgradeOptions(program.command('rollback <name>').description('Restore an earlier locked content version'))
  .option('--to <version>', 'Select a history ID, full digest or commit instead of the previous version')
  .action(async (name: string, options: RollbackOptions) => renderUpgrade(await rollback(await createContext(globalOptions().cwd, scope()), name, options)));

scanOptions(program.command('diff <name>').description('Preview an upstream or historical version and its risk changes'))
  .option('--ref <ref>', 'Preview a GitHub branch, tag or commit')
  .option('--to <version>', 'Preview a historical version')
  .option('--patch', 'Include bounded unified text patches')
  .option('--offline', 'Use cached or local content only')
  .action(async (name: string, options: UpdateOptions & RollbackOptions) => {
    if (options.to && options.ref) throw new SkillHubError('Choose --ref or --to');
    const context = await createContext(globalOptions().cwd, scope());
    renderUpgrade(options.to ? await rollback(context, name, { ...options, dryRun: true }) : await update(context, name, { ...options, dryRun: true }));
  });

scanOptions(program.command('audit [name]').description('Audit installed content with local rules and optional Cisco scanner'))
  .addOption(new Option('--format <format>', 'Output format').choices(['text', 'json', 'sarif']))
  .option('--output <path>', 'Save JSON or SARIF to a new file')
  .action(async (name: string | undefined, options: ScanOptions & { format?: 'text' | 'json' | 'sarif'; output?: string }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const report = await audit(context, name, options);
    const format = options.format ?? (globalOptions().json || options.output ? 'json' : 'text');
    if (options.output && format === 'text') throw new SkillHubError('Choose JSON or SARIF with --output');
    if (format !== 'text') {
      const result = format === 'sarif' ? auditSarif(report) : { schemaVersion: 1, ...report };
      if (options.output) {
        const path = resolve(context.cwd, options.output);
        await writeAuditReport(path, result);
        output({ path, complete: report.complete, policyFailed: report.policyFailed, integrityFailed: report.integrityFailed }, (data) => console.log(`Report saved: ${data.path}`));
      }
      else console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Audit: ${report.subjects.length} deployments, ${report.scanned} distinct contents, ${report.findingsCount} findings, coverage ${report.complete ? 'complete' : 'incomplete'}`);
      for (const subject of report.subjects) {
        console.log(`${subject.name} [${subject.agent}/${subject.status}] ${subject.path}`);
        if (subject.issue) console.log(`  ${subject.issue}`);
        for (const engine of subject.audit?.engines ?? []) for (const issue of engine.issues) console.log(`  ${engine.engine}: ${issue}`);
        renderFindings(subject.audit?.findings ?? []);
      }
      for (const issue of report.issues) console.log(`  ${issue}`);
    }
    if (!report.complete) process.exitCode = 1;
    else if (report.integrityFailed) process.exitCode = 3;
    else if (report.policyFailed) process.exitCode = 2;
  });

scanOptions(program.command('import-lock [file]').description('Import a verified Vercel v2 project lockfile'))
  .option('--agent <agents>', 'Comma-separated target Agents')
  .option('--dry-run', 'Preview without recording or deploying')
  .option('--adopt', 'Adopt matching existing copies explicitly')
  .action(async (file: string | undefined, options: ImportOptions & { agent?: string }) => {
    const result = await importVercelLock(await createContext(globalOptions().cwd, scope()), file, { ...options, agents: agents(options.agent) });
    output(result, (data) => {
      console.log(`${data.applied ? 'Imported' : 'Import preview'} ${data.imported.length} Skills from ${data.source}`);
      for (const item of data.imported) renderFindings(item.report.findings);
      renderChanges(data.changes);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

try { await program.parseAsync(process.argv); }
catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode;
  else {
    const code = error instanceof SkillHubError ? error.exitCode : 1;
    const message = errorMessage(error);
    if (globalOptions().json) console.error(JSON.stringify({ schemaVersion: 1, error: message, exitCode: code }));
    else console.error(`SkillHub: ${message}`);
    process.exitCode = code;
  }
}
