import type { AuditReport } from '@skillhub/core';
import type { CheckState, Finding } from './projectsModel.js';

export type { AuditReport };
export type AuditSubject = AuditReport['subjects'][number];
export const auditSeverities = ['critical', 'high', 'medium', 'low', 'info'] as const;
export const auditEngines = ['builtin', 'cisco'] as const;
export const findingsPageSize = 50;

export interface AuditFinding {
  subject: AuditSubject;
  finding: Finding;
}

export interface AuditFilters {
  severity: Finding['severity'] | '';
  engine: Finding['engine'] | '';
  query: string;
}

export function auditState(report: Pick<AuditReport, 'complete' | 'policyFailed' | 'integrityFailed' | 'ok'> | null): CheckState {
  if (!report?.complete) return 'unknown';
  if (report.policyFailed || report.integrityFailed) return 'fail';
  return report.ok ? 'pass' : 'unknown';
}

export function subjectIntegrityFailed(subject: AuditSubject): boolean {
  return ['modified', 'missing', 'invalid', 'stale'].includes(subject.status) ||
    (!!subject.expectedDigest && (subject.expectedDigest !== subject.digest || subject.status !== 'tracked'));
}

export function auditFindings(report: AuditReport): AuditFinding[] {
  return report.subjects.flatMap(subject => (subject.audit?.findings ?? []).map(finding => ({ subject, finding })));
}

export function severityCounts(findings: readonly AuditFinding[]): Record<Finding['severity'], number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const { finding } of findings) counts[finding.severity]++;
  return counts;
}

export function filterFindings(findings: readonly AuditFinding[], { severity, engine, query }: AuditFilters): AuditFinding[] {
  const search = query.trim().toLocaleLowerCase();
  return findings.filter(({ subject, finding }) =>
    (!severity || severity === finding.severity) && (!engine || engine === finding.engine) &&
    (!search || [subject.name, subject.agent, subject.path, finding.rule, finding.message, finding.file,
      finding.file && finding.line !== null ? finding.file + ':' + finding.line : null, finding.severity, finding.engine]
      .some(value => value?.toLocaleLowerCase().includes(search))));
}
