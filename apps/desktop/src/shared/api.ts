import type { z } from 'zod';
import type { inputs } from '../backend/inputs.js';
import type { DesktopService, Result } from '../backend/service.js';

type ServiceMethod = keyof typeof inputs;
type Input<K extends ServiceMethod> = z.input<(typeof inputs)[K]>;
type Endpoint<K extends ServiceMethod> = {} extends Input<K>
  ? (input?: Input<K>) => ReturnType<DesktopService[K]>
  : (input: Input<K>) => ReturnType<DesktopService[K]>;

export type DesktopApi = {
  [K in Exclude<ServiceMethod, 'exportAuditReport'>]: Endpoint<K>;
} & {
  getDataHome(): Promise<Result<string>>;
  chooseDirectory(input: { purpose: 'project' | 'source' }): Promise<Result<string | null>>;
  chooseFile(input: { purpose: 'lock' | 'scanner' }): Promise<Result<string | null>>;
  exportAuditReport(input: Omit<Input<'exportAuditReport'>, 'path'>): ReturnType<DesktopService['exportAuditReport']>;
  openExternalUrl(input: { url: string }): Promise<Result<void>>;
};

declare global {
  interface Window {
    skillhub: DesktopApi;
  }
}
