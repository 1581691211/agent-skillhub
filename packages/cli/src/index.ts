#!/usr/bin/env node
import { resolve } from 'node:path';
import { Command, CommanderError, Option } from 'commander';
import {
  addSkill, adoptBatch, adoptSkill, agentIds, applyCandidateInstall, applyPreset, checkUpdates, deletePreset, detectedLocations, createContext, discoverCatalog, discoverCategories, discoverSearch, driftStrategies, errorMessage, exportBundle, getPolicy, importBundle, initialize, inspect, inspectBundle, inspectCandidateSource, inspectDrift, listPresets, recover, removeSkill, removeUntrackedSkill, resolveDrift, restore, savePreset,
  scanAdoptCandidates, scanScope, setSkillAgents, setSkillEnabled, markNameConflicts, SkillHubError, updatePolicy, verify, versions, update, rollback, audit, auditSarif, writeAuditReport, importVercelLock,
  type AgentId, type BatchAdoptSelection, type Change, type CheckUpdatesOptions, type DiscoverCategory, type DriftStrategy, type LifecycleOptions, type Policy, type Scope, type UpdateOptions, type RollbackOptions, type ScanOptions, type ImportOptions, type AdoptOptions, type SyncAgentsOptions, type RemoveUntrackedOptions, type ResolveDriftOptions, type VerifyOptions,
} from '@skillhub/core';

type GlobalOptions = { cwd: string; scope?: Scope | 'all'; json?: boolean };
type RiskThreshold = 'none' | 'info' | 'low' | 'medium' | 'high' | 'critical';
const riskThresholds = ['none', 'info', 'low', 'medium', 'high', 'critical'];
const program = new Command();
program.name('skillhub').description('Manage and reproduce Agent Skills across projects.').version('0.4.0')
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
  if (ids.some((id) => !(agentIds as readonly string[]).includes(id))) throw new SkillHubError(`Supported agents: ${agentIds.join(', ')}`);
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

scanOptions(program.command('verify').description('Verify the lockfile, actual deployments, policy and optional frozen CI gate'))
  .option('--frozen', 'Strict CI gate: reject untracked Skills, drift, policy violations or incomplete audit')
  .action(async (options: VerifyOptions) => {
    const result = await verify(await createContext(globalOptions().cwd, scope()), options);
    output(result, (data) => {
      console.log(`${data.ok ? 'Verified' : 'Verification failed'}${data.frozen ? ' (frozen)' : ''} (${data.checked} locked Skills)`);
      for (const issue of data.issues) console.log(`  ${issue}`);
      for (const violation of data.policyViolations) console.log(`  ${violation}`);
      renderFindings(data.findings);
    });
    if (!result.ok) process.exitCode = !result.coverageComplete ? 1 : result.issues.length ? 3 : 2;
  });

