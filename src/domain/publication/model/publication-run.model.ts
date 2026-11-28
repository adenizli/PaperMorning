import type { KnowledgeLevel, TopicPriority } from '../../account';
import type { ArticleFormat } from './article-variant.model';
import type { ArticleRole } from './issue-content.model';
import type { OutlookReportModel } from './outlook-report.model';

export enum PublicationRunStatus {
  RUNNING = 'RUNNING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

export enum PublicationStage {
  SELECTING = 'SELECTING',
  WRITING = 'WRITING',
  OUTLOOK = 'OUTLOOK',
  RENDERING = 'RENDERING',
  READY = 'READY',
}

/** Deterministic editorial scores (0..1), kept in the checkpoint for transparency. */
export interface EditorialScores {
  relevance: number;
  significance: number;
  recency: number;
  novelty: number;
  priorityWeight: number;
  total: number;
}

export interface SelectedArticle {
  analysisId: string;
  paperId: string;
  topicKey: string;
  role: ArticleRole;
  priority: TopicPriority;
  knowledgeLevel: KnowledgeLevel;
  /** Absent in checkpoints written before article-v4: derived from the role. */
  format?: ArticleFormat;
  scores?: EditorialScores;
}

/** COVER/FEATURE were full articles, BRIEF the short ones (pre-v4 checkpoints). */
export function formatOf(selection: SelectedArticle): ArticleFormat {
  return selection.format ?? (selection.role === 'BRIEF' ? 'HALF_PAGE' : 'FULL_PAGE');
}

/** Persisted checkpoints: a restarted run resumes here instead of repeating paid work. */
export interface PublicationCheckpoint {
  selection?: SelectedArticle[];
  variantIds?: Record<string, string>;
  outlook?: OutlookReportModel;
}

export interface PublicationRunModel {
  id: string;
  userId: string;
  issueDate: string;
  status: PublicationRunStatus;
  stage: PublicationStage;
  checkpoint: PublicationCheckpoint;
  attemptCount: number;
  retryable: boolean;
  errorKind: string | null;
  errorMessage: string | null;
  nextAttemptAt: Date | null;
  /** While RUNNING: the claim's lease; after it, another worker may take the run over. */
  leaseExpiresAt: Date | null;
  lateAt: Date | null;
  issueId: string | null;
  startedAt: Date;
  completedAt: Date | null;
  updatedAt: Date;
}
