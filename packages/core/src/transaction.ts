import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { type Context, checkMetadataDirectory, ensureMetadataDirectory } from './context.js';
import { conflict, errorMessage, SkillHubError } from './errors.js';
import { assertSafeDirectory, atomicText, digestAt, readText, stableJson, statOrNone, writeTree } from './files.js';
import { readSnapshot } from './metadata.js';
import { agentSchema, digestSchema, metadataKeys, nameSchema, physicalAgent, type MetadataSnapshot } from './model.js';
import { readObject } from './store.js';

const stepSchema = z.object({
  agent: agentSchema, name: nameSchema,
  oldDigest: digestSchema.nullable(), newDigest: digestSchema.nullable(),
}).strict().refine((step) => step.oldDigest !== step.newDigest && (step.agent === physicalAgent(step.agent, 'project') || step.agent === physicalAgent(step.agent, 'user')));
export type Step = z.infer<typeof stepSchema>;
const snapshotSchema = z.object({ manifest: z.string().nullable(), lock: z.string().nullable(), state: z.string().nullable() }).strict();
const journalSchema = z.object({
  version: z.literal(1), id: z.uuid(), phase: z.enum(['prepared', 'committed']),
  before: snapshotSchema, after: snapshotSchema,
  steps: z.array(stepSchema).refine((steps) => new Set(steps.map((step) => `${step.agent}/${step.name}`)).size === steps.length),
}).strict();
type Journal = z.infer<typeof journalSchema>;

function journalPath(context: Context): string { return join(context.stateDir, 'transaction.json'); }

export async function pendingTransaction(context: Context): Promise<boolean> {
  await checkMetadataDirectory(context);
  return await readText(journalPath(context)) !== null;
}

function stepPaths(context: Context, id: string, step: Step) {
  const root = context.targetRoot(step.agent);
  const staging = join(dirname(root), `.skillhub-tx-${id}`);
  return { root, staging, target: join(root, step.name), backup: join(staging, `${step.name}.old`), next: join(staging, `${step.name}.new`) };
}

async function checkTarget(context: Context, step: Step): Promise<void> {
  const target = join(context.targetRoot(step.agent), step.name);
  await assertSafeDirectory(context.root, target);
  if (await digestAt(target) !== step.oldDigest) conflict(`Deployment changed during operation: ${target}`);
}

async function writeMetadata(context: Context, before: MetadataSnapshot, after: MetadataSnapshot): Promise<void> {
  await checkMetadataDirectory(context);
  for (const key of metadataKeys) {
    if (before[key] === after[key]) continue;
    if (await readText(context.metadataPaths[key]) !== before[key]) conflict(`Metadata changed during operation: ${context.metadataPaths[key]}`);
    await atomicText(context.metadataPaths[key], after[key]);
  }
}

async function cleanup(context: Context, journal: Journal): Promise<void> {
  const directories = new Set(journal.steps.map((step) => stepPaths(context, journal.id, step).staging));
  for (const directory of directories) {
    await assertSafeDirectory(context.root, directory);
    await rm(directory, { recursive: true, force: true });
  }
  await atomicText(journalPath(context), null);
}

async function rollback(context: Context, journal: Journal): Promise<void> {
  // Check metadata first, so an external edit is preserved for an explicit recovery.
  const actual = await readSnapshot(context);
  for (const key of metadataKeys) {
    if (actual[key] !== journal.before[key] && actual[key] !== journal.after[key]) conflict(`Cannot recover: ${context.metadataPaths[key]} has an external edit`);
  }
  for (const step of [...journal.steps].reverse()) {
    const paths = stepPaths(context, journal.id, step);
    await assertSafeDirectory(context.root, paths.target);
    await assertSafeDirectory(context.root, paths.staging);
    const original = await digestAt(paths.backup);
    const current = await digestAt(paths.target);
    if (original !== null) {
      if (original !== step.oldDigest) conflict(`Recovery backup was modified: ${paths.backup}`);
      if (current !== null && current !== step.newDigest) conflict(`Recovery target was modified: ${paths.target}`);
      if (current !== null) await rm(paths.target, { recursive: true });
      await rename(paths.backup, paths.target);
    } else if (step.oldDigest === null) {
      if (current !== null && current !== step.newDigest) conflict(`Recovery target was modified: ${paths.target}`);
      if (current !== null) await rm(paths.target, { recursive: true });
    } else if (current !== step.oldDigest) {
      conflict(`Cannot locate the original deployment during recovery: ${paths.target}`);
    }
  }
  await writeMetadata(context, actual, journal.before);
  await cleanup(context, journal);
}

