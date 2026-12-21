import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SCANNER_VERSION, type Finding } from '@skillhub/scanner';
import { searchSkills } from 'skills';
import { auditTree, summarizeRiskHighlights, type RiskHighlight, type ScanOptions, type TreeAudit } from './audit.js';
import { type Context } from './context.js';
import { planDeployment, type Change } from './deployment.js';
import { decodeText, type FileChange } from './diff.js';
import { conflict, errorMessage, SkillHubError } from './errors.js';
import { DIGEST_PATTERN, validateName, validName, type SkillTree } from './files.js';
import { recordVersion } from './history.js';
import { readProject, serializeProject } from './metadata.js';
import { repoSchema, type AgentId, type LockedSkill, type Policy, type Review, type RiskThreshold, type Source } from './model.js';
import { execute, setLocked, uniqueAgents } from './operations.js';
import { evaluateMutationPolicy, evaluateSourcePolicy } from './policy.js';
import { parseSkill, type SkillMetadata } from './skill.js';
import { acquireSkill, listSourceSkills, parseSourceInput, splitRepoSkillShorthand, type SourceSkillEntry } from './sources.js';
import { cacheTree, readObject } from './store.js';
import { applyTransaction } from './transaction.js';

export type DiscoverCatalogStatus = 'ok' | 'empty' | 'offline' | 'timeout' | 'error';

export interface DiscoverSearchItem {
  name: string;
  source: string;
  repo: string;
  skill: string;
  match: 'exact' | 'partial';
  installs?: number;
  url?: string;
  description?: string;
}

export interface DiscoverSearchResult {
  query: string;
  catalog: 'skills.sh';
  fetchedAt: string;
  status: DiscoverCatalogStatus;
  items: DiscoverSearchItem[];
  error?: string;
}

export const discoverCategories = ['featured', 'frontend', 'review', 'testing', 'security', 'browser', 'cloud'] as const;
export type DiscoverCategory = typeof discoverCategories[number];

const CATEGORY_QUERIES: Record<DiscoverCategory, readonly string[]> = {
  featured: ['skill', 'design', 'review', 'browser'],
  frontend: ['react', 'design', 'frontend'],
  review: ['review', 'git'],
  testing: ['test', 'playwright'],
  security: ['security', 'audit'],
  browser: ['browser', 'automation'],
  cloud: ['python', 'docker', 'azure'],
};

export interface DiscoverCatalogResult {
  category: DiscoverCategory;
  catalog: 'skills.sh';
  fetchedAt: string;
  status: DiscoverCatalogStatus;
  items: DiscoverSearchItem[];
  error?: string;
}

export type DiscoverSearcher = (
  query: string,
  options?: { limit?: number; owner?: string; signal?: AbortSignal },
) => Promise<{
  skills: readonly {
    name: string;
    source: string;
    match: 'exact' | 'partial';
    installs?: number;
    url?: string;
  }[];
}>;

export interface DiscoverSearchOptions {
  limit?: number;
  owner?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  searcher?: DiscoverSearcher;
}

const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;
const DEFAULT_SEARCH_TIMEOUT_MS = 15_000;
const SCRIPT_EXT = /\.(?:sh|bash|zsh|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|exe)$/i;
const HOOK_PATH = /(?:^|\/)(?:hooks?|pre-commit|post-install|\.claude|\.codex|\.gemini)(?:\/|\.|$)/i;

