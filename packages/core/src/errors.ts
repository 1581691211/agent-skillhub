export class SkillHubError extends Error {
  constructor(message: string, public readonly exitCode: 1 | 2 | 3 = 1) {
    super(message);
    this.name = 'SkillHubError';
  }
}

export function conflict(message: string): never {
  throw new SkillHubError(message, 3);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
