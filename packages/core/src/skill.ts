import { parseDocument } from 'yaml';
import { z } from 'zod';
import { SkillHubError } from './errors.js';
import { validName, type SkillTree } from './files.js';

const frontmatterSchema = z.object({
  name: z.string().refine(validName, 'Expected a portable lowercase Skill name (1–64 characters)'),
  description: z.string().trim().min(1).max(1024),
  license: z.string().optional(),
  compatibility: z.string().min(1).max(500).optional(),
}).passthrough();

export type SkillMetadata = z.infer<typeof frontmatterSchema>;

export function parseSkill(tree: SkillTree, expectedName?: string): SkillMetadata {
  const file = tree.files.find((item) => item.path === 'SKILL.md');
  if (!file) throw new SkillHubError('SKILL.md is required at the root of a Skill');
  if (file.content.length > 1024 * 1024) throw new SkillHubError('SKILL.md is larger than 1 MiB');
  const text = file.content.toString('utf8').replace(/^\uFEFF/, '');
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match?.[1]) throw new SkillHubError('SKILL.md must start with YAML frontmatter');
  try {
    const document = parseDocument(match[1], { schema: 'core', strict: true, uniqueKeys: true });
    if (document.errors.length) throw document.errors[0];
    const value = frontmatterSchema.parse(document.toJS({ maxAliasCount: 0 }));
    if (expectedName && value.name !== expectedName) throw new Error(`The name must match the Skill directory (${expectedName})`);
    return value;
  } catch (error) {
    throw new SkillHubError(`Invalid SKILL.md frontmatter: ${error instanceof Error ? error.message : String(error)}`);
  }
}