function parseCatalogItem(raw: {
  name: string;
  source: string;
  match: 'exact' | 'partial';
  installs?: number;
  url?: string;
}): DiscoverSearchItem | null {
  const sourceText = typeof raw.source === 'string' ? raw.source.trim() : '';
  const atIndex = sourceText.lastIndexOf('@');
  const repoPart = (atIndex > 0 ? sourceText.slice(0, atIndex) : sourceText).replace(/\.git$/, '');
  const skillPart = (atIndex > 0 ? sourceText.slice(atIndex + 1) : raw.name ?? '').trim();
  const parsedRepo = repoSchema.safeParse(repoPart);
  if (!parsedRepo.success || !validName(skillPart)) return null;
  const repo = parsedRepo.data.toLowerCase();
  const url = typeof raw.url === 'string' && /^https:\/\/skills\.sh\//i.test(raw.url) ? raw.url : undefined;
  return {
    name: raw.name || skillPart,
    source: `${repo}@${skillPart}`,
    repo,
    skill: skillPart,
    match: raw.match === 'exact' ? 'exact' : 'partial',
    ...(typeof raw.installs === 'number' && Number.isFinite(raw.installs) && { installs: raw.installs }),
    ...(url && { url }),
  };
}

function classifySearchError(error: unknown, timedOut: boolean): DiscoverCatalogStatus {
  if (timedOut) return 'timeout';
  const text = errorMessage(error).toLowerCase();
  if (/enotfound|eai_again|enetunreach|econnrefused|econnreset|offline|fetch failed|network|socket/i.test(text)) {
    return 'offline';
  }
  if (/timeout|timed out|abort/i.test(text)) return 'timeout';
  return 'error';
}

/** Query the public skills.sh catalog via the installed Vercel skills SDK with recoverable failure states. */
export async function discoverSearch(query: string, options: DiscoverSearchOptions = {}): Promise<DiscoverSearchResult> {
  const trimmed = query.trim();
  if (!trimmed) throw new SkillHubError('Search query cannot be empty');
  const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.trunc(options.limit ?? DEFAULT_SEARCH_LIMIT)));
  const timeoutMs = Math.max(500, Math.trunc(options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS));
  const fetchedAt = new Date().toISOString();
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const searcher: DiscoverSearcher = options.searcher ?? searchSkills;
    const response = await searcher(trimmed, {
      limit,
      ...(options.owner && { owner: options.owner }),
      signal: controller.signal,
    });
    const seen = new Set<string>();
    const items: DiscoverSearchItem[] = [];
    for (const raw of response.skills ?? []) {
      const item = parseCatalogItem(raw);
      if (!item || seen.has(item.source)) continue;
      seen.add(item.source);
      items.push(item);
    }
    return {
      query: trimmed,
      catalog: 'skills.sh',
      fetchedAt,
      status: items.length ? 'ok' : 'empty',
      items,
    };
  } catch (error) {
    if (options.signal?.aborted && !timedOut) {
      return { query: trimmed, catalog: 'skills.sh', fetchedAt, status: 'error', items: [], error: 'Search cancelled' };
    }
    const status = classifySearchError(error, timedOut);
    const message = timedOut ? `Catalog search timed out after ${timeoutMs}ms` : errorMessage(error);
    return { query: trimmed, catalog: 'skills.sh', fetchedAt, status, items: [], error: message };
  } finally {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
  }
}

/** Browse curated marketplace categories from skills.sh, ranked by install count with automatic deduplication. */
export async function discoverCatalog(
  category: DiscoverCategory = 'featured',
  options: Omit<DiscoverSearchOptions, 'owner'> = {},
): Promise<DiscoverCatalogResult> {
  const queries = CATEGORY_QUERIES[category] ?? CATEGORY_QUERIES.featured;
  const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.trunc(options.limit ?? 24)));
  const perQueryLimit = Math.min(20, Math.max(8, Math.ceil(limit / queries.length) + 6));
  const fetchedAt = new Date().toISOString();

  const responses = await Promise.all(
    queries.map((query) => discoverSearch(query, { ...options, limit: perQueryLimit })),
  );

  const merged = new Map<string, DiscoverSearchItem>();
  for (const response of responses) {
    for (const item of response.items) {
      const existing = merged.get(item.source);
      if (!existing || (item.installs ?? 0) > (existing.installs ?? 0)) {
        merged.set(item.source, item);
      }
    }
  }

  const items = [...merged.values()]
    .sort((a, b) => (b.installs ?? 0) - (a.installs ?? 0) || a.name.localeCompare(b.name))
    .slice(0, limit);

  if (items.length > 0) {
    return { category, catalog: 'skills.sh', fetchedAt, status: 'ok', items };
  }
  const failed = responses.find((response) => response.status === 'offline' || response.status === 'timeout' || response.status === 'error');
  if (failed) {
    return { category, catalog: 'skills.sh', fetchedAt, status: failed.status, items: [], error: failed.error };
  }
  return { category, catalog: 'skills.sh', fetchedAt, status: 'empty', items: [] };
}

