import { isDeepStrictEqual } from 'node:util';
import { type Context, checkMetadataDirectory } from './context.js';
import { conflict, errorMessage } from './errors.js';
import { readText, stableJson } from './files.js';
import { emptyLock, emptyManifest, emptyState, lockSchema, manifestSchema, physicalAgent, stateSchema, type Lock, type Manifest, type State, type MetadataSnapshot } from './model.js';

export interface ProjectData { manifest: Manifest; lock: Lock; state: State; snapshot: MetadataSnapshot; initialized: boolean }

export async function readSnapshot(context: Context): Promise<MetadataSnapshot> {
  await checkMetadataDirectory(context);
  const [manifest, lock, state] = await Promise.all([
    readText(context.metadataPaths.manifest), readText(context.metadataPaths.lock), readText(context.metadataPaths.state),
  ]);
  return { manifest, lock, state };
}

export async function readProject(context: Context): Promise<ProjectData> {
  const snapshot = await readSnapshot(context);
  if ((snapshot.manifest === null) !== (snapshot.lock === null)) conflict('Manifest and lockfile must both exist. Restore the missing file from version control.');
  try {
    const manifest = snapshot.manifest === null ? emptyManifest() : manifestSchema.parse(JSON.parse(snapshot.manifest));
    const lock = snapshot.lock === null ? emptyLock() : lockSchema.parse(JSON.parse(snapshot.lock));
    const state = snapshot.state === null ? emptyState() : stateSchema.parse(JSON.parse(snapshot.state));
    if (state.deployments.some((entry) => entry.agent !== physicalAgent(entry.agent, context.scope))) conflict('Non-canonical deployed target for current scope.');
    if (snapshot.manifest === null && state.deployments.length) conflict('Local deployment state exists without its manifest and lockfile.');
    if (manifest.skills.length !== lock.skills.length) conflict('Manifest and lockfile have different Skill sets.');
    for (const entry of manifest.skills) {
      const locked = lock.skills.find((skill) => skill.name === entry.name);
      if (!locked || !isDeepStrictEqual(entry.source, locked.source) || !isDeepStrictEqual(entry.agents, locked.agents) || (entry.enabled !== false) !== (locked.enabled !== false)) conflict(`Manifest and lockfile disagree for ${entry.name}`);
    }
    return { manifest, lock, state, snapshot, initialized: snapshot.manifest !== null };
  } catch (error) {
    conflict(`Invalid project metadata: ${errorMessage(error)}`);
  }
}

export function serializeProject(manifest: Manifest, lock: Lock, state: State): MetadataSnapshot {
  return {
    manifest: stableJson(manifestSchema.parse(manifest)),
    lock: stableJson(lockSchema.parse(lock)),
    state: stableJson(stateSchema.parse(state)),
  };
}