program.command('remove <name>').description('Remove an owned Skill, or an untracked directory explicitly with --untracked')
  .option('--dry-run', 'Preview without modifying files')
  .option('--untracked', 'Explicitly delete an untracked Skill directory inside a managed Agent root')
  .option('--agent <agent>', 'Target Agent when deleting an untracked copy')
  .option('--legacy', 'Target a read-only legacy directory when using --untracked')
  .option('--no-backup', 'Skip automatic backup when deleting an untracked directory')
  .action(async (name: string, options: RemoveUntrackedOptions & { untracked?: boolean; agent?: string }) => {
    const context = await createContext(globalOptions().cwd, scope());
    if (options.untracked) {
      const fromAgent = options.agent ? agents(options.agent)?.[0] : undefined;
      const result = await removeUntrackedSkill(context, name, {
        agent: fromAgent, legacy: !!options.legacy, dryRun: !!options.dryRun, backup: options.backup,
      });
      output(result, (data) => {
        console.log(`${data.dryRun ? 'Would delete untracked' : 'Deleted untracked'} ${data.name} (${data.path})${data.backupPath ? ` — backup: ${data.backupPath}` : ''}`);
      });
      return;
    }
    const result = await removeSkill(context, name, !!options.dryRun);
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
  .option('--select <names>', 'Comma-separated subset of locked Skill names to update atomically')
  .option('--stage', 'Cache verified candidate snapshots during --dry-run for TOCTOU-safe approval')
  .option('--ref <ref>', 'Select a new GitHub branch, tag or commit')
  .action(async (name: string | undefined, options: UpdateOptions & { select?: string }) => {
    const names = options.select ? options.select.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
    renderUpgrade(await update(await createContext(globalOptions().cwd, scope()), name, { ...options, ...(names && { names }) }));
  });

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

scanOptions(program.command('adopt [name]').description('Register one or a batch of existing untracked Skills in-place into lockfile and cache'))
  .option('--batch', 'Scan and adopt untracked Skills in the active scope as one WAL transaction')
  .option('--select <names>', 'Comma-separated Skill names to include when using --batch')
  .option('--from <agent>', 'Source Agent when multiple untracked copies differ')
  .option('--legacy', 'Adopt from a read-only legacy directory')
  .option('--agent <agents>', 'Comma-separated target Agents to manage/sync')
  .option('--approve <token>', 'Approval token returned by `adopt --batch --dry-run`')
  .option('--dry-run', 'Preview without writing lockfile or deploying')
  .action(async (name: string | undefined, options: AdoptOptions & { batch?: boolean; select?: string; from?: string; agent?: string; approve?: string }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const fromAgent = options.from ? agents(options.from)?.[0] : undefined;
    const targetAgents = agents(options.agent);

    if (options.batch) {
      if (name) throw new SkillHubError('Pass either a Skill <name> or --batch, not both');
      const scanned = await scanAdoptCandidates(context);
      const requestedNames = options.select
        ? new Set(options.select.split(',').map((item) => item.trim()).filter(Boolean))
        : null;
      const adoptable = scanned.groups.filter((group) => !group.alreadyLocked);
      const chosenGroups = requestedNames
        ? adoptable.filter((group) => requestedNames.has(group.name))
        : adoptable.filter((group) => !group.conflict);
      const skippedConflicts = !requestedNames ? adoptable.filter((group) => group.conflict) : [];

      if (requestedNames) {
        const foundNames = new Set(chosenGroups.map((group) => group.name));
        const missing = [...requestedNames].filter((requested) => !foundNames.has(requested));
        if (missing.length) throw new SkillHubError(`Untracked adoptable Skill(s) not found: ${missing.join(', ')}`);
      }
      if (!chosenGroups.length) {
        output({ ...scanned, adopted: [], applied: false, dryRun: !!options.dryRun, skippedConflicts }, (data) => {
          if (data.skippedConflicts.length) {
            console.log(`Found ${data.skippedConflicts.length} same-name conflict(s) requiring explicit selection:`);
            for (const conflictGroup of data.skippedConflicts) {
              console.log(`  ${conflictGroup.name}: ${conflictGroup.variants.map((v) => `${v.primaryAgent}(${v.digest.slice(0, 14)}...)`).join(' vs ')}`);
            }
          } else {
            console.log('No untracked Skills available to adopt.');
          }
        });
        return;
      }

      const selections: BatchAdoptSelection[] = [];
      for (const group of chosenGroups) {
        if (group.conflict) {
          const matched = fromAgent
            ? group.variants.find((variant) => variant.locations.some((loc) => loc.agent === fromAgent && loc.legacy === Boolean(options.legacy)))
            : undefined;
          if (!matched) {
            throw new SkillHubError(
              `Skill ${group.name} has conflicting copies (${group.variants.map((v) => `${v.primaryAgent}:${v.digest.slice(0, 14)}`).join(' vs ')}); specify --from <agent> or adopt individually`,
            );
          }
          selections.push({
            name: group.name,
            fromAgent: matched.primaryAgent,
            legacy: matched.primaryLegacy,
            expectedDigest: matched.digest,
            ...(targetAgents && { agents: targetAgents }),
          });
        } else {
          const variant = group.variants[0]!;
          selections.push({
            name: group.name,
            fromAgent: variant.primaryAgent,
            legacy: variant.primaryLegacy,
            expectedDigest: variant.digest,
            ...(targetAgents && { agents: targetAgents }),
          });
        }
      }

      const result = await adoptBatch(context, selections, { ...options, approve: options.approve });
      output({ ...result, skippedConflicts }, (data) => {
        console.log(`${data.applied ? 'Batch adopted' : 'Batch adopt preview'} ${data.adopted.length} Skill(s)`);
        for (const item of data.adopted) {
          console.log(`  ${item.skill.name} ← ${item.adoptedFrom.path} (${item.skill.digest.slice(0, 19)}...) -> ${item.skill.agents.join(', ')}`);
          renderFindings(item.findings);
        }
        if (data.skippedConflicts.length) {
          console.log(`  Skipped ${data.skippedConflicts.length} same-name conflict(s): ${data.skippedConflicts.map((g) => g.name).join(', ')}`);
        }
        for (const violation of data.policyViolations) console.log(`  Policy violation: ${violation}`);
        renderChanges(data.changes);
        console.log(`  Approval token: ${data.approvalToken}`);
      });
      if (!result.coverageComplete) process.exitCode = 1;
      else if (result.policyFailed) process.exitCode = 2;
      return;
    }

    if (!name) throw new SkillHubError('Provide a Skill <name> or use --batch to adopt all untracked Skills');
    const result = await adoptSkill(context, name, {
      ...options, agent: fromAgent, legacy: !!options.legacy, agents: targetAgents,
    });
    output(result, (data) => {
      console.log(`${data.applied ? 'Adopted' : 'Adopt preview'} ${data.skill.name} from ${data.adoptedFrom.path} (${data.skill.digest.slice(0, 19)}...)`);
      renderFindings(data.findings);
      renderChanges(data.changes);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

scanOptions(program.command('sync <name>').description('Transactionally sync a locked Skill to the requested target Agents'))
  .requiredOption('--agent <agents>', 'Comma-separated target Agents')
  .option('--dry-run', 'Preview deployment changes without writing')
  .option('--adopt', 'Adopt matching existing copies on newly added targets')
  .option('--offline', 'Use cached or verified local content only')
  .action(async (name: string, options: SyncAgentsOptions & { agent: string }) => {
    const targetAgents = agents(options.agent)!;
    const result = await setSkillAgents(await createContext(globalOptions().cwd, scope()), name, targetAgents, options);
    output(result, (data) => {
      console.log(`${data.applied ? 'Synced' : 'Sync preview'} ${data.skill.name} → ${data.skill.agents.join(', ')}`);
      renderFindings(data.findings);
      renderChanges(data.changes);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

scanOptions(program.command('resolve <name>').description('Inspect or resolve a locally modified (drifted) Skill via WAL transaction'))
  .addOption(new Option('--strategy <strategy>', 'Resolution strategy').choices([...driftStrategies]))
  .option('--agent <agent>', 'Target Agent when multiple drifted copies exist')
  .option('--backup-dir <directory>', 'Destination folder for fork-backup strategy')
  .option('--patch', 'Include bounded text patches')
  .option('--offline', 'Use cached locked content only')
  .option('--dry-run', 'Preview diff, risk and deployment changes without writing')
  .action(async (name: string, options: ResolveDriftOptions & { strategy?: DriftStrategy; agent?: string }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const fromAgent = options.agent ? agents(options.agent)?.[0] : undefined;
    if (!options.strategy) {
      const report = await inspectDrift(context, name, { ...options, agent: fromAgent });
      output(report, (data) => {
        console.log(`Drift: ${data.name} (${data.agent}) ${data.locked.digest.slice(0, 19)}... -> ${data.diskDigest.slice(0, 19)}...`);
        console.log(`  Files: +${data.diff.added} ~${data.diff.modified} -${data.diff.deleted}, risks: +${data.risk.introduced.length} -${data.risk.resolved.length} =${data.risk.retained.length}`);
        for (const file of data.diff.files) if (file.patch) console.log(file.patch.trimEnd());
      });
      if (!report.coverageComplete) process.exitCode = 1;
      return;
    }
    const result = await resolveDrift(context, name, options.strategy, { ...options, agent: fromAgent });
    output(result, (data) => {
      console.log(`${data.applied ? 'Resolved' : 'Resolve preview'} ${data.name} via ${data.strategy}${data.backupPath ? ` (backup: ${data.backupPath})` : ''}`);
      renderFindings(data.findings);
      renderChanges(data.changes);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

program.command('disable <name>').description('Quarantine a locked Skill without deleting its lock entry or history')
  .option('--dry-run', 'Preview removal from Agent directories without writing')
  .option('--offline', 'Use cached or local content only')
  .action(async (name: string, options: LifecycleOptions) => {
    const result = await setSkillEnabled(await createContext(globalOptions().cwd, scope()), name, false, options);
    output(result, (data) => {
      console.log(`${data.applied ? 'Disabled' : 'Disable preview'} ${data.name}`);
      renderChanges(data.changes);
    });
  });

scanOptions(program.command('enable <name>').description('Re-enable a disabled locked Skill from the verified cache'))
  .option('--dry-run', 'Preview deployment without writing')
  .option('--offline', 'Use cached content only')
  .option('--adopt', 'Adopt identical pre-existing directories')
  .action(async (name: string, options: LifecycleOptions) => {
    const result = await setSkillEnabled(await createContext(globalOptions().cwd, scope()), name, true, options);
    output(result, (data) => {
      console.log(`${data.applied ? 'Enabled' : 'Enable preview'} ${data.name}`);
      renderFindings(data.findings);
      renderChanges(data.changes);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

const presetCmd = program.command('preset').description('Manage lockable Skill presets');
presetCmd.command('list').description('List saved presets')
  .action(async () => {
    const result = await listPresets(await createContext(globalOptions().cwd, scope()));
    output(result, (data) => {
      if (!data.presets.length) console.log('No presets saved.');
      for (const item of data.presets) console.log(`${item.name}: ${item.skills.join(', ') || '(none)'}`);
    });
  });
presetCmd.command('save <preset> [skills...]').description('Save a preset naming locked Skills to keep enabled')
  .option('--dry-run', 'Preview without writing manifest')
  .action(async (preset: string, skills: string[], options: { dryRun?: boolean }) => {
    const result = await savePreset(await createContext(globalOptions().cwd, scope()), preset, skills, options);
    output(result, (data) => console.log(`${data.applied ? 'Saved' : 'Would save'} preset ${data.name}: ${data.skills.join(', ') || '(none)'}`));
  });
presetCmd.command('delete <preset>').description('Delete a saved preset')
  .option('--dry-run', 'Preview without writing manifest')
  .action(async (preset: string, options: { dryRun?: boolean }) => {
    const result = await deletePreset(await createContext(globalOptions().cwd, scope()), preset, options);
    output(result, (data) => console.log(`${data.applied ? 'Deleted' : 'Would delete'} preset ${data.name}`));
  });
scanOptions(presetCmd.command('apply <preset>').description('Atomically enable preset Skills and disable others'))
  .option('--dry-run', 'Preview enable/disable plan without writing')
  .option('--offline', 'Use cached content only')
  .option('--adopt', 'Adopt identical pre-existing directories')
  .action(async (preset: string, options: LifecycleOptions) => {
    const result = await applyPreset(await createContext(globalOptions().cwd, scope()), preset, options);
    output(result, (data) => {
      console.log(`${data.applied ? 'Applied' : 'Preset preview'} ${data.preset} (enabled: ${data.enabled.length}, disabled: ${data.disabled.length})`);
      renderChanges(data.changes);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

const policyCmd = program.command('policy').description('Manage repository Policy-as-Code rules in skillhub.json');
policyCmd.command('show').description('Show the active repository policy')
  .action(async () => {
    const result = await getPolicy(await createContext(globalOptions().cwd, scope()));
    output(result, (data) => console.log(JSON.stringify(data.policy, null, 2)));
  });
policyCmd.command('set').description('Update or clear repository policy rules')
  .addOption(new Option('--max-severity <severity>', 'Maximum allowed finding severity').choices(riskThresholds))
  .option('--allow-source <kinds>', 'Comma-separated allowed sources: github,local')
  .option('--allow-repo <repos>', 'Comma-separated GitHub repo patterns: owner/repo or owner/*')
  .option('--require-review', 'Require approval token for updates and rollbacks')
  .option('--no-require-review', 'Do not require approval token by policy')
  .option('--require-complete-audit', 'Require complete audit coverage during frozen verify')
  .option('--no-require-complete-audit', 'Do not require audit during frozen verify')
  .option('--clear', 'Clear all policy rules')
  .option('--dry-run', 'Preview without writing manifest')
  .action(async (options: { maxSeverity?: RiskThreshold; allowSource?: string; allowRepo?: string; requireReview?: boolean; requireCompleteAudit?: boolean; clear?: boolean; dryRun?: boolean }) => {
    const context = await createContext(globalOptions().cwd, scope());
    let next: Policy | null = null;
    if (!options.clear) {
      const current = (await getPolicy(context)).policy;
      next = {
        ...current,
        ...(options.maxSeverity !== undefined && { maxSeverity: options.maxSeverity }),
        ...(options.allowSource !== undefined && { allowedSources: options.allowSource.split(',').map((s) => s.trim()).filter(Boolean) as Array<'github' | 'local'> }),
        ...(options.allowRepo !== undefined && { allowedRepos: options.allowRepo.split(',').map((s) => s.trim()).filter(Boolean) }),
        ...(options.requireReview !== undefined && { requireReview: options.requireReview }),
        ...(options.requireCompleteAudit !== undefined && { requireCompleteAudit: options.requireCompleteAudit }),
      };
    }
    const result = await updatePolicy(context, next, { dryRun: !!options.dryRun });
    output(result, (data) => console.log(`${data.applied ? 'Updated' : 'Would update'} policy: ${JSON.stringify(data.policy)}`));
  });

scanOptions(program.command('check-updates').description('Check locked Skills for upstream or local source changes without writing'))
  .option('--offline', 'Skip GitHub sources and check local sources only')
  .action(async (options: CheckUpdatesOptions) => {
    const result = await checkUpdates(await createContext(globalOptions().cwd, scope()), options);
    output(result, (data) => {
      console.log(`Checked ${data.checked} Skills (${data.updatesAvailable} update(s) available)`);
      for (const entry of data.results) {
        const extra = entry.status === 'update-available'
          ? ` (+${entry.diff?.added ?? 0} ~${entry.diff?.modified ?? 0} -${entry.diff?.deleted ?? 0}, risks +${entry.risk?.introduced ?? 0})`
          : entry.error ? ` (${entry.error})` : '';
        console.log(`  ${entry.name}: ${entry.status}${extra}`);
      }
    });
  });

const discoverCmd = program.command('discover').description('Browse and search the skills.sh marketplace and inspect/install verified Skill candidates');

discoverCmd.command('browse [category]').description(`Browse curated marketplace categories (${discoverCategories.join(', ')})`)
  .option('--limit <n>', 'Maximum results to return (1-50)', (value) => Number.parseInt(value, 10))
  .option('--timeout <ms>', 'Request timeout in milliseconds', (value) => Number.parseInt(value, 10))
  .action(async (category: string | undefined, options: { limit?: number; timeout?: number }) => {
    const chosen = (category ?? 'featured') as DiscoverCategory;
    if (!(discoverCategories as readonly string[]).includes(chosen)) {
      throw new SkillHubError(`Supported discover categories: ${discoverCategories.join(', ')}`);
    }
    const result = await discoverCatalog(chosen, {
      ...(Number.isFinite(options.limit) && { limit: options.limit }),
      ...(Number.isFinite(options.timeout) && { timeoutMs: options.timeout }),
    });
    output(result, (data) => {
      console.log(`Marketplace [${data.category}] (${data.catalog}, ${data.fetchedAt}) — status: ${data.status}`);
      if (data.status !== 'ok') {
        if (data.error) console.log(`  ${data.error}`);
        return;
      }
      for (const item of data.items) {
        const installs = item.installs !== undefined ? ` (${item.installs.toLocaleString()} installs)` : '';
        console.log(`  ${item.source}${installs}${item.url ? `  ${item.url}` : ''}`);
      }
    });
    if (result.status === 'offline' || result.status === 'timeout' || result.status === 'error') process.exitCode = 1;
  });

discoverCmd.command('search <query>').description('Search the public skills.sh catalog')
  .option('--limit <n>', 'Maximum results to return (1-50)', (value) => Number.parseInt(value, 10))
  .option('--owner <owner>', 'Filter results by GitHub owner')
  .option('--timeout <ms>', 'Request timeout in milliseconds', (value) => Number.parseInt(value, 10))
  .action(async (query: string, options: { limit?: number; owner?: string; timeout?: number }) => {
    const result = await discoverSearch(query, {
      ...(Number.isFinite(options.limit) && { limit: options.limit }),
      ...(options.owner && { owner: options.owner }),
      ...(Number.isFinite(options.timeout) && { timeoutMs: options.timeout }),
    });
    output(result, (data) => {
      console.log(`Catalog: ${data.catalog} (${data.fetchedAt}) — status: ${data.status}`);
      if (data.status !== 'ok') {
        if (data.error) console.log(`  ${data.error}`);
        if (data.status === 'offline' || data.status === 'timeout' || data.status === 'error') {
          console.log('  Tip: inspect a GitHub repository directly via `skillhub discover inspect github:owner/repo` or a local folder.');
        } else {
          console.log('  No matching Skills found.');
        }
        return;
      }
      for (const item of data.items) {
        const installs = item.installs !== undefined ? ` (${item.installs} installs)` : '';
        console.log(`  ${item.source} [${item.match}]${installs}${item.url ? `  ${item.url}` : ''}`);
      }
    });
    if (result.status === 'offline' || result.status === 'timeout' || result.status === 'error') process.exitCode = 1;
  });

scanOptions(discoverCmd.command('inspect <source>').description('Inspect a GitHub repo, owner/repo@skill, or local folder candidate before installing'))
  .option('--skill <name>', 'Select a Skill when a repository contains multiple Skills')
  .option('--ref <ref>', 'GitHub branch, tag or commit')
  .option('--commit <sha>', 'Exact GitHub commit SHA to pin')
  .option('--agent <agents>', 'Comma-separated target Agents')
  .option('--adopt', 'Adopt matching existing directories')
  .option('--offline', 'Do not access remote GitHub repositories')
  .option('--stage', 'Cache the verified immutable snapshot in content-addressed storage for token-bound installation')
  .action(async (source: string, options: ScanOptions & { skill?: string; ref?: string; commit?: string; agent?: string; adopt?: boolean; offline?: boolean; stage?: boolean }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const result = await inspectCandidateSource(context, source, {
      ...options,
      agents: agents(options.agent),
      stage: Boolean(options.stage),
    });
    output(result, (data) => {
      if (data.status === 'select-skill') {
        console.log(`Multiple Skills found in ${data.source.kind === 'github' ? data.source.repo : data.source.path}${data.commit ? ` (${data.commit.slice(0, 12)})` : ''}:`);
        for (const item of data.availableSkills) {
          console.log(`  ${item.name} (${item.path})${item.description ? ` — ${item.description}` : ''}`);
        }
        if (data.policyViolations.length) {
          for (const violation of data.policyViolations) console.log(`  Policy violation: ${violation}`);
        }
        console.log('  Re-run with --skill <name> to inspect a specific candidate.');
        return;
      }
      console.log(`Candidate: ${data.skill.name} (${data.skill.digest.slice(0, 19)}...${data.skill.commit ? ` @ ${data.skill.commit.slice(0, 12)}` : ''})`);
      console.log(`  Files: ${data.evidence.staticSignals.fileCount} (${data.evidence.staticSignals.totalBytes} bytes), scripts: ${data.evidence.staticSignals.scriptFiles.length}, hooks: ${data.evidence.staticSignals.hookFiles.length}`);
      console.log(`  Coverage: ${data.coverageComplete ? 'complete' : 'incomplete'}, policy: ${data.policyFailed ? 'blocked' : 'allowed'}${data.staged ? ' [staged]' : ' [read-only]'}`);
      if (data.conflictReason) console.log(`  Conflict: ${data.conflictReason}`);
      for (const violation of data.policyViolations) console.log(`  Policy violation: ${violation}`);
      for (const highlight of data.evidence.highlights) console.log(`  Highlight [${highlight.kind}]: ${highlight.label} — ${highlight.detail}`);
      renderFindings(data.findings);
      renderChanges(data.changes);
      console.log(`  Approval token: ${data.approvalToken}`);
    });
    if (result.status === 'ready') {
      if (!result.coverageComplete) process.exitCode = 1;
      else if (result.policyFailed || result.conflictReason) process.exitCode = 2;
    } else if (result.policyViolations.length) {
      process.exitCode = 2;
    }
  });

scanOptions(discoverCmd.command('install <source>').description('Install a reviewed Skill candidate snapshot with token-bound verification'))
  .option('--skill <name>', 'Skill name to install')
  .option('--ref <ref>', 'GitHub branch, tag or commit')
  .option('--commit <sha>', 'Exact GitHub commit SHA from preview')
  .option('--digest <digest>', 'Exact SHA-256 content digest from preview')
  .option('--path <subpath>', 'Skill path inside source from preview')
  .option('--approve <token>', 'Approval token returned by `discover inspect --stage`')
  .option('--agent <agents>', 'Comma-separated target Agents')
  .option('--adopt', 'Adopt matching existing directories')
  .option('--dry-run', 'Preview candidate without writing files or lock metadata')
  .option('--yes', 'Inspect, stage, and immediately apply the verified candidate snapshot')
  .action(async (source: string, options: ScanOptions & { skill?: string; ref?: string; commit?: string; digest?: string; path?: string; approve?: string; agent?: string; adopt?: boolean; dryRun?: boolean; yes?: boolean }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const targetAgents = agents(options.agent);
    if (options.approve) {
      if (!options.skill || !options.digest || !options.path) {
        throw new SkillHubError('--approve requires --skill, --digest, and --path from `discover inspect --stage`');
      }
      const result = await applyCandidateInstall(context, {
        ...options,
        source,
        skill: options.skill,
        commit: options.commit,
        digest: options.digest,
        path: options.path,
        approve: options.approve,
        agents: targetAgents,
        allowPinnedRefetch: true,
      });
      output(result, (data) => {
        console.log(`${data.applied ? 'Installed candidate' : 'Candidate install preview'} ${data.skill.name} (${data.skill.digest.slice(0, 19)}...)`);
        renderFindings(data.findings);
        renderChanges(data.changes);
      });
      if (!result.coverageComplete) process.exitCode = 1;
      else if (result.policyFailed) process.exitCode = 2;
      return;
    }

    const preview = await inspectCandidateSource(context, source, {
      ...options,
      agents: targetAgents,
      stage: Boolean(options.yes && !options.dryRun),
    });
    if (preview.status === 'select-skill') {
      output(preview, (data) => {
        console.log(`Choose one Skill with --skill: ${data.availableSkills.map((item) => item.name).join(', ')}`);
      });
      process.exitCode = 1;
      return;
    }
    if (options.dryRun || !options.yes) {
      output(preview, (data) => {
        console.log(`Candidate preview: ${data.skill.name} (${data.skill.digest.slice(0, 19)}...) — pass --yes to install or re-run inspect with --stage`);
        if (data.conflictReason) console.log(`  Conflict: ${data.conflictReason}`);
        renderFindings(data.findings);
        renderChanges(data.changes);
        console.log(`  Approval token: ${data.approvalToken}`);
      });
      if (!preview.coverageComplete) process.exitCode = 1;
      else if (preview.policyFailed || preview.conflictReason) process.exitCode = 2;
      return;
    }
    if (!preview.allowed) {
      output(preview, (data) => {
        console.log(`Blocked installing ${data.skill.name}: ${data.conflictReason ?? data.policyViolations.join('; ') ?? 'policy check failed'}`);
        renderFindings(data.findings);
      });
      process.exitCode = !preview.coverageComplete ? 1 : 2;
      return;
    }
    const installed = await applyCandidateInstall(context, {
      ...options,
      source,
      skill: preview.skill.name,
      commit: preview.skill.commit,
      digest: preview.skill.digest,
      path: preview.skill.path,
      approve: preview.approvalToken,
      agents: targetAgents,
    });
    output(installed, (data) => {
      console.log(`${data.applied ? 'Installed candidate' : 'Blocked candidate'} ${data.skill.name} (${data.skill.digest.slice(0, 19)}...)`);
      renderFindings(data.findings);
      renderChanges(data.changes);
    });
    if (!installed.coverageComplete) process.exitCode = 1;
    else if (installed.policyFailed) process.exitCode = 2;
  });

const bundleCmd = program.command('bundle').description('Export, inspect, and offline-import portable .skillhub.zip bundles');

scanOptions(bundleCmd.command('export <file>').description('Export locked Skills and SHA-256 content trees into a portable .skillhub.zip archive'))
  .option('--select <names>', 'Comma-separated subset of locked Skill names to export')
  .option('--no-policy', 'Do not include repository policy in the bundle')
  .option('--no-presets', 'Do not include saved presets in the bundle')
  .option('--overwrite', 'Overwrite an existing bundle file')
  .option('--dry-run', 'Scan and preview bundle contents without writing the archive')
  .action(async (file: string, options: ScanOptions & { select?: string; policy?: boolean; presets?: boolean; overwrite?: boolean; dryRun?: boolean }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const outputPath = resolve(context.cwd, file);
    const names = options.select ? options.select.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
    const result = await exportBundle(context, outputPath, {
      ...options,
      ...(names && { names }),
      includePolicy: options.policy !== false,
      includePresets: options.presets !== false,
    });
    output(result, (data) => {
      console.log(`${data.written ? 'Exported' : 'Export preview'} ${data.skills.length} Skill(s) -> ${data.outputPath} (${data.bytes} bytes)`);
      for (const item of data.skills) {
        const flags = [item.originKind, item.enabled ? 'enabled' : 'disabled', ...(item.secretFindingsCount ? [`${item.secretFindingsCount} secret finding(s)`] : [])];
        console.log(`  ${item.name} (${item.digest.slice(0, 19)}...) [${flags.join(', ')}]`);
      }
      renderFindings(data.findings);
    });
    if (!result.coverageComplete) process.exitCode = 1;
  });

scanOptions(bundleCmd.command('inspect <file>').description('Verify and security-preview a .skillhub.zip bundle without writing'))
  .option('--select <names>', 'Comma-separated subset of bundle Skills to preview')
  .option('--agent <agents>', 'Override target Agents')
  .option('--adopt', 'Adopt matching existing unmanaged directories')
  .option('--apply-policy', 'Preview applying bundle policy when target workspace has no policy')
  .action(async (file: string, options: ScanOptions & { select?: string; agent?: string; adopt?: boolean; applyPolicy?: boolean }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const bundlePath = resolve(context.cwd, file);
    const names = options.select ? options.select.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
    const result = await inspectBundle(context, bundlePath, {
      ...options,
      ...(names && { names }),
      agents: agents(options.agent),
      applyBundlePolicy: Boolean(options.applyPolicy),
    });
    output(result, (data) => {
      console.log(`Bundle: ${data.bundlePath} (v${data.formatVersion}, ${data.skills.length} Skill(s), coverage ${data.coverageComplete ? 'complete' : 'incomplete'})`);
      for (const item of data.skills) {
        console.log(`  ${item.skill.name} [${item.originKind}] (${item.skill.digest.slice(0, 19)}...) -> ${item.skill.agents.join(', ')}`);
        renderFindings(item.findings);
      }
      for (const msg of data.conflicts) console.log(`  Conflict: ${msg}`);
      for (const violation of data.policyViolations) console.log(`  Policy violation: ${violation}`);
      renderChanges(data.changes);
      console.log(`  Approval token: ${data.approvalToken}`);
    });
    if (!result.coverageComplete) process.exitCode = 1;
    else if (result.policyFailed) process.exitCode = 2;
  });

scanOptions(bundleCmd.command('import <file>').description('Offline-import a verified .skillhub.zip bundle via one atomic WAL transaction'))
  .option('--select <names>', 'Comma-separated subset of bundle Skills to import')
  .option('--agent <agents>', 'Override target Agents')
  .option('--adopt', 'Adopt matching existing unmanaged directories')
  .option('--apply-policy', 'Apply bundle policy if the target workspace has no active policy')
  .option('--approve <token>', 'Approval token returned by `bundle inspect`')
  .option('--dry-run', 'Preview without writing lockfile or deploying')
  .action(async (file: string, options: ScanOptions & { select?: string; agent?: string; adopt?: boolean; applyPolicy?: boolean; approve?: string; dryRun?: boolean }) => {
    const context = await createContext(globalOptions().cwd, scope());
    const bundlePath = resolve(context.cwd, file);
    const names = options.select ? options.select.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
    const result = await importBundle(context, bundlePath, {
      ...options,
      ...(names && { names }),
      agents: agents(options.agent),
      applyBundlePolicy: Boolean(options.applyPolicy),
    });
    output(result, (data) => {
      console.log(`${data.applied ? 'Imported bundle' : 'Bundle import preview'} (${data.skills.length} Skill(s))`);
      for (const item of data.skills) renderFindings(item.findings);
      for (const violation of data.policyViolations) console.log(`  Policy violation: ${violation}`);
      renderChanges(data.changes);
      console.log(`  Approval token: ${data.approvalToken}`);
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
