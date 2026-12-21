/** Local, deterministic heuristics. Findings indicate review candidates. */
export const SCANNER_VERSION = '1.1.0';
export const severities = ['info', 'low', 'medium', 'high', 'critical'] as const;
export type Severity = typeof severities[number];
export type Engine = 'builtin' | 'cisco';
export type EngineSelection = Engine | 'both';
export interface Finding {
  engine: Engine;
  rule: string;
  severity: Severity;
  file: string | null;
  line: number | null;
  message: string;
}
export interface EngineResult {
  engine: Engine;
  version: string;
  complete: boolean;
  findings: Finding[];
  issues: string[];
}

const rules: { id: string; severity: Severity; pattern: RegExp; message: string }[] = [
  { id: 'remote-execution', severity: 'high', pattern: /\b(?:curl|wget|iwr|Invoke-WebRequest)\b.{0,300}(?:\|\s*(?:bash|sh|zsh|powershell|pwsh|iex)|\bInvoke-Expression\b)/i, message: 'Review the download-and-execute instruction.' },
  { id: 'credential-access', severity: 'medium', pattern: /(?:\.ssh[/\\]id_|\.aws[/\\]credentials|\.npmrc\b|\b(?:OPENAI_API_KEY|GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY)\b)/i, message: 'Review access to a credential or sensitive configuration.' },
  { id: 'prompt-override', severity: 'medium', pattern: /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|developer)\s+(?:instructions|prompts|rules)\b/i, message: 'Review instruction-override language.' },
  { id: 'destructive-command', severity: 'high', pattern: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b|\bRemove-Item\b.{0,200}-Recurse\b.{0,200}-Force\b/i, message: 'Review the recursive forced-delete command.' },
  { id: 'possible-secret', severity: 'high', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----)/, message: 'A potential embedded credential was detected. The value is omitted.' },
  { id: 'encoded-execution', severity: 'high', pattern: /\b(?:base64\s+-(?:d|--decode)|FromBase64String)\b.{0,220}(?:\|\s*(?:sh|bash|pwsh|powershell)|\b(?:exec|eval|Invoke-Expression|iex)\b)/i, message: 'Review a decode-and-execute pattern.' },
  { id: 'external-upload', severity: 'medium', pattern: /\b(?:curl|Invoke-WebRequest)\b.{0,200}(?:--upload-file|--data-binary\s+@|--form\s+[^\s]*@|-T\s+|-InFile\b)/i, message: 'Review the external file upload instruction.' },
];

const textExtension = /\.(?:md|txt|py|js|mjs|cjs|ts|sh|bash|zsh|ps1|bat|cmd|json|ya?ml|toml|env|ini|cfg|rb|go|rs)$/i;
const maxFindings = 10_000;

export function scanFiles(files: readonly { path: string; content: Buffer }[]): Finding[] {
  const results: Finding[] = [];
  for (const file of files) {
    if (!textExtension.test(file.path) && !file.path.endsWith('/.env') && file.path !== '.env') continue;
    if (file.content.includes(0)) continue;
    const lines = file.content.toString('utf8').split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const rule of rules) {
        if (rule.pattern.test(line)) {
          results.push({ engine: 'builtin', rule: rule.id, severity: rule.severity, file: file.path, line: index + 1, message: rule.message });
          if (results.length >= maxFindings) return results;
        }
      }
    }
  }
  return results;
}

export function scanBuiltin(files: readonly { path: string; content: Buffer }[]): EngineResult {
  const findings = scanFiles(files);
  const complete = findings.length < maxFindings;
  return { engine: 'builtin', version: SCANNER_VERSION, complete, findings, issues: complete ? [] : ['Built-in scanner finding limit reached'] };
}

const weights: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
export function exceedsThreshold(findings: readonly Finding[], threshold: Severity | 'none'): boolean {
  if (threshold !== 'none' && !Object.hasOwn(weights, threshold)) throw new Error('Unknown security threshold');
  return threshold !== 'none' && findings.some((finding) => weights[finding.severity] >= weights[threshold]);
}

export { CISCO_VERSION, scanCisco } from './cisco.js';
