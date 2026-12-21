import { describe, expect, it } from 'vitest';
import {
  auditFindings, auditState, filterFindings, severityCounts, subjectIntegrityFailed, type AuditReport, type AuditSubject,
} from '../src/renderer/views/auditModel.js';

const emptyReport: AuditReport = {
  scope: 'project', root: '/project', complete: true, policyFailed: false, integrityFailed: false,
  ok: true, threshold: 'high', issues: [], subjects: [], findingsCount: 0, scanned: 0,
};

const subject: AuditSubject = {
  name: 'example', agent: 'codex', path: '/project/example', status: 'tracked',
  digest: 'sha256:one', expectedDigest: 'sha256:one',
  audit: { digest: 'sha256:one', complete: true, engines: [], findings: [
    { engine: 'builtin', rule: 'remote-execution', severity: 'high', file: 'SKILL.md', line: 12, message: 'Review execution' },
    { engine: 'cisco', rule: 'secret', severity: 'critical', file: 'config.json', line: 3, message: 'Credential finding' },
    { engine: 'builtin', rule: 'other', severity: 'info', file: null, line: null, message: 'Information' },
  ] },
};
const findings = auditFindings({ ...emptyReport, subjects: [subject, { ...subject, agent: 'claude-code', path: '/project/other' }] });
const noFilters = { severity: '', engine: '', query: '' } as const;

describe('Audit model', () => {
  it('gives incomplete coverage precedence even when findings count is zero or policy and integrity fail', () => {
    expect(auditState(null)).toBe('unknown');
    for (const policyFailed of [true, false]) {
      for (const integrityFailed of [true, false]) {
        const report = { ...emptyReport, complete: false, ok: false, policyFailed, integrityFailed };
        expect(auditState(report)).toBe('unknown');
        expect(auditState({ ...report, findingsCount: 10 })).toBe('unknown');
      }
    }
    expect(auditState({ ...emptyReport, complete: false })).toBe('unknown');
  });

  it('requires complete coverage and report.ok for Pass and reports both failure kinds', () => {
    expect(auditState(emptyReport)).toBe('pass');
    expect(auditState({ ...emptyReport, policyFailed: true, ok: false })).toBe('fail');
    expect(auditState({ ...emptyReport, integrityFailed: true, ok: false })).toBe('fail');
    expect(auditState({ ...emptyReport, ok: false })).toBe('unknown');
  });

  it('counts all severities per location just as the Core report does', () => {
    expect(severityCounts(findings)).toEqual({ critical: 2, high: 2, medium: 0, low: 0, info: 2 });
    expect(severityCounts(auditFindings(emptyReport))).toEqual({ critical: 0, high: 0, medium: 0, low: 0, info: 0 });
    expect(auditFindings({ ...emptyReport, subjects: [{ ...subject, audit: undefined, issue: 'Unavailable' }] })).toEqual([]);
  });

  it('combines severity, engine and case-insensitive search across subject and finding fields', () => {
    expect(filterFindings(findings, noFilters)).toEqual(findings);
    expect(filterFindings(findings, { ...noFilters, severity: 'high' })).toHaveLength(2);
    expect(filterFindings(findings, { ...noFilters, engine: 'cisco' })).toHaveLength(2);
    expect(filterFindings(findings, { severity: 'critical', engine: 'builtin', query: '' })).toEqual([]);
    expect(filterFindings(findings, { severity: 'high', engine: 'builtin', query: '  skill.MD:12 ' })).toHaveLength(2);
    expect(filterFindings(findings, { ...noFilters, query: 'Credential' })).toHaveLength(2);
    expect(filterFindings(findings, { ...noFilters, query: 'claude-code' })).toHaveLength(3);
    expect(filterFindings(findings, { ...noFilters, query: 'remote-execution' })).toHaveLength(2);
    expect(filterFindings(findings, { ...noFilters, query: 'nonexistent' })).toEqual([]);
  });

  it('matches Core integrity failures for modified, missing, invalid, stale and mismatched locked content', () => {
    expect(subjectIntegrityFailed(subject)).toBe(false);
    for (const status of ['modified', 'missing', 'invalid', 'stale', 'untracked']) {
      expect(subjectIntegrityFailed({ ...subject, status })).toBe(true);
    }
    expect(subjectIntegrityFailed({ ...subject, digest: 'different' })).toBe(true);
    expect(subjectIntegrityFailed({ ...subject, status: 'untracked', expectedDigest: undefined })).toBe(false);
  });
});