const SKILLS_SH_PAGE_PATTERN = /^https:\/\/skills\.sh\/[a-zA-Z0-9_.\-/]{3,220}$/;
const DESCRIPTION_CACHE = new Map<string, string>();
const DESCRIPTION_MAX_HEAD_BYTES = 24 * 1024;
const GENERIC_SITE_DESCRIPTION = /^the open agent skills ecosystem\.?$/i;

export type DiscoverHtmlFetcher = (url: string, signal?: AbortSignal) => Promise<string>;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#([0-9]+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractMetaDescription(html: string): string | undefined {
  const match =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html) ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(html) ??
    /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i.exec(html) ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i.exec(html);
  if (!match?.[1]) return undefined;
  const decoded = decodeHtmlEntities(match[1]);
  if (!decoded || decoded.length < 4 || GENERIC_SITE_DESCRIPTION.test(decoded)) return undefined;
  return decoded.slice(0, 320);
}

async function fetchPageHead(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal, redirect: 'follow' });
  if (!response.ok || !response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let head = '';
  let totalBytes = 0;
  try {
    while (totalBytes < DESCRIPTION_MAX_HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      head += decoder.decode(value, { stream: true });
      if (head.includes('</head>')) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return head;
}

export interface DiscoverDescriptionTarget {
  source: string;
  url: string;
}

export interface DiscoverDescriptionsOptions {
  timeoutMs?: number;
  concurrency?: number;
  fetcher?: DiscoverHtmlFetcher;
}

/**
 * Fetch official SKILL.md descriptions from allowlisted skills.sh detail page <head> metadata
 * with streaming early-abort, concurrency cap, and in-memory caching.
 */
export async function discoverDescriptions(
  targets: readonly DiscoverDescriptionTarget[],
  options: DiscoverDescriptionsOptions = {},
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const pending: DiscoverDescriptionTarget[] = [];
  const useCache = !options.fetcher;

  for (const target of targets.slice(0, 30)) {
    if (!target.source || !SKILLS_SH_PAGE_PATTERN.test(target.url)) continue;
    if (useCache) {
      const cached = DESCRIPTION_CACHE.get(target.source);
      if (cached) {
        result[target.source] = cached;
        continue;
      }
    }
    pending.push(target);
  }

  if (!pending.length) return result;

  const concurrency = Math.min(8, Math.max(1, Math.trunc(options.concurrency ?? 6)));
  const timeoutMs = Math.max(500, Math.trunc(options.timeoutMs ?? 6000));
  const fetcher: DiscoverHtmlFetcher = options.fetcher ?? fetchPageHead;
  let index = 0;

  async function worker() {
    while (index < pending.length) {
      const current = pending[index++]!;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const html = await fetcher(current.url, controller.signal);
        const description = extractMetaDescription(html);
        if (description) {
          result[current.source] = description;
          if (useCache) DESCRIPTION_CACHE.set(current.source, description);
        }
      } catch {
        // Non-fatal: individual metadata lookup failure never breaks marketplace browsing.
      } finally {
        clearTimeout(timer);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()));
  return result;
}

export interface CandidateFileEntry {
  path: string;
  size: number;
  binary: boolean;
}

export interface CandidateEvidence {
  declared: {
    name: string;
    description: string;
    license?: string;
    compatibility?: string;
  };
  staticSignals: {
    fileCount: number;
    totalBytes: number;
    scriptFiles: string[];
    hookFiles: string[];
    binaryFiles: string[];
  };
  highlights: RiskHighlight[];
  coverage: {
    complete: boolean;
    engines: Array<{ engine: string; version: string; complete: boolean; issues: string[] }>;
    staticOnlyNotice: string;
  };
}

/** Build structured, explainable static risk evidence shared by Discover, Review, and Bundle workflows. */
export function summarizeCandidateEvidence(metadata: SkillMetadata, tree: SkillTree, scan: TreeAudit): CandidateEvidence {
  const scriptFiles: string[] = [];
  const hookFiles: string[] = [];
  const binaryFiles: string[] = [];
  let totalBytes = 0;
  const syntheticAddedFiles: FileChange[] = [];

  for (const file of tree.files) {
    totalBytes += file.content.length;
    if (SCRIPT_EXT.test(file.path)) scriptFiles.push(file.path);
    if (HOOK_PATH.test(file.path)) hookFiles.push(file.path);
    const isBinary = decodeText(file.content) === null;
    if (isBinary) binaryFiles.push(file.path);
    syntheticAddedFiles.push({ path: file.path, status: 'added', oldBytes: 0, newBytes: file.content.length, ...(isBinary && { patchOmitted: 'binary' as const }) });
  }

  const highlights = summarizeRiskHighlights(syntheticAddedFiles, {
    introduced: scan.findings,
    resolved: [],
    retained: [],
  });

  return {
    declared: {
      name: metadata.name,
      description: metadata.description,
      ...(metadata.license && { license: metadata.license }),
      ...(metadata.compatibility && { compatibility: metadata.compatibility }),
    },
    staticSignals: {
      fileCount: tree.files.length,
      totalBytes,
      scriptFiles,
      hookFiles,
      binaryFiles,
    },
    highlights,
    coverage: {
      complete: scan.complete,
      engines: scan.engines.map(({ engine, version, complete, issues }) => ({ engine, version, complete, issues })),
      staticOnlyNotice: 'Static pre-install analysis covers only inspected files; actual runtime execution permissions are enforced by the host Agent.',
    },
  };
}

export function candidateAuditFingerprint(report: TreeAudit) {
  return {
    digest: report.digest,
    engines: report.engines.map(({ engine, version, complete }) => ({ engine, version, complete })),
    findings: report.findings.map((finding) => JSON.stringify(finding)).sort(),
  };
}

export function computeCandidateApprovalToken(params: {
  scope: Context['scope'];
  root: string;
  locked: LockedSkill;
  policy: Policy | undefined;
  effectiveFailOn: RiskThreshold;
  adopt: boolean;
  audit: TreeAudit;
  changes: readonly Change[];
}): string {
  const payload = {
    operation: 'install-candidate',
    scope: params.scope,
    root: params.root,
    locked: params.locked,
    policy: params.policy ?? null,
    effectiveFailOn: params.effectiveFailOn,
    adopt: params.adopt,
    audit: candidateAuditFingerprint(params.audit),
    targets: params.changes.map((change) => ({
      agent: change.agent,
      name: change.name,
      action: change.action,
      oldDigest: change.oldDigest ?? null,
      newDigest: change.newDigest ?? null,
    })),
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
}

export interface InspectCandidateOptions extends ScanOptions {
  skill?: string;
  ref?: string;
  agents?: AgentId[];
  adopt?: boolean;
  offline?: boolean;
  /** When true, caches the verified immutable tree in content-addressed storage so confirmation deploys the exact reviewed bytes without refetching (default false for pure read-only inspect). */
  stage?: boolean;
  /** Optional pinned commit when re-inspecting a previously listed repository candidate. */
  commit?: string;
}

export interface CandidateSelectSkillResult {
  status: 'select-skill';
  source: Source;
  commit?: string;
  availableSkills: SourceSkillEntry[];
  policyViolations: string[];
}

export interface CandidateReadyResult {
  status: 'ready';
  skill: LockedSkill;
  alreadyLocked: boolean;
  conflictReason?: string;
  staged: boolean;
  approvalToken: string;
  effectiveFailOn: RiskThreshold;
  coverageComplete: boolean;
  policyFailed: boolean;
  policyViolations: string[];
  allowed: boolean;
  changes: Change[];
  scannerVersion: string;
  findings: Finding[];
  audit: TreeAudit;
  evidence: CandidateEvidence;
  files: CandidateFileEntry[];
  skillMarkdown: string | null;
}

export type InspectCandidateResult = CandidateSelectSkillResult | CandidateReadyResult;

const PREVIEW_MARKDOWN_MAX_BYTES = 256 * 1024;

function extractSkillMarkdown(tree: SkillTree): string | null {
  const entry = tree.files.find((file) => file.path === 'SKILL.md');
  if (!entry) return null;
  const text = decodeText(entry.content);
  if (text === null) return null;
  if (entry.content.length <= PREVIEW_MARKDOWN_MAX_BYTES) return text;
  return new TextDecoder('utf-8').decode(entry.content.subarray(0, PREVIEW_MARKDOWN_MAX_BYTES), { stream: true });
}

/** Inspect a discovery source (GitHub repo, owner/repo@skill, or local folder) and produce a token-bound candidate snapshot. */
export async function inspectCandidateSource(
  context: Context,
  input: string,
  options: InspectCandidateOptions = {},
): Promise<InspectCandidateResult> {
  const split = splitRepoSkillShorthand(input);
  const selectedSkill = options.skill ?? split.skill;
  if (selectedSkill) validateName(selectedSkill);

  const project = await readProject(context);
  const source = await parseSourceInput(context, split.sourceInput, options.ref);
  if (options.offline && source.kind === 'github') {
    throw new SkillHubError('Inspecting a remote GitHub Skill requires network access');
  }

  let resolvedSkill = selectedSkill;
  let pinnedCommit = options.commit;

  if (source.kind === 'github' && !resolvedSkill) {
    const listed = await listSourceSkills(context, source, pinnedCommit);
    if (!listed.skills.length) throw new SkillHubError(`No Skills were found in ${source.repo}`);
    if (listed.skills.length > 1) {
      const policyViolations = evaluateSourcePolicy(project.manifest.policy, source, source.repo);
      return {
        status: 'select-skill',
        source,
        commit: listed.commit,
        availableSkills: listed.skills,
        policyViolations,
      };
    }
    resolvedSkill = listed.skills[0]!.name;
    pinnedCommit = listed.commit;
  }

  const acquired = await acquireSkill(context, source, resolvedSkill, pinnedCommit);
  const existing = project.lock.skills.find((entry) => entry.name === acquired.metadata.name);
  const sameSource = existing ? isDeepStrictEqual(existing.source, source) : false;
  const conflictReason = existing && !sameSource
    ? `Skill ${acquired.metadata.name} is already locked from a different source or ref`
    : undefined;

  const targetAgents = existing && sameSource
    ? uniqueAgents([...existing.agents, ...(options.agents ?? [])])
    : uniqueAgents(options.agents ?? project.manifest.agents);

  const locked: LockedSkill = {
    name: acquired.metadata.name,
    source,
    agents: targetAgents,
    ...(existing && sameSource && existing.enabled === false && { enabled: false }),
    path: acquired.path,
    ...(acquired.commit && { commit: acquired.commit }),
    digest: acquired.tree.digest,
    description: acquired.metadata.description,
    mode: 'copy',
  };

  setLocked(project.manifest, project.lock, locked);
  const plan = await planDeployment(context, project.lock.skills, project.state, new Set([locked.name]), options.adopt);
  const scan = await auditTree(acquired.tree, locked.name, options);
  const gate = evaluateMutationPolicy(
    project.manifest.policy,
    [{ name: locked.name, source: locked.source, findings: scan.findings, complete: scan.complete }],
    options.failOn,
  );
  const evidence = summarizeCandidateEvidence(acquired.metadata, acquired.tree, scan);
  const approvalToken = computeCandidateApprovalToken({
    scope: context.scope,
    root: context.root,
    locked,
    policy: project.manifest.policy,
    effectiveFailOn: gate.effectiveFailOn,
    adopt: Boolean(options.adopt),
    audit: scan,
    changes: plan.changes,
  });

  const staged = Boolean(options.stage);
  if (staged) {
    await cacheTree(context, acquired.tree);
  }

  const files: CandidateFileEntry[] = acquired.tree.files.map((file) => ({
    path: file.path,
    size: file.content.length,
    binary: decodeText(file.content) === null,
  }));

  return {
    status: 'ready',
    skill: locked,
    alreadyLocked: Boolean(existing && sameSource),
    ...(conflictReason && { conflictReason }),
    staged,
    approvalToken,
    effectiveFailOn: gate.effectiveFailOn,
    coverageComplete: gate.coverageComplete,
    policyFailed: gate.policyFailed,
    policyViolations: gate.policyViolations,
    allowed: gate.allowed && !conflictReason,
    changes: plan.changes,
    scannerVersion: SCANNER_VERSION,
    findings: scan.findings,
    audit: scan,
    evidence,
    files,
    skillMarkdown: extractSkillMarkdown(acquired.tree),
  };
}

export interface ApplyCandidateOptions extends ScanOptions {
  source: string;
  skill: string;
  ref?: string;
  commit?: string;
  path: string;
  digest: string;
  agents?: AgentId[];
  adopt?: boolean;
  approve: string;
  dryRun?: boolean;
  /** Allow pinned refetch only when the staged cache object is absent and the source is a commit-pinned GitHub repo. */
  allowPinnedRefetch?: boolean;
}

/**
 * Commit a previously inspected candidate snapshot by reading the exact verified digest from content-addressed storage,
 * re-verifying target state, policy, and approvalToken, and writing atomically through the existing WAL transaction.
 */
export async function applyCandidateInstall(context: Context, options: ApplyCandidateOptions) {
  validateName(options.skill);
  if (!DIGEST_PATTERN.test(options.digest)) throw new SkillHubError('Invalid candidate digest');
  if (!DIGEST_PATTERN.test(options.approve)) throw new SkillHubError('Invalid candidate approval token');

  return execute(context, options.dryRun, async () => {
    const split = splitRepoSkillShorthand(options.source);
    const project = await readProject(context);
    const source = await parseSourceInput(context, split.sourceInput, options.ref);
    if (source.kind === 'github' && !options.commit) {
      throw new SkillHubError('GitHub candidate installation requires an exact commit SHA');
    }

    let tree = await readObject(context, options.digest);
    if (!tree) {
      if (options.allowPinnedRefetch && source.kind === 'github' && options.commit) {
        const refetched = await acquireSkill(context, source, options.skill, options.commit);
        if (refetched.tree.digest !== options.digest || refetched.commit !== options.commit || refetched.path !== options.path) {
          conflict('Candidate snapshot changed upstream; preview the source again before installing');
        }
        tree = refetched.tree;
      } else {
        conflict('Staged candidate snapshot is missing or expired; preview the candidate again before installing');
      }
    }

    const metadata = parseSkill(tree, options.skill);
    if (metadata.name !== options.skill) conflict(`Candidate Skill name mismatch: expected ${options.skill}, got ${metadata.name}`);

    const existing = project.lock.skills.find((entry) => entry.name === metadata.name);
    const sameSource = existing ? isDeepStrictEqual(existing.source, source) : false;
    if (existing && !sameSource) {
      conflict(`Skill ${metadata.name} already has a different locked source or ref`);
    }

    const targetAgents = existing && sameSource
      ? uniqueAgents([...existing.agents, ...(options.agents ?? [])])
      : uniqueAgents(options.agents ?? project.manifest.agents);

    const locked: LockedSkill = {
      name: metadata.name,
      source,
      agents: targetAgents,
      ...(existing && sameSource && existing.enabled === false && { enabled: false }),
      path: options.path,
      ...(source.kind === 'github' && options.commit && { commit: options.commit }),
      digest: tree.digest,
      description: metadata.description,
      mode: 'copy',
    };

    setLocked(project.manifest, project.lock, locked);
    const plan = await planDeployment(context, project.lock.skills, project.state, new Set([locked.name]), options.adopt);
    const scan = await auditTree(tree, locked.name, options);
    const gate = evaluateMutationPolicy(
      project.manifest.policy,
      [{ name: locked.name, source: locked.source, findings: scan.findings, complete: scan.complete }],
      options.failOn,
    );
    const expectedToken = computeCandidateApprovalToken({
      scope: context.scope,
      root: context.root,
      locked,
      policy: project.manifest.policy,
      effectiveFailOn: gate.effectiveFailOn,
      adopt: Boolean(options.adopt),
      audit: scan,
      changes: plan.changes,
    });
    if (expectedToken !== options.approve) {
      conflict('Candidate approval token is stale or does not match current target, policy, scanner, or content; preview again');
    }

    const applied = !options.dryRun && gate.allowed;
    if (applied) {
      await cacheTree(context, tree);
      const review: Review = {
        token: expectedToken,
        scanner: scan.engines.map((engine) => `${engine.engine}@${engine.version}`).join(','),
        threshold: gate.effectiveFailOn,
      };
      recordVersion(plan.state, locked, 'install', review);
      await applyTransaction(context, plan.steps, project.snapshot, serializeProject(project.manifest, project.lock, plan.state));
    }

    return {
      skill: locked,
      dryRun: !!options.dryRun,
      applied,
      approvalToken: expectedToken,
      coverageComplete: gate.coverageComplete,
      policyFailed: gate.policyFailed,
      policyViolations: gate.policyViolations,
      changes: plan.changes,
      scannerVersion: SCANNER_VERSION,
      findings: scan.findings,
      audit: scan,
      evidence: summarizeCandidateEvidence(metadata, tree, scan),
    };
  });
}

/** Read a single file from a verified content-addressed candidate snapshot for safe preview. */
export async function readCandidateFile(context: Context, digest: string, filePath: string, maxBytes = PREVIEW_MARKDOWN_MAX_BYTES) {
  if (!DIGEST_PATTERN.test(digest)) throw new SkillHubError('Invalid candidate digest');
  if (!filePath || posix.isAbsolute(filePath) || filePath.includes('\\') || filePath.includes('\0') ||
      /(?:^|\/)[a-z]:/i.test(filePath) || filePath.split('/').includes('..')) {
    throw new SkillHubError(`Invalid Skill file path: ${filePath}`);
  }
  const normalized = posix.normalize(filePath);
  if (normalized === '.' || normalized === './') throw new SkillHubError(`Invalid Skill file path: ${filePath}`);

  const tree = await readObject(context, digest);
  if (!tree) throw new SkillHubError('Staged candidate snapshot was not found; preview the candidate again');
  const file = tree.files.find((entry) => entry.path === normalized);
  if (!file) throw new SkillHubError(`Candidate file was not found: ${normalized}`);

  const safeLimit = Math.trunc(Math.min(1024 * 1024, Math.max(1024, Number.isNaN(maxBytes) ? PREVIEW_MARKDOWN_MAX_BYTES : maxBytes)));
  const text = decodeText(file.content);
  const binary = text === null;
  const truncated = file.content.length > safeLimit;
  const content = binary ? null : truncated
    ? new TextDecoder('utf-8').decode(file.content.subarray(0, safeLimit), { stream: true })
    : text;
  return { path: file.path, size: file.content.length, binary, truncated, content, digest: tree.digest };
}
