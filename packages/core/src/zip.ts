import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { SkillHubError } from './errors.js';

export interface ZipEntryInput {
  path: string;
  content: Buffer;
}

export interface SafeZipLimits {
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxCompressionRatio?: number;
}

const DEFAULT_LIMITS: Required<SafeZipLimits> = {
  maxEntries: 2000,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 100,
};

const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;

export function validateZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/') || rawPath.endsWith('/')) {
    throw new SkillHubError(`Unsafe archive entry path: ${rawPath}`);
  }
  if (/^[a-z]:/i.test(rawPath) || /[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new SkillHubError(`Unsafe archive entry path: ${rawPath}`);
  }
  const segments = rawPath.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || RESERVED_WINDOWS_NAME.test(segment) || segment.endsWith(' ') || segment.endsWith('.')) {
      throw new SkillHubError(`Unsafe archive entry path: ${rawPath}`);
    }
  }
  return segments.join('/');
}

/** Create a deterministic, reproducible ZIP archive using Node built-in deflate + CRC-32. */
export function createZipBuffer(entries: readonly ZipEntryInput[]): Buffer {
  const ordered = [...entries]
    .map((entry) => ({ path: validateZipEntryPath(entry.path), content: entry.content }))
    .sort((a, b) => a.path.localeCompare(b.path, 'en'));

  const seenLower = new Set<string>();
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of ordered) {
    const lower = entry.path.toLowerCase();
    if (seenLower.has(lower)) throw new SkillHubError(`Duplicate or case-colliding archive entry: ${entry.path}`);
    seenLower.add(lower);

    const nameBuf = Buffer.from(entry.path, 'utf8');
    const uncompressed = entry.content;
    const deflated = deflateRawSync(uncompressed, { level: 6 });
    const useDeflate = deflated.length < uncompressed.length;
    const payload = useDeflate ? deflated : uncompressed;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(uncompressed) >>> 0;

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // deterministic DOS time
    localHeader.writeUInt16LE(0x0021, 12); // deterministic DOS date (1980-01-01)
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len
    localChunks.push(localHeader, nameBuf, payload);

    // Central Directory Header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Unix made-by + 2.0
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x0021, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra
    centralHeader.writeUInt16LE(0, 32); // comment
    centralHeader.writeUInt16LE(0, 34); // disk
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file mode
    centralHeader.writeUInt32LE(offset, 42);
    centralChunks.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIR_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(ordered.length, 8);
  eocd.writeUInt16LE(ordered.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 22 - 65535);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === END_OF_CENTRAL_DIR_SIG) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) return i;
    }
  }
  throw new SkillHubError('Invalid or truncated ZIP archive (missing End of Central Directory)');
}

/**
 * Strictly parse and inflate an untrusted ZIP archive in memory with hard bounds against
 * zip-slip, symlinks, encrypted entries, duplicates, case collisions, CRC tampering, and zip bombs.
 */
export function readZipBuffer(buffer: Buffer, customLimits: SafeZipLimits = {}): ZipEntryInput[] {
  const limits = { ...DEFAULT_LIMITS, ...customLimits };
  if (buffer.length < 22) throw new SkillHubError('Invalid or truncated ZIP archive');

  const eocdOffset = findEocdOffset(buffer);
  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new SkillHubError('Multi-disk ZIP archives are not supported');
  }
  if (totalEntries > limits.maxEntries) {
    throw new SkillHubError(`Archive exceeds maximum entry count (${limits.maxEntries})`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new SkillHubError('Corrupted ZIP Central Directory bounds');
  }

  const results: ZipEntryInput[] = [];
  const seenLower = new Set<string>();
  let totalUncompressed = 0;
  let cursor = cdOffset;

  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > cdOffset + cdSize) throw new SkillHubError('Truncated ZIP Central Directory entry');
    if (buffer.readUInt32LE(cursor) !== CENTRAL_DIR_HEADER_SIG) {
      throw new SkillHubError('Invalid ZIP Central Directory signature');
    }
    const versionMadeBy = buffer.readUInt16LE(cursor + 4);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const externalAttrs = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new SkillHubError('Truncated ZIP Central Directory entry metadata');
    }
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if ((flags & 0x0001) !== 0) throw new SkillHubError(`Encrypted archive entries are not supported: ${rawName}`);

    // Reject Unix symlinks (mode 0o120000)
    const unixHost = (versionMadeBy >> 8) === 3;
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixHost && unixMode === 0o120000) {
      throw new SkillHubError(`Symbolic link entries are not allowed in SkillHub bundles: ${rawName}`);
    }

    // Ignore explicit directory marker entries (trailing '/') after rejecting symlinks
    if (rawName.endsWith('/')) {
      if (rawName.includes('..') || rawName.includes('\\') || rawName.startsWith('/')) {
        throw new SkillHubError(`Unsafe archive directory path: ${rawName}`);
      }
      continue;
    }

    const safePath = validateZipEntryPath(rawName);
    const lower = safePath.toLowerCase();
    if (seenLower.has(lower)) {
      throw new SkillHubError(`Duplicate or case-colliding archive entry: ${safePath}`);
    }
    seenLower.add(lower);

    if (uncompressedSize > limits.maxFileBytes) {
      throw new SkillHubError(`Archive file exceeds maximum size (${limits.maxFileBytes} bytes): ${safePath}`);
    }
    if (compressedSize > 0 && uncompressedSize > 64 * 1024 && uncompressedSize / compressedSize > limits.maxCompressionRatio) {
      throw new SkillHubError(`Suspicious compression ratio detected in archive entry: ${safePath}`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.maxTotalBytes) {
      throw new SkillHubError(`Archive exceeds maximum total uncompressed size (${limits.maxTotalBytes} bytes)`);
    }

    if (localOffset + 30 > cdOffset) throw new SkillHubError(`Invalid local header offset for ${safePath}`);
    if (buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER_SIG) {
      throw new SkillHubError(`Invalid local file header signature for ${safePath}`);
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) throw new SkillHubError(`Truncated compressed payload for ${safePath}`);

    const compressed = buffer.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      if (compressed.length !== uncompressedSize) throw new SkillHubError(`Stored size mismatch for ${safePath}`);
      content = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        content = inflateRawSync(compressed, { maxOutputLength: Math.min(limits.maxFileBytes, uncompressedSize + 1) });
      } catch {
        throw new SkillHubError(`Failed to inflate archive entry (corrupted or exceeds size limit): ${safePath}`);
      }
      if (content.length !== uncompressedSize) {
        throw new SkillHubError(`Inflated size mismatch for ${safePath}`);
      }
    } else {
      throw new SkillHubError(`Unsupported ZIP compression method (${method}) for ${safePath}`);
    }

    const actualCrc = crc32(content) >>> 0;
    if (actualCrc !== expectedCrc) {
      throw new SkillHubError(`CRC-32 checksum mismatch for ${safePath}`);
    }
    results.push({ path: safePath, content });
  }

  return results;
}
