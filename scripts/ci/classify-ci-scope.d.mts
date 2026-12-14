export function isDocsOnlyPath(path: string): boolean;

export function classifyDocsOnly(paths: readonly string[]): boolean;

export function listChangedFiles(baseSha: string, headSha: string, cwd?: string): string[];

export interface ScopeDecision {
  docsOnly: boolean;
  files: string[];
  reason: string;
}

export function decideScope(input: {
  eventName: string | undefined;
  baseSha: string | undefined;
  headSha: string | undefined;
  cwd?: string;
}): ScopeDecision;

export function describeScope(decision: ScopeDecision): string[];
