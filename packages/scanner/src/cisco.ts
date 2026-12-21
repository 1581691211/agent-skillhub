import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { EngineResult, Finding, Severity } from './index.js';

export const CISCO_VERSION = '2.3.3';
const run = promisify(execFile);
const resultSchema = z.object({
  skill_name: z.string(),
  findings_count: z.number().int().nonnegative(),
  analyzers_used: z.array(z.string()).min(1),
  analyzers_failed: z.array(z.unknown()).optional(),
  findings: z.array(z.object({
    rule_id: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_.:/-]+$/),
    severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']),
    file_path: z.string().nullable().optional(),
    line_number: z.number().int().positive().nullable().optional(),
  }).passthrough()),
}).passthrough();

function safeLocation(directory: string, file: string | null | undefined): string | null {
  if (!file) return null;
  const rel = relative(directory, resolve(directory, file));
  return rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) ? rel.split(sep).join('/') : null;
}

/** Run the pinned external CLI in a temporary directory, without enabling cloud or LLM analyzers. */
export async function scanCisco(directory: string, report: string, expectedName: string, executable = process.env.SKILLHUB_CISCO_SCANNER || 'skill-scanner'): Promise<EngineResult> {
  if (executable.includes('/') || executable.includes('\\')) executable = resolve(executable);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:SKILL_SCANNER_|AI_DEFENSE_API_KEY|VIRUSTOTAL_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|LITELLM_)/i.test(key)));
  env.LITELLM_LOCAL_MODEL_COST_MAP = 'True';
  env.DO_NOT_TRACK = '1';
  const cwd = dirname(report);
  const failure = (issue: string): EngineResult => ({ engine: 'cisco', version: CISCO_VERSION, complete: false, findings: [], issues: [issue] });
  try {
    const version = await run(executable, ['--version'], { cwd, env, timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true });
    const exactVersion = new RegExp(`(?:^|\\s)${CISCO_VERSION.replaceAll('.', '\\.')}\\s*$`, 'm');
    if (!exactVersion.test(version.stdout) && !exactVersion.test(version.stderr)) return failure(`Cisco Scanner ${CISCO_VERSION} is required`);
  } catch { return failure(`Cisco Scanner ${CISCO_VERSION} is unavailable. Install cisco-ai-skill-scanner==${CISCO_VERSION} or set SKILLHUB_CISCO_SCANNER.`); }
  try {
    await run(executable, ['scan', directory, '--format', 'json', '--output', report], { cwd, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    const info = await lstat(report);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) return failure('Cisco Scanner output is unavailable or exceeds the report size limit');
    const result = resultSchema.parse(JSON.parse(await readFile(report, 'utf8')));
    if (result.skill_name !== expectedName || result.findings_count !== result.findings.length) return failure('Cisco Scanner report does not match the requested Skill');
    const findings: Finding[] = result.findings.map((finding) => ({
      engine: 'cisco', rule: finding.rule_id, severity: finding.severity.toLowerCase() as Severity,
      file: safeLocation(directory, finding.file_path), line: finding.line_number ?? null,
      message: `Cisco security rule ${finding.rule_id} requires review.`,
    }));
    const issues = result.analyzers_failed?.length ? ['One or more Cisco analyzers failed'] : [];
    return { engine: 'cisco', version: CISCO_VERSION, complete: !issues.length, findings, issues };
  } catch { return failure('Cisco Scanner failed, timed out, or produced an invalid report'); }
}
