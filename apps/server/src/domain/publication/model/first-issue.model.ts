export const FIRST_ISSUE_STATES = [
  'SELECT_TOPICS',
  'AVAILABLE',
  'PREPARING',
  'READY',
  'FAILED',
] as const;
export const FIRST_ISSUE_FAILURES = [
  'NO_ELIGIBLE_RESEARCH',
  'BUDGET_EXCEEDED',
  'PREPARATION_FAILED',
] as const;

export interface FirstIssueStatus {
  state: (typeof FIRST_ISSUE_STATES)[number];
  issueId?: string;
  failure?: (typeof FIRST_ISSUE_FAILURES)[number];
  canRetry?: boolean;
  retryAt?: Date | null;
}