/** Called with the workspace lock held. A committed journal requires cleanup only. */
export async function recoverInterrupted(context: Context): Promise<boolean> {
  const text = await readText(journalPath(context));
  if (text === null) return false;
  let journal: Journal;
  try { journal = journalSchema.parse(JSON.parse(text)); }
  catch (error) { conflict(`Invalid recovery journal: ${errorMessage(error)}`); }
  if (journal.steps.some((step) => step.agent !== physicalAgent(step.agent, context.scope))) conflict('Invalid recovery journal: non-canonical target agent for scope');
  if (journal.phase === 'committed') await cleanup(context, journal);
  else await rollback(context, journal);
  return true;
}

export async function withWriteLock<T>(context: Context, action: (recovered: boolean) => Promise<T>): Promise<T> {
  await ensureMetadataDirectory(context);
  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(context.stateDir, { lockfilePath: join(context.stateDir, 'operation.lock'), realpath: false, stale: 15_000, update: 5_000, retries: { retries: 2, minTimeout: 100, maxTimeout: 300 } });
  } catch (error) { conflict(`Workspace is locked: ${errorMessage(error)}`); }
  try { return await action(await recoverInterrupted(context)); }
  finally { await release(); }
}

/** Deployments and metadata commit together; a write-ahead journal records rollback. */
export async function applyTransaction(context: Context, steps: Step[], before: MetadataSnapshot, after: MetadataSnapshot): Promise<void> {
  if (await pendingTransaction(context)) conflict('A previous operation needs recovery. Run skillhub recover.');
  if (!isDeepStrictEqual(await readSnapshot(context), before)) conflict('Workspace metadata changed during planning');
  if (!steps.length && isDeepStrictEqual(before, after)) return;

  for (const step of steps) {
    if (step.agent !== physicalAgent(step.agent, context.scope)) conflict(`Non-canonical deployment target for scope: ${step.agent}`);
    await checkTarget(context, step);
    if (step.newDigest && !await readObject(context, step.newDigest)) throw new SkillHubError(`Missing object ${step.newDigest}`);
  }
  const journal = journalSchema.parse({ version: 1, id: randomUUID(), phase: 'prepared', before, after, steps });
  await atomicText(journalPath(context), stableJson(journal));
  try {
    for (const step of steps) {
      const paths = stepPaths(context, journal.id, step);
      await assertSafeDirectory(context.root, paths.root);
      await assertSafeDirectory(context.root, paths.staging);
      await mkdir(paths.root, { recursive: true });
      await mkdir(paths.staging, { recursive: true });
      if (step.newDigest) {
        const tree = await readObject(context, step.newDigest);
        if (!tree) throw new SkillHubError(`Missing object ${step.newDigest}`);
        await writeTree(paths.next, tree);
      }
      await checkTarget(context, step);
      if (step.oldDigest !== null) await rename(paths.target, paths.backup);
      if (step.newDigest !== null) await rename(paths.next, paths.target);
    }
    await writeMetadata(context, before, after);
    journal.phase = 'committed';
    await atomicText(journalPath(context), stableJson(journal));
  } catch (error) {
    try { await rollback(context, journal); }
    catch (recoveryError) {
      conflict(`Operation failed: ${errorMessage(error)}. Recovery pending: ${errorMessage(recoveryError)}`);
    }
    throw error;
  }
  try { await cleanup(context, journal); }
  catch (error) { throw new SkillHubError(`Operation committed. Temporary files need cleanup; run skillhub recover. ${errorMessage(error)}`); }
}

export async function targetDigest(context: Context, agent: Step['agent'], name: string): Promise<string | null> {
  const root = context.targetRoot(agent);
  await assertSafeDirectory(context.root, root);
  const target = join(root, name);
  const stat = await statOrNone(target);
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink()) conflict(`Target is not a regular directory: ${target}`);
  try { return await digestAt(target); }
  catch (error) { conflict(`Cannot verify target ${target}: ${errorMessage(error)}`); }
}
