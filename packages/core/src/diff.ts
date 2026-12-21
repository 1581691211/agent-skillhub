import { createTwoFilesPatch } from 'diff';
import { type SkillTree } from './files.js';

export interface FileChange {
  path: string;
  status: 'added' | 'deleted' | 'modified';
  oldBytes: number;
  newBytes: number;
  patch?: string;
  patchOmitted?: 'binary' | 'size' | 'budget' | 'timeout';
}

export function decodeText(buffer: Buffer): string | null {
  if (buffer.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return null; }
}

export function compareTrees(before: SkillTree, after: SkillTree, includePatch: boolean) {
  const old = new Map(before.files.map((file) => [file.path, file.content]));
  const next = new Map(after.files.map((file) => [file.path, file.content]));
  const files: FileChange[] = [];
  let patchBytes = 0;
  let patchFiles = 0;
  const deadline = Date.now() + 5000;
  for (const path of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(path);
    const b = next.get(path);
    if (a && b && a.equals(b)) continue;
    const change: FileChange = { path, status: !a ? 'added' : !b ? 'deleted' : 'modified', oldBytes: a?.length ?? 0, newBytes: b?.length ?? 0 };
    if (includePatch) {
      if (Math.max(change.oldBytes, change.newBytes) > 256 * 1024) change.patchOmitted = 'size';
      else if (patchFiles >= 200 || patchBytes >= 2 * 1024 * 1024 || Date.now() >= deadline) change.patchOmitted = 'budget';
      else {
        const oldText = decodeText(a ?? Buffer.alloc(0));
        const newText = decodeText(b ?? Buffer.alloc(0));
        if (oldText === null || newText === null) change.patchOmitted = 'binary';
        else {
          const patch = createTwoFilesPatch(a ? `a/${path}` : '/dev/null', b ? `b/${path}` : '/dev/null', oldText, newText, undefined, undefined, { context: 3, timeout: 100, maxEditLength: 10_000 });
          if (!patch) change.patchOmitted = 'timeout';
          else if (patchBytes + Buffer.byteLength(patch) > 2 * 1024 * 1024) change.patchOmitted = 'budget';
          else { change.patch = patch; patchBytes += Buffer.byteLength(patch); patchFiles++; }
        }
      }
    }
    files.push(change);
  }
  return { files, added: files.filter((file) => file.status === 'added').length, deleted: files.filter((file) => file.status === 'deleted').length, modified: files.filter((file) => file.status === 'modified').length };
}
