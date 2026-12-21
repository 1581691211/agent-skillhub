import { exceedsThreshold, type Finding } from '@skillhub/scanner';
import { type Context } from './context.js';
import { SkillHubError } from './errors.js';
import { readProject, serializeProject } from './metadata.js';
import { policySchema, type Policy, type RiskThreshold, type Source } from './model.js';
import { execute } from './operations.js';
import { applyTransaction } from './transaction.js';

const strictnessRank: Record<RiskThreshold, number> = {
  none: 0,
  critical: 1,
  high: 2,
  medium: 3,
  low: 4,
  info: 5,
};

/** Return the stricter of two severity thresholds so CLI flags cannot relax a committed repository policy. */
export function strictestThreshold(a?: RiskThreshold, b?: RiskThreshold): RiskThreshold {
  const left = a ?? 'none';
  const right = b ?? 'none';
  return strictnessRank[left] >= strictnessRank[right] ? left : right;
}

export function repoAllowed(repo: string, patterns: readonly string[]): boolean {
  const normalized = repo.toLowerCase();
  return patterns.some((pattern) => {
    const candidate = pattern.toLowerCase();
    if (candidate.endsWith('/*')) return normalized.startsWith(candidate.slice(0, -1));
    return normalized === candidate;
  });
}

export function evaluateSourcePolicy(policy: Policy | undefined, source: Source, name: string): string[] {
  if (!policy) return [];
  const violations: string[] = [];
  if (policy.allowedSources?.length && !policy.allowedSources.includes(source.kind)) {
    violations.push(`Policy violation (${name}): source kind '${source.kind}' is not allowed (allowed: ${policy.allowedSources.join(', ')})`);
  }
  if (source.kind === 'github' && policy.allowedRepos?.length && !repoAllowed(source.repo, policy.allowedRepos)) {
    violations.push(`Policy violation (${name}): GitHub repo '${source.repo}' is not in allowedRepos`);
  }
  return violations;
}

export interface PolicySubject {
  name: string;
  source: Source;
  findings: readonly Finding[];
  complete: boolean;
}

export interface PolicyGateResult {
  effectiveFailOn: RiskThreshold;
  coverageComplete: boolean;
  policyViolations: string[];
  policyFailed: boolean;
  allowed: boolean;
}

/** Single unified Policy-as-Code gate enforced by all mutating/deploying Core operations. */
export function evaluateMutationPolicy(
  policy: Policy | undefined,
  subjects: readonly PolicySubject[],
  requestedFailOn?: RiskThreshold,
): PolicyGateResult {
  const effectiveFailOn = strictestThreshold(policy?.maxSeverity, requestedFailOn);
  const coverageComplete = subjects.every((subject) => subject.complete);
  const policyViolations = subjects.flatMap((subject) => evaluateSourcePolicy(policy, subject.source, subject.name));
  const severityExceeded = subjects.some((subject) => exceedsThreshold(subject.findings, effectiveFailOn));
  const policyFailed = policyViolations.length > 0 || severityExceeded;
  return {
    effectiveFailOn,
    coverageComplete,
    policyViolations,
    policyFailed,
    allowed: coverageComplete && !policyFailed,
  };
}

export async function getPolicy(context: Context) {
  const project = await readProject(context);
  return { scope: context.scope, initialized: project.initialized, policy: project.manifest.policy ?? {} };
}

export async function updatePolicy(context: Context, policy: Policy | null, options: { dryRun?: boolean } = {}) {
  const parsed = policy === null ? null : policySchema.parse(policy);
  const empty = !parsed || Object.values(parsed).every((value) => value === undefined || (Array.isArray(value) && value.length === 0));
  return execute(context, options.dryRun, async () => {
    const project = await readProject(context);
    if (!project.initialized) throw new SkillHubError('Initialize the project first before configuring policy');
    if (empty) delete project.manifest.policy;
    else project.manifest.policy = parsed;
    if (!options.dryRun) {
      await applyTransaction(context, [], project.snapshot, serializeProject(project.manifest, project.lock, project.state));
    }
    return { scope: context.scope, policy: project.manifest.policy ?? {}, dryRun: !!options.dryRun, applied: !options.dryRun };
  });
}
