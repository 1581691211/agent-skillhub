import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { scanBuiltin, type Finding } from '@skillhub/scanner';
import { agentLocations, type Context } from './context.js';
import { errorMessage } from './errors.js';
import { assertSafeDirectory, readTree, statOrNone } from './files.js';
import { readProject } from './metadata.js';
import { physicalAgents, type AgentId, type Scope } from './model.js';
import { parseSkill } from './skill.js';
import { pendingTransaction } from './transaction.js';

export interface InventoryItem {
  name: string;
  scope: Scope;
  agent: AgentId;
  path: string;
  visibleTo: string[];
  legacy: boolean;
  status: 'tracked' | 'modified' | 'untracked' | 'missing' | 'external-link' | 'invalid' | 'stale' | 'disabled';
  digest?: string;
  expectedDigest?: string;
  description?: string;
  findings?: Finding[];
  scanComplete?: boolean;
  files?: string[];
  issue?: string;
  sameNameConflict?: boolean;
}

export function markNameConflicts(items: InventoryItem[]): void {
  const digests = new Map<string, Set<string>>();
  for (const item of items) {
    if (!item.digest) continue;
    const versions = digests.get(item.name) ?? new Set<string>();
    versions.add(item.digest);
    digests.set(item.name, versions);
  }
  for (const item of items) {
    if (item.digest && (digests.get(item.name)?.size ?? 0) > 1) item.sameNameConflict = true;
  }
}

export async function scanScope(context: Context, details = false): Promise<{ scope: Scope; initialized: boolean; pendingRecovery: boolean; items: InventoryItem[]; warnings: string[] }> {
  const project = await readProject(context);
  const items: InventoryItem[] = [];
  const warnings: string[] = [];
  for (const location of agentLocations(context)) {
    const rootInfo = await statOrNone(location.path);
    if (!rootInfo) continue;
    try { await assertSafeDirectory(context.root, location.path); }
    catch (error) { warnings.push(errorMessage(error)); continue; }
    for (const entry of await readdir(location.path, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      const path = join(location.path, entry.name);
      const prior = location.legacy ? undefined : project.state.deployments.find((deployment) => deployment.name === entry.name && deployment.agent === location.agent);
      const locked = location.legacy ? undefined : project.lock.skills.find((skill) => skill.name === entry.name && skill.enabled !== false && physicalAgents(skill.agents, context.scope).includes(location.agent));
      const base = { name: entry.name, scope: context.scope, agent: location.agent, path, legacy: location.legacy, visibleTo: location.visibleTo };
      if (entry.isSymbolicLink()) {
        items.push({ ...base, status: prior ? 'modified' : 'external-link', expectedDigest: locked?.digest, issue: 'Linked directory; content was not followed during inventory' });
        continue;
      }
      if (!prior && !locked && !await statOrNone(join(path, 'SKILL.md'))) continue;
      try {
        const tree = await readTree(path);
        const metadata = parseSkill(tree, entry.name);
        const status = !prior ? 'untracked' : prior.digest !== tree.digest ? 'modified' : !locked || locked.digest !== tree.digest ? 'stale' : 'tracked';
        const report = details ? scanBuiltin(tree.files) : undefined;
        items.push({ ...base, status, digest: tree.digest, expectedDigest: locked?.digest, description: metadata.description,
          ...(report && { findings: report.findings, scanComplete: report.complete, files: tree.files.map((file) => file.path) }) });
      } catch (error) { items.push({ ...base, status: 'invalid', expectedDigest: locked?.digest, issue: errorMessage(error) }); }
    }
  }
  for (const skill of project.lock.skills) {
    for (const agent of physicalAgents(skill.agents, context.scope)) {
      const path = join(context.targetRoot(agent), skill.name);
      if (!items.some((item) => !item.legacy && item.agent === agent && item.name === skill.name)) {
        items.push({ name: skill.name, agent, scope: context.scope, path, visibleTo: agentLocations(context).find((location) => location.agent === agent && !location.legacy)!.visibleTo, legacy: false, status: skill.enabled === false ? 'disabled' : 'missing', expectedDigest: skill.digest, description: skill.description });
      }
    }
  }
  markNameConflicts(items);
  items.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.agent.localeCompare(b.agent, 'en') || a.path.localeCompare(b.path, 'en'));
  return { scope: context.scope, initialized: project.initialized, pendingRecovery: await pendingTransaction(context), items, warnings };
}
