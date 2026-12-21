import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanBuiltin, scanCisco, exceedsThreshold, type EngineResult, type EngineSelection, type Finding, type Severity } from '@skillhub/scanner';
import { type Context } from './context.js';
import { errorMessage, SkillHubError } from './errors.js';
import { assertSafeDirectory, portablePath, readTree, validateName, writeTree, type SkillTree } from './files.js';
import { scanScope } from './inventory.js';

export interface ScanOptions { engine?: EngineSelection; scannerPath?: string; failOn?: Severity | 'none' }
export interface TreeAudit { digest: string; engines: EngineResult[]; findings: Finding[]; complete: boolean }

export async function auditTree(tree: SkillTree, name: string, options: ScanOptions = {}): Promise<TreeAudit> {
  validateName(name);
  const engines: EngineResult[] = [];
  const selection = options.engine ?? 'builtin';
  if (!['builtin', 'cisco', 'both'].includes(selection)) throw new SkillHubError('Unknown scanner selection');
  if (selection === 'builtin' || selection === 'both') engines.push(scanBuiltin(tree.files));
  if (selection === 'cisco' || selection === 'both') {
    const stage = await mkdtemp(join(tmpdir(), 'skillhub-audit-'));
    try {
      const directory = join(stage, name);
      await writeTree(directory, tree);
      engines.push(await scanCisco(directory, join(stage, 'report.json'), name, options.scannerPath));
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  return { digest: tree.digest, engines, findings: engines.flatMap((engine) => engine.findings), complete: engines.every((engine) => engine.complete) };
}

export interface RiskDelta { introduced: Finding[]; resolved: Finding[]; retained: Finding[] }
function findingKey(finding: Finding): string { return JSON.stringify([finding.engine, finding.rule, finding.severity, finding.file, finding.message]); }
export function compareFindings(before: Finding[], after: Finding[]): RiskDelta {
  const remaining = new Map<string, Finding[]>();
  for (const finding of before) {
    const key = findingKey(finding);
    const group = remaining.get(key) ?? [];
    group.push(finding);
    remaining.set(key, group);
  }
  const introduced: Finding[] = [];
  const retained: Finding[] = [];
  for (const finding of after) {
    const match = remaining.get(findingKey(finding))?.pop();
    if (!match) introduced.push(finding);
    else retained.push(finding);
  }
  return { introduced, resolved: [...remaining.values()].flat(), retained };
}

interface AuditSubject {
  name: string;
  agent: string;
  path: string;
  status: string;
  digest?: string;
  expectedDigest?: string;
  audit?: TreeAudit;
  issue?: string;
}
export async function audit(context: Context, name?: string, options: ScanOptions = {}) {
  if (name) validateName(name);
  const inventory = await scanScope(context);
  const subjects: AuditSubject[] = [];
  const reports = new Map<string, TreeAudit>();
  for (const item of inventory.items.filter((entry) => !name || entry.name === name)) {
    const subject: AuditSubject = { name: item.name, agent: item.agent, path: item.path, status: item.status, digest: item.digest, expectedDigest: item.expectedDigest };
    if (!item.digest) subject.issue = item.issue ?? `Skill content is ${item.status}`;
    else {
      try {
        await assertSafeDirectory(context.root, item.path);
        const tree = await readTree(item.path);
        if (tree.digest !== item.digest) throw new SkillHubError('Skill changed while scanning');
        let report = reports.get(tree.digest);
        if (!report) {
          report = await auditTree(tree, item.name, options);
          reports.set(tree.digest, report);
        }
        subject.audit = report;
      } catch (error) { subject.issue = errorMessage(error); }
    }
    subjects.push(subject);
  }
  if (name && !subjects.length) throw new SkillHubError(`Skill was not found: ${name}`);
  const issues = [...inventory.warnings];
  if (inventory.pendingRecovery) issues.push('An interrupted transaction requires recovery');
  const findings = subjects.flatMap((subject) => subject.audit?.findings ?? []);
  const complete = !issues.length && subjects.every((subject) => !!subject.audit?.complete && !subject.issue);
  const integrityFailed = subjects.some((subject) => ['modified', 'missing', 'invalid', 'stale'].includes(subject.status) || (!!subject.expectedDigest && (subject.expectedDigest !== subject.digest || subject.status !== 'tracked')));
  const threshold = options.failOn ?? 'none';
  const policyFailed = exceedsThreshold(findings, threshold);
  return { scope: context.scope, root: context.root, complete, integrityFailed, policyFailed, ok: complete && !integrityFailed && !policyFailed, threshold, issues, subjects, findingsCount: findings.length, scanned: reports.size };
}

export type AuditReport = Awaited<ReturnType<typeof audit>>;

function artifactUri(root: string, path: string): string {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\')) return pathToFileURL(path).href;
  return portablePath(rel).split('/').map(encodeURIComponent).join('/');
}

export function auditSarif(report: AuditReport) {
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  const results = report.subjects.flatMap((subject) => (subject.audit?.findings ?? []).map((finding) => {
    const ruleId = `${finding.engine}:${finding.rule}`;
    rules.set(ruleId, { id: ruleId, shortDescription: { text: finding.message } });
    const level = finding.severity === 'critical' || finding.severity === 'high' ? 'error' : finding.severity === 'medium' ? 'warning' : 'note';
    return {
      ruleId, level, message: { text: finding.message },
      ...(finding.file && { locations: [{ physicalLocation: { artifactLocation: { uri: artifactUri(report.root, resolve(subject.path, finding.file)) }, ...(finding.line !== null && { region: { startLine: finding.line } }) } }] }),
      properties: { skill: subject.name, agent: subject.agent, digest: subject.digest, engine: finding.engine },
    };
  }));
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{ tool: { driver: { name: 'SkillHub', version: '0.3.0', rules: [...rules.values()] } }, results,
      invocations: [{ executionSuccessful: report.complete, toolExecutionNotifications: [...report.issues, ...report.subjects.flatMap((subject) => [subject.issue, ...(subject.audit?.engines.flatMap((engine) => engine.issues) ?? [])].filter((issue): issue is string => !!issue))].map((issue) => ({ level: 'error', message: { text: issue } })) }],
      properties: { coverageComplete: report.complete, integrityFailed: report.integrityFailed, policyFailed: report.policyFailed, scanned: report.scanned } }],
  };
}

export async function writeAuditReport(path: string, report: object): Promise<void> {
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
}
