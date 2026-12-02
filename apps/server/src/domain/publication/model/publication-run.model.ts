import type { KnowledgeLevel, TopicPriority } from '../../account';
import type { EvidencePack } from '../../research';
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
  /**
   * Editorial quality flags (absent when none): OVERLONG_TITLE / TITLE_DUPLICATES_ABSTRACT lower
   * the total; NO_DEMONSTRATED_FINDINGS means significance 0. None rejects a paper by itself.
   */
  flags?: string[];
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

/**
 * Evidence decision for one selected article (article-v6). Kept in the checkpoint so a resumed
 * run writes with exactly the same passages (no new download, no different excerpts).
 */
export interface EvidenceDecision {
  status: 'ATTACHED' | 'NONE';
  /** Deterministic gaps that called for full text (empty: the abstract was sufficient). */
  gaps: string[];
  /** Why nothing was attached (no gap, not prioritised, unavailable, limits, budget). */
  reason?: string;
  /**
   * Retrieval was attempted for this edition (successful or not). Counts against the edition's
   * paper limit for every later attempt of the run and is never attempted again.
   */
  attempted?: boolean;
  pack?: EvidencePack;
}

export interface OmittedArticle {
  analysisId: string;
  paperId: string;
  role: ArticleRole;
  format: ArticleFormat;
  /** Rejected writing attempts of the article (the bounded retry limit). */
  attempts: number;
  errorKind: string;
  /** The last validation message (our own wording; no model output beyond its quote). */
  reason: string;
  at: string;
}

export interface RecoveryAudit {
  requestedAt: string;
  /** Free-text operator reason (bounded). */
  reason: string | null;
  attemptCountBefore: number;
  lastError: { kind: string | null; message: string | null };
  /** Articles whose bounded retries were exhausted on article-local failures (to be omitted). */
  exhausted: { analysisId: string; errorKind: string; attempts: number; fingerprint: string }[];
}

/** Persisted checkpoints: a restarted run resumes here instead of repeating paid work. */
export interface PublicationCheckpoint {
  /** Which shared research jobs belong to this edition, even after preferences change. */
  researchTopicKeys?: string[];
  selection?: SelectedArticle[];
  variantIds?: Record<string, string>;
  outlook?: OutlookReportModel;
  /**
   * Selected articles left out of the edition after their bounded retries were used up on
   * validation failures (with the reason). The published issue, its Ufuk Raporu and layout are
   * built from the remaining articles.
   */
  omitted?: OmittedArticle[];
  /**
   * Audit of the single operator recovery of an exhausted edition (`publication:recover`).
   * Present at most once; a recovered run is never recovered again.
   */
  recovery?: RecoveryAudit;
  /**
   * Audit of the single resume of an edition blocked at OUTLOOK by the provider's rejection of
   * an obsolete outlook contract (`publication:resume-outlook`). Present at most once.
   */
  outlookResume?: {
    requestedAt: string;
    reason: string | null;
    attemptCountBefore: number;
    rejected: { promptVersion: string; fingerprint: string; errorMessage: string };
    contract: { promptVersion: string; schemaVersion: number; validationVersion?: string };
  };
  /**
   * Audits of render-only recoveries (`publication:resume-render`), oldest first, append-only and
   * bounded (MAX_RENDER_RECOVERIES). Each keeps the failure it recovered from, since completing
   * the run clears the run's error fields.
   */
  renderRecoveries?: RenderRecoveryAudit[];
  /** Per analysisId; absent in checkpoints written before article-v6 (planned on resume). */
  evidence?: Record<string, EvidenceDecision>;
  /**
   * Article prompt version of the latest claim. A retryable run that exhausted its attempts under
   * an older version gets a fresh attempt budget once, when a new version can change the outcome.
   */
  writerVersion?: string;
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

/** One audited render-only recovery of a FROZEN issue (no generation of any kind). */
export interface RenderRecoveryAudit {
  requestedAt: string;
  reason: string;
  attemptCountBefore: number;
  /** The failure being recovered from, as recorded on the run. */
  failure: { stage: string; errorKind: string | null; errorMessage: string | null };
  templateVersion: string;
  issue: { id: string; issueNumber: number; contentHash: string };
  /** The successful render preflight that made the recovery eligible. */
  preflight: { pages: number | null; promoted: string[]; flowing: string[] };
}
