#!/usr/bin/env node
import { Command, CommanderError, Option } from 'commander';
import {
  addSkill, detectedLocations, createContext, errorMessage, initialize, inspect, recover, removeSkill, restore,
  scanScope, markNameConflicts, SkillHubError, verify, type AgentId, type Change, type Scope,
} from '@skillhub/core';

type GlobalOptions = { cwd: string; scope?: Scope | 'all'; json?: boolean };
type RiskThreshold = 'none' | 'info' | 'medium' | 'high';
const program = new Command();
program.name('skillhub').description('Manage and reproduce Agent Skills across projects.').version('0.1.0')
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
  if (ids.some((id) => id !== 'codex' && id !== 'claude-code')) throw new SkillHubError('Supported MVP agents: codex, claude-code');
  return ids as AgentId[];
}

function output<T extends object>(result: T, render: (data: T) => void): void {
  if (globalOptions().json) console.log(JSON.stringify({ schemaVersion: 1, ...result }, null, 2));
  else render(result);
}

function renderChanges(changes: Change[]): void {
  if (!changes.length) console.log('No deployment changes.');
  for (const change of changes) {
    console.log(`${change.action.padEnd(9)} ${change.name} → ${change.agent} (${change.path})`);
    if (change.visibleTo.length > 1 && change.newDigest) console.log(`  Shared directory: ${change.visibleTo.slice(0, 5).join(', ')}${change.visibleTo.length > 5 ? ` +${change.visibleTo.length - 5} registered agents` : ''}`);
  }
}

function renderFindings(findings: readonly { severity: string; file: string; line: number; message: string }[]) {
  for (const finding of findings) console.log(`${finding.severity.toUpperCase()} ${finding.file}:${finding.line} ${finding.message}`);
}

program.command('init').description('Initialize a SkillHub manifest and lockfile')
  .option('--agent <agents>', 'Default comma-separated agents')
  .option('--dry-run', 'Preview without changing files')
  .action(async (options: { agent?: string; dryRun?: boolean }) => {
    const result = await initialize(await createContext(globalOptions().cwd, scope()), agents(options.agent), !!options.dryRun);
    output(result, (data) => console.log(`${data.dryRun ? 'Would initialize' : data.alreadyInitialized ? 'Already initialized' : 'Initialized'} ${scope()} Skills for ${data.manifest.agents.join(', ')}`));
  });

program.command('add <source>').description('Stage, validate, lock and deploy a Skill')
  .option('--skill <name>', 'Select one Skill from a repository')
  .option('--ref <ref>', 'GitHub branch, tag or full commit SHA')
  .option('--agent <agents>', 'Comma-separated target agents')
  .option('--dry-run', 'Preview without deploying or recording a lock')
  .option('--adopt', 'Take ownership of an existing directory with identical content')
  .option('--offline', 'Use stored content or a local source only')
  .addOption(new Option('--fail-on <severity>', 'Block installation when a finding meets this threshold').choices(['none', 'info', 'medium', 'high']).default('none'))
  .action(async (source: string, options: { skill?: string; ref?: string; agent?: string; dryRun?: boolean; adopt?: boolean; offline?: boolean; failOn: RiskThreshold }) => {
    const result = await addSkill(await createContext(globalOptions().cwd, scope()), source, { ...options, agents: agents(options.agent) });
    output(result, (data) => {
      console.log(`${data.policyFailed ? 'Policy blocked' : data.dryRun ? 'Plan for' : 'Locked'} ${data.skill.name} at ${data.skill.commit ?? 'local content'} (${data.skill.digest})`);
      renderChanges(data.changes);
      renderFindings(data.findings);
    });
    if (result.policyFailed) process.exitCode = 2;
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

program.command('restore').description('Reconcile deployments with the fixed lockfile')
  .option('--frozen', 'Require locked versions (always enabled)')
  .option('--dry-run', 'Preview without deployment')
  .option('--offline', 'Use cached or local content only')
  .option('--adopt', 'Take ownership of existing identical content')
  .addOption(new Option('--fail-on <severity>', 'Block restoration when a finding meets this threshold').choices(['none', 'info', 'medium', 'high']).default('none'))
  .action(async (options: { frozen?: boolean; dryRun?: boolean; offline?: boolean; adopt?: boolean; failOn: RiskThreshold }) => {
    const result = await restore(await createContext(globalOptions().cwd, scope()), options);
    output(result, (data) => { console.log(data.policyFailed ? 'Policy blocked frozen restore' : data.dryRun ? 'Frozen restore plan' : 'Frozen restore complete'); renderChanges(data.changes); data.findings.forEach((finding) => renderFindings(finding.findings)); });
    if (result.policyFailed) process.exitCode = 2;
  });

program.command('verify').description('Verify the lockfile, actual deployments and optional risk threshold')
  .addOption(new Option('--fail-on <severity>', 'Fail when a finding meets this threshold').choices(['none', 'info', 'medium', 'high']).default('none'))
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
