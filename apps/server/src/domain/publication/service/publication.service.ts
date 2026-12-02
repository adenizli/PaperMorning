import { Injectable, Logger } from '@nestjs/common';
import { DateTime } from 'luxon';
import { ClaimLostError } from '../../../common/persistence/claim-lost.error';
import { LeaseHeartbeat } from '../../../common/persistence/lease-heartbeat';
import { AppConfig } from '../../../config/app.config';
import {
  KnowledgeLevel,
  PreferenceService,
  ReaderProfileModel,
  TopicPriority,
} from '../../account';
import { LlmService } from '../../../service/llm/llm.service';
import {
  PaperEvidenceService,
  ResearchQueryService,
  ResearchRunStatus,
  ResearchService,
} from '../../research';
import type { EvidencePack, ResearchPaperView } from '../../research';
import { shiftDate } from '../../../common/time/calendar-date';
import type { FirstIssueStatus } from '../model/first-issue.model';
import { IssueModel, IssueStatus } from '../model/issue.model';
import {
  EvidenceDecision,
  OmittedArticle,
  PublicationCheckpoint,
  PublicationRunModel,
  PublicationRunStatus,
  RecoveryAudit,
  RenderRecoveryAudit,
  PublicationStage,
  SelectedArticle,
  formatOf,
} from '../model/publication-run.model';
import { PublicationRunRepositoryService } from '../repository/publication-run-repository.service';
import {
  ARTICLE_WRITER_VERSION,
  ArticleTrialReport,
  ArticleWritingService,
} from './article-writing.service';
import { EditorialService } from './editorial.service';
import { evidenceGaps, planEvidence } from './evidence-planner';
import { ComposedArticle, IssueService } from './issue.service';
import {
  GRAMMAR_TOO_LARGE,
  OUTLOOK_PROMPT_VERSION,
  OUTLOOK_SCHEMA_VERSION,
  OUTLOOK_VALIDATION_VERSION,
  OutlookAction,
  OutlookPaper,
  OutlookPlan,
  OutlookService,
  OutlookTrace,
  schemaShape,
} from './outlook.service';
import { OUTLOOK_VALIDATOR_REVISION } from './outlook-diagnostics';
import { OUTLOOK_REPAIR_VERSION } from './outlook-repair';
import { ISSUE_TEMPLATE_VERSION } from '../../../service/pdf/issue-html.template';
import { MAX_OUTLOOK_ATTEMPTS } from '../repository/outlook-generation-repository.service';
import type { OutlookDraftRecord } from '../repository/outlook-draft-repository.service';
import { LlmTask } from '../../../service/llm/llm.types';
import { PublicationError } from './publication-error';

/** Below this, a slice of the edition's evidence budget is not worth a passage. */
const MIN_EVIDENCE_TOKENS = 200;

/** Bounded wait for another worker's in-flight research run of the same topic/day. */
const RESEARCH_WAIT_MS = 20 * 60_000;
const RESEARCH_POLL_MS = 2_000;

export type PrepareOutcome = 'READY' | 'IN_PROGRESS' | 'FAILED' | 'SKIPPED' | 'NOT_RECOVERABLE';

/** What `publication:resume-outlook` would do (read-only), and why it would refuse. */
export interface OutlookResumePlan {
  resumable: boolean;
  refusals: string[];
  run: {
    id: string;
    status: string;
    stage: string;
    attempts: number;
    retryable: boolean;
    errorKind: string | null;
    errorMessage: string | null;
    resumedAt: string | null;
  } | null;
  papers: { paperKey: string; analysisId: string; title: string }[];
  /** The recorded provider rejection of the obsolete contract for exactly these papers. */
  rejected: { fingerprint: string; promptVersion: string; errorMessage: string } | null;
  /** The current contract's stored generation for these papers (COMPLETED = reused, no call). */
  current: {
    fingerprint: string;
    status: string | null;
    retryable: boolean | null;
    attempts: number;
    maxAttempts: number;
    errorKind: string | null;
    errorMessage: string | null;
    /** What the Ufuk Raporu step would do (see OutlookService.planFor). */
    plannedAction: OutlookAction;
  } | null;
  articleCallsIfExecuted: number;
  /** Upper bound: a generation and at most one targeted repair (0 for a reusable report). */
  outlookCallsIfExecuted: number;
  budget: { remainingUsd: number; neededUsd: number } | null;
}

/** Render-only recoveries per publication run (each audited; never reset). */
export const MAX_RENDER_RECOVERIES = 2;

/** What `publication:resume-render` would do (read-only), and why it would refuse. */
export interface RenderResumePlan {
  recoverable: boolean;
  /** The issue is READY: nothing to do (idempotent). */
  alreadyReady: boolean;
  refusals: string[];
  issue: {
    id: string;
    status: string;
    issueNumber: number;
    contentHash: string;
    pdfSha256: string | null;
  } | null;
  run: {
    id: string;
    status: string;
    stage: string;
    attempts: number;
    maxAttempts: number;
    retryable: boolean;
    errorKind: string | null;
    errorMessage: string | null;
    renderRecoveries: number;
    maxRenderRecoveries: number;
  } | null;
  templateVersion: string;
  /** Preflight render of the frozen snapshot with the current template (nothing stored). */
  preflight: {
    outcome: 'OK' | 'FAILED';
    pages: number | null;
    bytes: number;
    promoted: string[];
    flowing: string[];
    slots: { key: string; kind: string; zoom: number }[];
    durationMs: number;
    error: string | null;
  } | null;
  articleCalls: 0;
  outlookCalls: 0;
  llmCalls: 0;
}

/** What `publication:recover` would do (read-only), and why it would refuse. */
export interface RecoveryPlan {
  recoverable: boolean;
  refusals: string[];
  run: {
    id: string;
    status: string;
    attempts: number;
    maxAttempts: number;
    retryable: boolean;
    errorKind: string | null;
    errorMessage: string | null;
    recoveredAt: string | null;
  } | null;
  /** Articles that exhausted their bounded retries on article-local failures (to be omitted). */
  exhausted: {
    analysisId: string;
    paperId: string;
    role: string;
    format: string;
    errorKind: string;
    attempts: number;
    fingerprint: string;
    error: string;
  }[];
  /** The recovered edition in order (the first leads); FINISHED articles are not rewritten. */
  kept: {
    analysisId: string;
    paperId: string;
    role: string;
    format: string;
    article: 'FINISHED' | 'TO_WRITE';
  }[];
  /** Claude calls an execution would make (articles still to write + the Ufuk Raporu). */
  llmCallsIfExecuted: number;
  budget: { remainingUsd: number; neededUsd: number } | null;
}

export interface PrepareResult {
  outcome: PrepareOutcome;
  issue: IssueModel | null;
  run: PublicationRunModel | null;
  reason?: string;
}

/**
 * Public entrypoint: prepare one reader's issue for one local date. Idempotent per
 * (reader, date); every stage is checkpointed so restarts resume without repeating paid work.
 */
@Injectable()
export class PublicationService {
  private readonly logger = new Logger(PublicationService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly preferences: PreferenceService,
    private readonly research: ResearchService,
    private readonly researchQuery: ResearchQueryService,
    private readonly editorial: EditorialService,
    private readonly writer: ArticleWritingService,
    private readonly outlook: OutlookService,
    private readonly issues: IssueService,
    private readonly runs: PublicationRunRepositoryService,
    private readonly llm: LlmService,
    private readonly evidence: PaperEvidenceService,
  ) {}

  /**
   * `force` (operator CLI only) skips the retry back-off of a FAILED run and nothing else: an
   * active lease, the attempt limit, validation and the daily LLM budget all still apply.
   */
  async prepareIssue(
    userId: string,
    issueDate: string,
    options: { force?: boolean } = {},
  ): Promise<PrepareResult> {
    const existing = await this.issues.findByUserDate(userId, issueDate);
    if (existing?.status === IssueStatus.READY)
      return { outcome: 'READY', issue: existing, run: null };

    const profile = await this.preferences.getForUser(userId);
    if (profile.topics.length === 0) {
      return {
        outcome: 'SKIPPED',
        issue: null,
        run: null,
        reason: 'Reader has no topic preferences',
      };
    }

    const claim = await this.claimPreparation(userId, issueDate, options.force);
    switch (claim.outcome) {
      case 'COMPLETED':
        return {
          outcome: 'READY',
          issue: await this.issues.findByUserDate(userId, issueDate),
          run: claim.run,
        };
      case 'BUSY':
        return { outcome: 'IN_PROGRESS', issue: null, run: claim.run };
      case 'EXHAUSTED':
      case 'BACKOFF':
        return {
          outcome: 'FAILED',
          issue: null,
          run: claim.run,
          reason: claim.run.errorMessage ?? claim.outcome,
        };
    }

    return this.runClaimed(claim.run, claim.claimToken, profile, issueDate);
  }

  /** Look up the reader's first issue, or claim its preparation before acknowledging a request. */
  async firstIssue(userId: string, start = false): Promise<FirstIssueStatus> {
    const readyId = await this.issues.findFirstReadyId(userId);
    if (readyId) return { state: 'READY', issueId: readyId };

    const profile = await this.preferences.getForUser(userId);
    const now = DateTime.utc();
    const today = now.setZone(profile.reader.timezone).toISODate();
    if (!today) throw new Error('Invalid reader timezone');
    const latest = await this.runs.findLatestForUser(userId);
    const nowMs = now.toMillis();
    const status = latest ? this.firstRunStatus(latest, nowMs) : null;
    // Keep tracking an active run across local midnight and avoid a second date if the timezone
    // moves backwards. Older failed runs do not prevent a first issue for a new research window.
    if (status?.state === 'PREPARING' || status?.state === 'READY') return status;
    const run = latest && latest.issueDate >= today ? latest : null;
    if (profile.topics.length === 0) return { state: 'SELECT_TOPICS' };
    if (!start) return (run && status) ?? { state: 'AVAILABLE' };

    const issueDate = run?.issueDate ?? today;
    const claim = await this.claimPreparation(userId, issueDate);
    if (claim.outcome === 'CLAIMED') {
      // The durable lease, retry limits and checkpoints are shared with the scheduler and CLI.
      // A browser reload or HTTP timeout cannot start a second worker for this reader/day.
      void this.runClaimed(claim.run, claim.claimToken, profile, issueDate).catch(
        (error: unknown) =>
          this.logger.error(`First issue ${userId}/${issueDate}: ${String(error)}`),
      );
      return { state: 'PREPARING' };
    }
    return this.firstRunStatus(claim.run, nowMs);
  }

  private claimPreparation(userId: string, issueDate: string, ignoreBackoff = false) {
    const { publication } = this.config;
    return this.runs.claim(
      userId,
      issueDate,
      publication.leaseSeconds,
      publication.maxPreparationAttempts,
      ARTICLE_WRITER_VERSION,
      ignoreBackoff,
    );
  }

  private firstRunStatus(run: PublicationRunModel, now: number): FirstIssueStatus {
    if (run.status === PublicationRunStatus.COMPLETED && run.issueId)
      return { state: 'READY', issueId: run.issueId };
    if (run.status === PublicationRunStatus.RUNNING) {
      return {
        state: run.leaseExpiresAt && run.leaseExpiresAt.getTime() > now ? 'PREPARING' : 'AVAILABLE',
      };
    }
    const canRetry =
      run.retryable &&
      (run.attemptCount < this.config.publication.maxPreparationAttempts ||
        run.checkpoint.writerVersion !== ARTICLE_WRITER_VERSION);
    const failure =
      run.errorKind === 'NO_ELIGIBLE_RESEARCH' || run.errorKind === 'BUDGET_EXCEEDED'
        ? run.errorKind
        : 'PREPARATION_FAILED';
    return { state: 'FAILED', failure, canRetry, retryAt: canRetry ? run.nextAttemptAt : null };
  }

  /**
   * Read-only plan for recovering an exhausted, unpublished edition (`publication:recover`).
   * Recoverable only when the run is FAILED, retryable and out of attempts under the current
   * article version, was never recovered, and at least one selected article exhausted its own
   * bounded retries on an article-local failure while the remaining articles still make an
   * edition (>= 1 article, full-page lead) that today's LLM budget can finish.
   */
  async planRecovery(userId: string, issueDate: string): Promise<RecoveryPlan> {
    const refuse = (reason: string, partial: Partial<RecoveryPlan> = {}): RecoveryPlan => ({
      recoverable: false,
      refusals: [reason],
      run: null,
      exhausted: [],
      kept: [],
      llmCallsIfExecuted: 0,
      budget: null,
      ...partial,
    });
    const issue = await this.issues.findByUserDate(userId, issueDate);
    if (issue?.status === IssueStatus.READY) return refuse('The issue is READY (immutable)');
    const run = await this.runs.findByUserDate(userId, issueDate);
    if (!run) return refuse('No publication run for this reader and date');
    const maxAttempts = this.config.publication.maxPreparationAttempts;
    const runView = {
      id: run.id,
      status: run.status,
      attempts: run.attemptCount,
      maxAttempts,
      retryable: run.retryable,
      errorKind: run.errorKind,
      errorMessage: run.errorMessage,
      recoveredAt: run.checkpoint.recovery?.requestedAt ?? null,
    };
    const refusals: string[] = [];
    if (run.status !== PublicationRunStatus.FAILED) {
      refusals.push(`The run is ${run.status}, not FAILED (use publication:status)`);
    }
    if (!run.retryable) refusals.push(`Permanent failure ${run.errorKind ?? ''}`.trim());
    if ((run.checkpoint.writerVersion ?? '') !== ARTICLE_WRITER_VERSION) {
      refusals.push(
        'Attempts were used under an older article version: publication:prepare re-arms it',
      );
    } else if (run.attemptCount < maxAttempts) {
      refusals.push(
        `Attempts are not exhausted (${run.attemptCount}/${maxAttempts}): use publication:prepare (--force skips the back-off)`,
      );
    }
    if (run.checkpoint.recovery) {
      refusals.push(`Already recovered once at ${run.checkpoint.recovery.requestedAt}`);
    }
    if (!run.checkpoint.selection?.length) refusals.push('No selection checkpoint');
    if (refusals.length > 0) return { ...refuse(refusals[0]), refusals, run: runView };

    const profile = await this.preferences.getForUser(userId);
    const language = profile.reader.language;
    const checkpoint = run.checkpoint;
    const omittedBefore = new Set((checkpoint.omitted ?? []).map((o) => o.analysisId));
    const selection = checkpoint.selection!.filter((s) => !omittedBefore.has(s.analysisId));
    let views: Map<string, ResearchPaperView>;
    try {
      views = await this.loadViews(
        selection,
        profile.topics.map((t) => t.topicKey),
      );
    } catch (error) {
      return refuse((error as Error).message, { run: runView });
    }
    const finished = await this.writer.findFinished(
      checkpoint.variantIds ?? {},
      selection,
      language,
    );
    const exhausted: RecoveryPlan['exhausted'] = [];
    const keptItems: SelectedArticle[] = [];
    for (const item of selection) {
      if (finished.has(item.analysisId)) {
        keptItems.push(item);
        continue;
      }
      const failure = await this.writer.exhaustedArticleFailure(
        views.get(item.analysisId)!,
        language,
        item.knowledgeLevel,
        formatOf(item),
        checkpoint.evidence?.[item.analysisId]?.pack ?? null,
      );
      if (failure) {
        exhausted.push({
          analysisId: item.analysisId,
          paperId: item.paperId,
          role: item.role,
          format: formatOf(item),
          errorKind: failure.errorKind ?? 'UNKNOWN',
          attempts: failure.attemptCount,
          fingerprint: failure.generationFingerprint,
          error: (failure.errorMessage ?? '').slice(0, 300),
        });
      } else {
        keptItems.push(item);
      }
    }
    const kept = keptItems.map((item, index) => ({
      analysisId: item.analysisId,
      paperId: item.paperId,
      role: index === 0 ? ('COVER' as const) : item.role,
      format: formatOf(item),
      article: finished.has(item.analysisId) ? ('FINISHED' as const) : ('TO_WRITE' as const),
    }));
    if (exhausted.length === 0) {
      refusals.push(
        `No selected article exhausted its retries on an article-local failure; the run's last error (${run.errorKind ?? 'unknown'}) is not recoverable by omission`,
      );
    }
    if (keptItems.length === 0) refusals.push('No article would remain');
    else if (formatOf(keptItems[0]) !== 'FULL_PAGE') {
      refusals.push('The remaining articles have no full-page lead');
    }
    const toWrite = keptItems.filter((i) => !finished.has(i.analysisId));
    const outlookPapers = keptItems.map((item, index) => ({
      paperKey: `P${index + 1}`,
      view: views.get(item.analysisId)!,
    }));
    const outlookCalls =
      outlookPapers.length === 0
        ? 0
        : (await this.outlook.planFor(outlookPapers, language, leadLevelOf(profile))).calls.max;
    const neededUsd =
      keptItems.length === 0
        ? 0
        : await this.neededUsd(
            keptItems,
            toWrite,
            views,
            language,
            leadLevelOf(profile),
            checkpoint.evidence ?? {},
          );
    const { remainingUsd } = await this.llm.budgetStatus();
    if (neededUsd > remainingUsd) {
      refusals.push(
        `Daily LLM budget leaves ${remainingUsd.toFixed(4)} USD; the recovery may need up to ${neededUsd.toFixed(4)} USD`,
      );
    }
    return {
      recoverable: refusals.length === 0,
      refusals,
      run: runView,
      exhausted,
      kept,
      llmCallsIfExecuted: toWrite.length + outlookCalls,
      budget: { remainingUsd, neededUsd },
    };
  }

  /**
   * Executes the plan once: a fenced claim that adds exactly one attempt (the counter goes on,
   * e.g. 6/5) and stores the audit record, then the normal preparation, which omits the exhausted
   * articles, reuses finished ones and writes the Ufuk Raporu for the remaining edition. Budget,
   * validation, fencing and READY immutability are the normal ones.
   */
  async recover(
    userId: string,
    issueDate: string,
    reason: string | null = null,
  ): Promise<PrepareResult & { plan: RecoveryPlan }> {
    const plan = await this.planRecovery(userId, issueDate);
    if (!plan.recoverable || !plan.run) {
      return {
        outcome: 'NOT_RECOVERABLE',
        issue: null,
        run: null,
        reason: plan.refusals.join('; '),
        plan,
      };
    }
    const { publication } = this.config;
    const audit: RecoveryAudit = {
      requestedAt: new Date().toISOString(),
      reason: reason?.slice(0, 300) ?? null,
      attemptCountBefore: plan.run.attempts,
      lastError: {
        kind: plan.run.errorKind,
        message: plan.run.errorMessage?.slice(0, 500) ?? null,
      },
      exhausted: plan.exhausted.map((e) => ({
        analysisId: e.analysisId,
        errorKind: e.errorKind,
        attempts: e.attempts,
        fingerprint: e.fingerprint,
      })),
    };
    const claim = await this.runs.claimRecovery(
      plan.run.id,
      plan.run.attempts,
      publication.maxPreparationAttempts,
      publication.leaseSeconds,
      audit as unknown as Record<string, unknown>,
    );
    if (!claim || claim.outcome !== 'CLAIMED') {
      return {
        outcome: 'NOT_RECOVERABLE',
        issue: null,
        run: await this.runs.findById(plan.run.id),
        reason: 'The run changed since the plan (claimed, recovered or completed meanwhile)',
        plan,
      };
    }
    this.logger.warn(
      `Recovery of ${userId}/${issueDate} (attempt ${claim.run.attemptCount}, was ${audit.attemptCountBefore}/${publication.maxPreparationAttempts}): omitting ${audit.exhausted.map((e) => `${e.analysisId} (${e.errorKind} x${e.attempts})`).join(', ')}`,
    );
    const profile = await this.preferences.getForUser(userId);
    return { ...(await this.runClaimed(claim.run, claim.claimToken, profile, issueDate)), plan };
  }

  /**
   * Isolated trial of ONE selected article of a reader/day edition (`article:trial`): the article
   * is found in the run's checkpointed selection (by analysis id or a title substring) and tried
   * with exactly its production inputs (format, level, evidence, retry feedback). No run claim, no
   * variant, no issue; `execute` makes a single budgeted call.
   */
  async trialArticle(
    userId: string,
    issueDate: string,
    target: { analysisId?: string; titleMatch?: string },
    execute: boolean,
  ): Promise<ArticleTrialReport & { analysisId: string; title: string }> {
    const run = await this.runs.findByUserDate(userId, issueDate);
    const selection = run?.checkpoint.selection ?? [];
    if (selection.length === 0) {
      throw new PublicationError(
        'NO_SELECTION',
        'No checkpointed selection for this reader/date',
        false,
      );
    }
    const profile = await this.preferences.getForUser(userId);
    const views = await this.loadViews(
      selection,
      profile.topics.map((t) => t.topicKey),
    );
    const needle = target.titleMatch?.toLocaleLowerCase();
    const matches = selection.filter((item) =>
      target.analysisId
        ? item.analysisId === target.analysisId
        : views
            .get(item.analysisId)!
            .title.toLocaleLowerCase()
            .includes(needle ?? '\u0000'),
    );
    if (matches.length !== 1) {
      throw new PublicationError(
        'NO_UNIQUE_ARTICLE',
        `${matches.length} selected articles match; use --analysis <id>`,
        false,
      );
    }
    const item = matches[0];
    const view = views.get(item.analysisId)!;
    const report = await this.writer.trial(
      view,
      profile.reader.language,
      item.knowledgeLevel,
      formatOf(item),
      run!.checkpoint.evidence?.[item.analysisId]?.pack ?? null,
      execute,
    );
    return { ...report, analysisId: item.analysisId, title: view.title.slice(0, 200) };
  }

  /**
   * The edition the Ufuk Raporu is written for, exactly as preparation builds it: the
   * checkpointed selection minus omitted articles, in order, keyed P1..Pn; plus the articles not
   * yet written (a report for an incomplete edition could cite a different paper set).
   */
  private async outlookEdition(run: PublicationRunModel, profile: ReaderProfileModel) {
    const omitted = new Set((run.checkpoint.omitted ?? []).map((o) => o.analysisId));
    const selection = (run.checkpoint.selection ?? []).filter((s) => !omitted.has(s.analysisId));
    const language = profile.reader.language;
    const views = await this.loadViews(
      selection,
      profile.topics.map((t) => t.topicKey),
    );
    const finished = await this.writer.findFinished(
      run.checkpoint.variantIds ?? {},
      selection,
      language,
    );
    return {
      language,
      level: leadLevelOf(profile),
      papers: selection.map((item, index) => ({
        paperKey: `P${index + 1}`,
        view: views.get(item.analysisId)!,
      })),
      unfinished: selection.filter((s) => !finished.has(s.analysisId)).map((s) => s.analysisId),
    };
  }

  /**
   * Read-only plan for resuming an edition blocked at OUTLOOK by the provider's grammar-size
   * rejection of an obsolete outlook contract. Narrow on purpose: the run must be FAILED with
   * that exact non-retryable rejection, every remaining article must already be written, the
   * rejection must be recorded for an obsolete contract and exactly this paper set, and it must
   * never have been resumed this way. Other HTTP 400s stay permanent.
   */
  async planOutlookResume(userId: string, issueDate: string): Promise<OutlookResumePlan> {
    const plan: OutlookResumePlan = {
      resumable: false,
      refusals: [],
      run: null,
      papers: [],
      rejected: null,
      current: null,
      articleCallsIfExecuted: 0,
      outlookCallsIfExecuted: 0,
      budget: null,
    };
    const refuse = (reason: string) => {
      plan.refusals.push(reason);
      return plan;
    };
    const issue = await this.issues.findByUserDate(userId, issueDate);
    if (issue?.status === IssueStatus.READY) return refuse('The issue is READY (immutable)');
    const run = await this.runs.findByUserDate(userId, issueDate);
    if (!run) return refuse('No publication run for this reader and date');
    plan.run = {
      id: run.id,
      status: run.status,
      stage: run.stage,
      attempts: run.attemptCount,
      retryable: run.retryable,
      errorKind: run.errorKind,
      errorMessage: run.errorMessage?.slice(0, 500) ?? null,
      resumedAt: run.checkpoint.outlookResume?.requestedAt ?? null,
    };
    if (run.status !== PublicationRunStatus.FAILED) return refuse(`The run is ${run.status}`);
    if (run.retryable) return refuse('The failure is retryable: use publication:prepare');
    if (run.errorKind !== 'REQUEST_REJECTED' || run.stage !== PublicationStage.OUTLOOK) {
      return refuse(
        `The run failed with ${run.errorKind ?? 'unknown'} at ${run.stage}, not a rejected Ufuk Raporu`,
      );
    }
    if (!GRAMMAR_TOO_LARGE.test(run.errorMessage ?? '')) {
      return refuse(
        'The rejection is not the grammar-size rejection of the obsolete outlook schema',
      );
    }
    if (run.checkpoint.outlookResume) {
      return refuse(`Already resumed once at ${run.checkpoint.outlookResume.requestedAt}`);
    }
    if (!run.checkpoint.selection?.length) return refuse('No selection checkpoint');
    const profile = await this.preferences.getForUser(userId);
    const edition = await this.outlookEdition(run, profile);
    plan.papers = edition.papers.map((p) => ({
      paperKey: p.paperKey,
      analysisId: p.view.analysisId,
      title: p.view.title.slice(0, 160),
    }));
    if (edition.unfinished.length > 0) {
      return refuse(
        `Articles still to write (${edition.unfinished.join(', ')}): use publication:prepare`,
      );
    }
    plan.rejected = await this.outlook.obsoleteGrammarRejection(
      edition.papers,
      edition.language,
      edition.level,
    );
    if (!plan.rejected) {
      return refuse(
        'No recorded grammar rejection of an obsolete outlook contract for these papers',
      );
    }
    const outlookPlan = await this.outlook.planFor(edition.papers, edition.language, edition.level);
    plan.current = {
      ...(await this.outlook.currentGeneration(edition.papers, edition.language, edition.level)),
      plannedAction: outlookPlan.action,
    };
    if (outlookPlan.action === 'NOT_RETRYABLE') {
      return refuse(
        `The current outlook contract was also rejected permanently (${plan.current.errorKind ?? 'unknown'})`,
      );
    }
    if (outlookPlan.action === 'EXHAUSTED') {
      return refuse(
        `The current outlook contract used ${plan.current.attempts}/${MAX_OUTLOOK_ATTEMPTS} attempts and no stored draft passes validation (inspect with outlook:drafts)`,
      );
    }
    if (outlookPlan.action === 'BUSY') {
      return refuse('An Ufuk Raporu for these papers is being written by another worker');
    }
    const neededUsd = outlookPlan.worstCaseUsd;
    const { remainingUsd } = await this.llm.budgetStatus();
    plan.budget = { remainingUsd, neededUsd };
    plan.outlookCallsIfExecuted = outlookPlan.calls.max;
    if (neededUsd > remainingUsd) {
      return refuse(
        `Daily LLM budget leaves ${remainingUsd.toFixed(4)} USD; the report may need up to ${neededUsd.toFixed(4)} USD`,
      );
    }
    plan.resumable = true;
    return plan;
  }

  /**
   * Executes the plan once: a fenced claim that adds one attempt and records the audit, then the
   * normal preparation, which reuses every written article and writes (or reuses) the Ufuk
   * Raporu under the current contract. Budget, validation, fencing and READY immutability apply.
   */
  async resumeOutlook(
    userId: string,
    issueDate: string,
    reason: string | null = null,
  ): Promise<PrepareResult & { plan: OutlookResumePlan }> {
    const plan = await this.planOutlookResume(userId, issueDate);
    if (!plan.resumable || !plan.run || !plan.rejected) {
      return {
        outcome: 'NOT_RECOVERABLE',
        issue: null,
        run: null,
        reason: plan.refusals.join('; '),
        plan,
      };
    }
    const claim = await this.runs.claimOutlookResume(
      plan.run.id,
      plan.run.attempts,
      this.config.publication.leaseSeconds,
      {
        requestedAt: new Date().toISOString(),
        reason: reason?.slice(0, 300) ?? null,
        attemptCountBefore: plan.run.attempts,
        rejected: plan.rejected,
        contract: {
          promptVersion: OUTLOOK_PROMPT_VERSION,
          schemaVersion: OUTLOOK_SCHEMA_VERSION,
          validationVersion: OUTLOOK_VALIDATION_VERSION,
        },
      },
    );
    if (!claim || claim.outcome !== 'CLAIMED') {
      return {
        outcome: 'NOT_RECOVERABLE',
        issue: null,
        run: await this.runs.findById(plan.run.id),
        reason: 'The run changed since the plan (claimed, resumed or completed meanwhile)',
        plan,
      };
    }
    this.logger.warn(
      `Outlook resume of ${userId}/${issueDate} (attempt ${claim.run.attemptCount}): ${plan.rejected.promptVersion} was rejected by the provider; writing under ${OUTLOOK_PROMPT_VERSION}`,
    );
    const profile = await this.preferences.getForUser(userId);
    return { ...(await this.runClaimed(claim.run, claim.claimToken, profile, issueDate)), plan };
  }

  /**
   * Read-only plan for finishing an edition whose frozen snapshot failed to render
   * (`publication:resume-render`). Eligible only with an existing FROZEN issue, its run FAILED at
   * RENDERING with PDF_RENDER_FAILED, no active run or render lease, fewer than
   * MAX_RENDER_RECOVERIES earlier recoveries, and a successful preflight render of that exact
   * snapshot with the current template (nothing stored). Never calls a model, never touches
   * research, articles, evidence or the Ufuk Raporu.
   */
  async planRenderResume(userId: string, issueDate: string): Promise<RenderResumePlan> {
    const plan: RenderResumePlan = {
      recoverable: false,
      alreadyReady: false,
      refusals: [],
      issue: null,
      run: null,
      templateVersion: ISSUE_TEMPLATE_VERSION,
      preflight: null,
      articleCalls: 0,
      outlookCalls: 0,
      llmCalls: 0,
    };
    const refuse = (reason: string) => {
      plan.refusals.push(reason);
      return plan;
    };
    const issue = await this.issues.findByUserDate(userId, issueDate);
    if (issue) {
      plan.issue = {
        id: issue.id,
        status: issue.status,
        issueNumber: issue.content.issueNumber,
        contentHash: issue.contentHash,
        pdfSha256: issue.pdfSha256,
      };
    }
    const run = await this.runs.findByUserDate(userId, issueDate);
    if (run) {
      plan.run = {
        id: run.id,
        status: run.status,
        stage: run.stage,
        attempts: run.attemptCount,
        maxAttempts: this.config.publication.maxPreparationAttempts,
        retryable: run.retryable,
        errorKind: run.errorKind,
        errorMessage: run.errorMessage?.slice(0, 500) ?? null,
        renderRecoveries: run.checkpoint.renderRecoveries?.length ?? 0,
        maxRenderRecoveries: MAX_RENDER_RECOVERIES,
      };
    }
    if (!issue) return refuse('No issue for this reader and date');
    if (issue.status === IssueStatus.READY) {
      plan.alreadyReady = true;
      return refuse('The issue is READY (immutable): nothing to render');
    }
    if (!run) return refuse('No publication run for this reader and date');
    if (run.status !== PublicationRunStatus.FAILED) return refuse(`The run is ${run.status}`);
    if (run.stage !== PublicationStage.RENDERING || run.errorKind !== 'PDF_RENDER_FAILED') {
      return refuse(
        `The run failed with ${run.errorKind ?? 'unknown'} at ${run.stage}, not PDF_RENDER_FAILED at RENDERING`,
      );
    }
    const recoveries = run.checkpoint.renderRecoveries?.length ?? 0;
    if (recoveries >= MAX_RENDER_RECOVERIES) {
      return refuse(`Render recovery already used ${recoveries}/${MAX_RENDER_RECOVERIES} times`);
    }
    if (await this.issues.hasActiveRenderLease(issue.id)) {
      return refuse('Another worker holds the render lease of this issue');
    }
    try {
      const preflight = await this.issues.preflightRender(issue);
      plan.preflight = {
        outcome: 'OK',
        pages: preflight.pages,
        bytes: preflight.bytes,
        promoted: preflight.layout?.promoted ?? [],
        flowing: preflight.layout?.flowing ?? [],
        slots: preflight.layout?.slots ?? [],
        durationMs: preflight.durationMs,
        error: null,
      };
    } catch (error) {
      plan.preflight = {
        outcome: 'FAILED',
        pages: null,
        bytes: 0,
        promoted: [],
        flowing: [],
        slots: [],
        durationMs: 0,
        error: (error as Error).message.slice(0, 500),
      };
      return refuse(`Render preflight failed: ${(error as Error).message.slice(0, 300)}`);
    }
    plan.recoverable = true;
    return plan;
  }

  /**
   * Finishes the frozen snapshot once: a fenced claim of exactly the planned run state (adds one
   * attempt and appends the audit, keeping earlier audits and the recovered failure), then the
   * existing IssueService render, storage verification and READY finalization. Issue id, content
   * hash, issue number, variants, omissions and the Ufuk Raporu are untouched. A READY issue is
   * returned as is (idempotent).
   */
  async resumeRender(
    userId: string,
    issueDate: string,
    reason: string,
  ): Promise<PrepareResult & { plan: RenderResumePlan }> {
    const plan = await this.planRenderResume(userId, issueDate);
    if (plan.alreadyReady) {
      return {
        outcome: 'READY',
        issue: await this.issues.findByUserDate(userId, issueDate),
        run: await this.runs.findByUserDate(userId, issueDate),
        reason: 'Already READY; nothing changed',
        plan,
      };
    }
    if (!plan.recoverable || !plan.run || !plan.issue || !plan.preflight) {
      return {
        outcome: 'NOT_RECOVERABLE',
        issue: null,
        run: null,
        reason: plan.refusals.join('; '),
        plan,
      };
    }
    const audit: RenderRecoveryAudit = {
      requestedAt: new Date().toISOString(),
      reason: reason.slice(0, 300),
      attemptCountBefore: plan.run.attempts,
      failure: {
        stage: plan.run.stage,
        errorKind: plan.run.errorKind,
        errorMessage: plan.run.errorMessage,
      },
      templateVersion: ISSUE_TEMPLATE_VERSION,
      issue: {
        id: plan.issue.id,
        issueNumber: plan.issue.issueNumber,
        contentHash: plan.issue.contentHash,
      },
      preflight: {
        pages: plan.preflight.pages,
        promoted: plan.preflight.promoted,
        flowing: plan.preflight.flowing,
      },
    };
    const claim = await this.runs.claimRenderRecovery(
      plan.run.id,
      { attemptCount: plan.run.attempts, recoveries: plan.run.renderRecoveries },
      MAX_RENDER_RECOVERIES,
      this.config.publication.leaseSeconds,
      audit as unknown as Record<string, unknown>,
    );
    if (!claim || claim.outcome !== 'CLAIMED') {
      return {
        outcome: 'NOT_RECOVERABLE',
        issue: null,
        run: await this.runs.findById(plan.run.id),
        reason: 'The run changed since the plan (claimed, recovered or completed meanwhile)',
        plan,
      };
    }
    this.logger.warn(
      `Render recovery of ${userId}/${issueDate} (issue ${plan.issue.id}, attempt ${claim.run.attemptCount}, ${ISSUE_TEMPLATE_VERSION}): ${audit.reason}`,
    );
    const lease = new RunLease(
      claim.run.id,
      claim.claimToken,
      this.config.publication.leaseSeconds,
      this.runs,
    );
    try {
      const frozen = await this.issues.findByUserDate(userId, issueDate);
      if (!frozen || frozen.id !== plan.issue.id || frozen.contentHash !== plan.issue.contentHash) {
        throw new PublicationError(
          'ISSUE_CHANGED',
          'The frozen issue changed since the plan',
          false,
        );
      }
      const issue = await this.issues.finishFrozen(frozen);
      return { outcome: 'READY', issue, run: await lease.complete(issue.id), plan };
    } catch (error) {
      if (error instanceof ClaimLostError) {
        const issue = await this.issues.findByUserDate(userId, issueDate);
        const current = await this.runs.findById(claim.run.id);
        if (issue?.status === IssueStatus.READY)
          return { outcome: 'READY', issue, run: current, plan };
        return { outcome: 'IN_PROGRESS', issue: null, run: current, reason: 'Taken over', plan };
      }
      const failure = PublicationError.from(error);
      this.logger.warn(
        `Render recovery of ${userId}/${issueDate} failed: ${failure.kind}: ${failure.message}`,
      );
      // Stays a permanent RENDERING failure: only another audited, bounded recovery continues it
      // (never the full preparation, which would refresh research).
      let failed: PublicationRunModel | null;
      try {
        failed = await lease.fail({
          kind: failure.kind,
          message: failure.message,
          retryable: false,
          nextAttemptAt: null,
        });
      } catch (failError) {
        if (!(failError instanceof ClaimLostError)) throw failError;
        failed = await this.runs.findById(claim.run.id);
      }
      return {
        outcome: 'FAILED',
        issue: null,
        run: failed,
        reason: `${failure.kind}: ${failure.message}`,
        plan,
      };
    } finally {
      lease.stop();
    }
  }

  /** The written edition an isolated Ufuk Raporu run is for (trial, drafts, repair). */
  private async writtenEdition(userId: string, issueDate: string) {
    const run = await this.runs.findByUserDate(userId, issueDate);
    if (!run?.checkpoint.selection?.length) {
      throw new PublicationError(
        'NO_SELECTION',
        'No checkpointed selection for this reader/date',
        false,
      );
    }
    const profile = await this.preferences.getForUser(userId);
    const edition = await this.outlookEdition(run, profile);
    if (edition.unfinished.length > 0) {
      throw new PublicationError(
        'ARTICLES_PENDING',
        `Articles still to write (${edition.unfinished.join(', ')}); the report would cite another set`,
        false,
      );
    }
    return edition;
  }

  private outlookContract() {
    return {
      promptVersion: OUTLOOK_PROMPT_VERSION,
      schemaVersion: OUTLOOK_SCHEMA_VERSION,
      validationVersion: OUTLOOK_VALIDATION_VERSION,
      validatorRevision: OUTLOOK_VALIDATOR_REVISION,
      repairVersion: OUTLOOK_REPAIR_VERSION,
    };
  }

  /**
   * Isolated Ufuk Raporu for an edition's written articles (`outlook:trial`): the same papers,
   * keys and level preparation would use. Dry run: the request configuration, the planned
   * action (reuse, revalidate, repair, generate) and its reservation. `execute`: ONE attempt
   * through the normal outlook path (a generation and at most one targeted repair, or a repair
   * of the stored draft), so a validated report is stored in the shared outlook cache and
   * preparation reuses it instead of paying again. No run state changes.
   */
  async trialOutlook(userId: string, issueDate: string, execute: boolean) {
    const edition = await this.writtenEdition(userId, issueDate);
    const feedback = await this.outlook.retryFeedback(
      edition.papers,
      edition.language,
      edition.level,
    );
    const request = this.outlook.requestFor(edition.papers, edition.level, feedback);
    const plan = await this.outlook.planFor(edition.papers, edition.language, edition.level);
    const report = {
      contract: this.outlookContract(),
      feedbackIncluded: feedback !== null,
      papers: edition.papers.map((p) => ({ paperKey: p.paperKey, analysisId: p.view.analysisId })),
      model: this.llm.modelFor(LlmTask.OUTLOOK),
      effort: request.effort ?? null,
      maxTokens: request.maxTokens,
      schema: schemaShape(request.schema),
      promptBytes: Buffer.byteLength(request.prompt, 'utf8'),
      worstCaseUsd: Number(this.llm.worstCaseCostUsd(request).toFixed(6)),
      current: await this.outlook.currentGeneration(
        edition.papers,
        edition.language,
        edition.level,
      ),
      ...planSummary(plan),
      executed: false,
      result: null as Record<string, unknown> | null,
    };
    if (!execute) return report;
    return this.executeOutlook(edition, report, false);
  }

  /** `outlook:drafts`: the generation, its drafts and the planned action (read-only). */
  async inspectOutlookDrafts(userId: string, issueDate: string) {
    const edition = await this.writtenEdition(userId, issueDate);
    const plan = await this.outlook.planFor(edition.papers, edition.language, edition.level);
    const drafts = plan.generation ? await this.outlook.draftsOf(plan.generation.id) : [];
    return {
      contract: this.outlookContract(),
      papers: edition.papers.map((p) => ({ paperKey: p.paperKey, analysisId: p.view.analysisId })),
      fingerprint: plan.fingerprint,
      generation: plan.generation,
      ...planSummary(plan),
      latestDraft: plan.latestDraft,
      drafts: drafts.map(draftView),
    };
  }

  /**
   * `outlook:repair`: revalidate or repair the stored draft only (never a new generation). Dry
   * run by default; `execute` makes at most one targeted repair call under one attempt, or none
   * when the stored draft already passes the current validator.
   */
  async repairOutlook(userId: string, issueDate: string, execute: boolean) {
    const edition = await this.writtenEdition(userId, issueDate);
    const plan = await this.outlook.planFor(edition.papers, edition.language, edition.level);
    const refusal =
      plan.action === 'REPAIR' || plan.action === 'REVALIDATE'
        ? null
        : `Nothing to repair (${plan.action}: ${plan.reason})`;
    const report = {
      contract: this.outlookContract(),
      fingerprint: plan.fingerprint,
      generation: plan.generation,
      ...planSummary(plan),
      latestDraft: plan.latestDraft,
      refusal,
      executed: false,
      result: null as Record<string, unknown> | null,
    };
    if (!execute || refusal) return report;
    return this.executeOutlook(edition, report, true);
  }

  private async executeOutlook<T extends object>(
    edition: { papers: OutlookPaper[]; language: string; level: KnowledgeLevel },
    report: T,
    repairOnly: boolean,
  ) {
    const trace: OutlookTrace = { calls: [] };
    const run = {
      action: () => trace.action ?? null,
      details: () => ({
        draftRevision: trace.draftRevision ?? null,
        calls: trace.calls,
        repair: trace.repair ?? null,
      }),
    };
    try {
      const outlook = await this.outlook.getOrCreate(
        edition.papers,
        edition.language,
        edition.level,
        { trace, repairOnly },
      );
      return {
        ...report,
        executed: true,
        result: {
          outcome: 'VALID',
          action: run.action(),
          fingerprint: outlook.fingerprint,
          mode: outlook.mode,
          cited: [
            ...new Set(
              [outlook.synthesis, ...outlook.evidence, ...(outlook.contrasts ?? [])].flatMap(
                (c) => c.paperKeys,
              ),
            ),
          ].sort(),
          sections: {
            evidence: outlook.evidence.length,
            inferences: outlook.inferences.length,
            contrasts: outlook.contrasts?.length ?? 0,
            directions: outlook.emergingDirections?.length ?? 0,
            academic: outlook.academicOpportunities.length,
            industry: outlook.industryOpportunities.length,
          },
          storedForReuse: true,
          ...run.details(),
        },
      };
    } catch (error) {
      const failure = PublicationError.from(error);
      return {
        ...report,
        executed: true,
        result: {
          outcome: failure.kind,
          retryable: failure.retryable,
          error: failure.message.slice(0, 500),
          ...run.details(),
        },
      };
    }
  }

  /** The claimed run's preparation, with the shared failure handling (fencing, back-off). */
  private async runClaimed(
    run: PublicationRunModel,
    claimToken: string,
    profile: ReaderProfileModel,
    issueDate: string,
  ): Promise<PrepareResult> {
    const { publication } = this.config;
    const userId = profile.reader.userId;
    const lease = new RunLease(run.id, claimToken, publication.leaseSeconds, this.runs);
    try {
      const issue = await this.execute(run, lease, profile, issueDate);
      return { outcome: 'READY', issue, run: await lease.complete(issue.id) };
    } catch (error) {
      if (error instanceof ClaimLostError) {
        // A newer worker owns this reader/day now: leave its state alone.
        this.logger.warn(`Issue ${userId}/${issueDate}: ${error.message}`);
        const issue = await this.issues.findByUserDate(userId, issueDate);
        const current = await this.runs.findById(run.id);
        if (issue?.status === IssueStatus.READY) return { outcome: 'READY', issue, run: current };
        return {
          outcome: 'IN_PROGRESS',
          issue: null,
          run: current,
          reason: 'Taken over by another worker',
        };
      }
      const failure = PublicationError.from(error);
      const backoffMs = publication.retryBackoffMinutes * 60_000 * 2 ** (run.attemptCount - 1);
      this.logger.warn(
        `Issue ${userId}/${issueDate} failed at ${run.stage} (attempt ${run.attemptCount}): ${failure.kind}: ${failure.message}`,
      );
      let failed: PublicationRunModel | null;
      try {
        failed = await lease.fail({
          kind: failure.kind,
          message: failure.message,
          retryable: failure.retryable,
          nextAttemptAt: failure.retryable ? new Date(Date.now() + backoffMs) : null,
        });
      } catch (failError) {
        if (!(failError instanceof ClaimLostError)) throw failError;
        failed = await this.runs.findById(run.id);
      }
      return {
        outcome: 'FAILED',
        issue: null,
        run: failed,
        reason: `${failure.kind}: ${failure.message}`,
      };
    } finally {
      lease.stop();
    }
  }

  /** Visible lateness for the scheduler: the issue was not READY at the delivery deadline. */
  recordLate(userId: string, issueDate: string, at: Date): Promise<void> {
    return this.runs.markLate(userId, issueDate, at);
  }

  findRun(userId: string, issueDate: string): Promise<PublicationRunModel | null> {
    return this.runs.findByUserDate(userId, issueDate);
  }

  private async execute(
    initial: PublicationRunModel,
    lease: RunLease,
    profile: ReaderProfileModel,
    issueDate: string,
  ): Promise<IssueModel> {
    let run = initial;
    const checkpoint: PublicationCheckpoint = { ...run.checkpoint };
    const topicKeys = profile.topics.map((t) => t.topicKey);
    const language = profile.reader.language;

    if (!checkpoint.selection) {
      // Research may run for minutes; the background heartbeat keeps the run lease alive.
      await lease.assertHeld();
      if (checkpoint.researchTopicKeys?.join(',') !== topicKeys.join(',')) {
        checkpoint.researchTopicKeys = topicKeys;
        run = await lease.checkpoint(PublicationStage.SELECTING, checkpoint);
      }
      await this.refreshResearch(topicKeys, issueDate, lease);
      // The editorial coverage window (research the edition covers), not the cadence.
      const { publication } = this.config;
      const candidates = await this.researchQuery.listAnalyzedPapers({
        topicKeys,
        publishedFrom: shiftDate(issueDate, -publication.editionCoverageDays),
        publishedUntil: issueDate,
      });
      const plan = this.editorial.plan(profile, candidates, {
        maxArticles: publication.maxArticlesPerIssue,
        fullPageMax: publication.fullPageMax,
        minRelevance: publication.minRelevance,
        minScore: publication.minEditorialScore,
        issueDate,
        coverageDays: publication.editionCoverageDays,
        excludedPaperIds: await this.issues.listUsedPaperIds(profile.reader.userId, issueDate),
        excludedTitles: await this.issues.listUsedPaperTitles(profile.reader.userId, issueDate),
      });
      if (plan.selection.length === 0) {
        throw new PublicationError(
          'NO_ELIGIBLE_RESEARCH',
          plan.considered === 0
            ? "No new analyzed research is available for the reader's topics"
            : `None of ${plan.considered} new candidate(s) passed the editorial floor (relevance >= ${publication.minRelevance}, score >= ${publication.minEditorialScore}); the edition is not filled with weak papers`,
          true,
        );
      }
      const byId = new Map(candidates.map((c) => [c.analysisId, c]));
      const selection = await this.fitBudget(plan.selection, byId, language, leadLevelOf(profile));
      // A fresh selection gets a fresh evidence plan and no omissions from an earlier attempt.
      delete checkpoint.evidence;
      delete checkpoint.omitted;
      const fullPages = selection.filter((s) => formatOf(s) === 'FULL_PAGE').length;
      this.logger.log(
        `Edition ${profile.reader.userId}/${issueDate}: ${selection.length} article(s) (${fullPages} full page) from ${plan.considered} candidate(s); ${plan.belowFloor} below the floor; ${plan.selection.length - selection.length} dropped for budget`,
      );
      checkpoint.selection = selection;
      run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
    }

    // Articles omitted earlier in this run (persistently invalid) stay out; the rest of the
    // edition, its Ufuk Raporu and its layout are built from what remains.
    checkpoint.omitted ??= [];
    const omitted = new Set(checkpoint.omitted.map((o) => o.analysisId));
    let selection: SelectedArticle[] = checkpoint.selection.filter(
      (item) => !omitted.has(item.analysisId),
    );
    const views = await this.loadViews(selection, topicKeys);

    // Articles this run already finished are reused as checkpointed, even across a prompt
    // upgrade (they passed the checks of their version; the issue is not frozen yet).
    checkpoint.variantIds ??= {};
    const finished = await this.writer.findFinished(checkpoint.variantIds, selection, language);

    // An article whose bounded retries were already used up (an earlier attempt) is omitted before
    // anything else: no evidence is planned for it and no new writing attempt is started.
    for (const item of selection) {
      if (finished.has(item.analysisId)) continue;
      const pack = checkpoint.evidence?.[item.analysisId]?.pack ?? null;
      const view = views.get(item.analysisId)!;
      const omission = await this.omissionFor(item, view, language, pack, selection, omitted);
      if (!omission) continue;
      omitted.add(item.analysisId);
      checkpoint.omitted.push(omission);
      delete checkpoint.outlook;
      run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
      this.logger.warn(
        `Edition ${profile.reader.userId}/${issueDate}: article ${item.analysisId} omitted after ${omission.attempts} failed attempts (${omission.errorKind})`,
      );
    }
    selection = selection.filter((item) => !omitted.has(item.analysisId));

    // Adaptive evidence, decided per selection and checkpointed: a resumed run writes with exactly
    // the same passages. Only articles still to be written are considered; the plan is refreshed
    // only for an article whose writing has since failed a grounding check.
    const pending = selection.filter((item) => !finished.has(item.analysisId));
    if (
      this.evidence.isEnabled() &&
      (!checkpoint.evidence ||
        (await this.groundingFailedSincePlan(pending, checkpoint.evidence, views, language)))
    ) {
      checkpoint.evidence = await this.attachEvidence(
        selection,
        pending,
        views,
        language,
        profile,
        lease,
        checkpoint,
      );
      run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
    }

    // Cached variants return immediately (no LLM call); only missing ones are written.
    const articles: ComposedArticle[] = [];
    for (const item of selection) {
      const view = views.get(item.analysisId)!;
      await lease.assertHeld(); // never pay for a run another worker owns
      const evidence = checkpoint.evidence?.[item.analysisId]?.pack ?? null;
      let variant;
      try {
        variant =
          finished.get(item.analysisId) ??
          (await this.writer.getOrWrite(view, language, item.knowledgeLevel, formatOf(item), {
            evidence,
          }));
      } catch (error) {
        if (error instanceof ClaimLostError) throw error;
        const omission = await this.omissionFor(item, view, language, evidence, selection, omitted);
        if (!omission) throw error;
        omitted.add(item.analysisId);
        checkpoint.omitted.push(omission);
        delete checkpoint.outlook; // the report covers exactly the published articles
        run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
        this.logger.warn(
          `Edition ${profile.reader.userId}/${issueDate}: article ${item.analysisId} omitted after ${omission.attempts} rejected attempts (${omission.reason})`,
        );
        continue;
      }
      articles.push({ selection: item, view, variant });
      if (checkpoint.variantIds[item.analysisId] !== variant.id) {
        checkpoint.variantIds[item.analysisId] = variant.id;
        run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
      }
    }

    // After an omission the next full page leads the edition (layout recomputed, nothing rewritten).
    if (articles.length > 0 && articles[0].selection.role !== 'COVER') {
      articles[0] = { ...articles[0], selection: { ...articles[0].selection, role: 'COVER' } };
    }

    // A report checkpointed by an older prompt version (run interrupted across an upgrade) is not
    // reused; the current version is fetched from cache or written.
    if (checkpoint.outlook?.promptVersion !== OUTLOOK_PROMPT_VERSION) {
      run = await lease.checkpoint(PublicationStage.OUTLOOK, checkpoint);
      checkpoint.outlook = await this.outlook.getOrCreate(
        articles.map((a, index) => ({ paperKey: `P${index + 1}`, view: a.view })),
        language,
        leadLevelOf(profile),
      );
    }
    run = await lease.checkpoint(PublicationStage.RENDERING, checkpoint);

    const content = this.issues.buildContent({
      issueDate,
      issueNumber: await this.issues.nextIssueNumber(profile.reader.userId),
      language,
      articles,
      outlook: checkpoint.outlook,
      generatedAt: new Date(),
      coverageDays: this.config.publication.editionCoverageDays,
    });
    return this.issues.publish({
      userId: profile.reader.userId,
      issueDate,
      timezone: profile.reader.timezone,
      content,
    });
  }

  /**
   * Shared research is refreshed once per topic/day; failures there do not block existing
   * analyses. When another reader's preparation is running the same topic's research right now
   * (likely with concurrent preparation), wait for it (bounded) instead of selecting from an
   * incomplete set; an abandoned run is taken over by a later call once its lease expires.
   */
  private async refreshResearch(
    topicKeys: string[],
    issueDate: string,
    lease: RunLease,
  ): Promise<void> {
    const deadline = Date.now() + RESEARCH_WAIT_MS;
    let pending = topicKeys;
    try {
      for (;;) {
        const runs = await this.research.ensureDailyResearch({
          topicKeys: pending,
          runDate: issueDate,
          trigger: 'PUBLICATION',
        });
        pending = runs.filter((r) => r.status === ResearchRunStatus.RUNNING).map((r) => r.topicKey);
        if (pending.length === 0) return;
        if (Date.now() >= deadline) {
          this.logger.warn(`Research still running for ${pending.join(', ')}; using what exists`);
          return;
        }
        await lease.assertHeld();
        await new Promise((resolve) => setTimeout(resolve, RESEARCH_POLL_MS));
      }
    } catch (error) {
      if (error instanceof ClaimLostError) throw error;
      this.logger.warn(
        `Research refresh failed, using existing analyses: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Keeps the edition within today's remaining LLM budget: the worst-case reservations of every
   * article still to be written plus the Ufuk Raporu must fit, otherwise the lowest-ranked
   * article is dropped (half pages first, the lead story last). Cached articles cost nothing. An
   * edition that cannot afford even its lead story fails retryably, before any Claude request.
   */
  private async fitBudget(
    selection: SelectedArticle[],
    views: Map<string, ResearchPaperView>,
    language: string,
    level: KnowledgeLevel,
  ): Promise<SelectedArticle[]> {
    const { remainingUsd } = await this.llm.budgetStatus();
    let picked = [...selection];
    let needed = 0;
    while (picked.length > 0) {
      needed = await this.neededUsd(picked, picked, views, language, level);
      if (needed <= remainingUsd) return picked;
      picked = picked.slice(0, -1);
    }
    throw new PublicationError(
      'BUDGET_EXCEEDED',
      `Daily LLM budget leaves ${remainingUsd.toFixed(4)} USD; even the lead story needs up to ${needed.toFixed(4)} USD`,
      true,
    );
  }

  /**
   * Whether a failed article may be left out of the edition: only when its own bounded retries
   * are used up on article-local failures (ARTICLE_LOCAL_FAILURES: validation, truncation, invalid
   * output, refusal; infrastructure errors, budget and leases never qualify), and only when the
   * rest still makes an edition under the existing editorial rules: at least one article left,
   * led by a FULL_PAGE article.
   */
  private async omissionFor(
    item: SelectedArticle,
    view: ResearchPaperView,
    language: string,
    evidence: EvidencePack | null,
    selection: SelectedArticle[],
    omitted: Set<string>,
  ): Promise<OmittedArticle | null> {
    const exhausted = await this.writer.exhaustedArticleFailure(
      view,
      language,
      item.knowledgeLevel,
      formatOf(item),
      evidence,
    );
    if (!exhausted) return null;
    const remaining = selection.filter((s) => s !== item && !omitted.has(s.analysisId));
    if (remaining.length === 0 || formatOf(remaining[0]) !== 'FULL_PAGE') return null;
    return {
      analysisId: item.analysisId,
      paperId: item.paperId,
      role: item.role,
      format: formatOf(item),
      attempts: exhausted.attemptCount,
      errorKind: exhausted.errorKind ?? 'VALIDATION_FAILED',
      reason: (exhausted.errorMessage ?? '').slice(0, 500),
      at: new Date().toISOString(),
    };
  }

  /** An article without passages whose writing failed a grounding check after the plan. */
  private async groundingFailedSincePlan(
    pending: SelectedArticle[],
    plan: Record<string, EvidenceDecision>,
    views: Map<string, ResearchPaperView>,
    language: string,
  ): Promise<boolean> {
    for (const item of pending) {
      const decision = plan[item.analysisId];
      // Already tried for this edition, or already planned with the failure: nothing new to do.
      if (
        decision?.status === 'ATTACHED' ||
        decision?.attempted ||
        decision?.gaps.includes('GROUNDING_FAILURE')
      ) {
        continue;
      }
      const view = views.get(item.analysisId)!;
      const issues = await this.writer.priorIssues(view, language, item.knowledgeLevel);
      if (evidenceGaps(view, issues).includes('GROUNDING_FAILURE')) return true;
    }
    return false;
  }

  /** Worst-case cost of writing `toWrite` (uncached only) plus the edition's Ufuk Raporu. */
  private async neededUsd(
    edition: SelectedArticle[],
    toWrite: SelectedArticle[],
    views: Map<string, ResearchPaperView>,
    language: string,
    level: KnowledgeLevel,
    evidence: Record<string, EvidenceDecision> = {},
  ): Promise<number> {
    let needed = 0;
    for (const item of toWrite) {
      const view = views.get(item.analysisId)!;
      const format = formatOf(item);
      // An article that will be written with passages costs (and reserves) its passages too.
      const pack = evidence[item.analysisId]?.pack ?? null;
      if (!(await this.writer.isCached(view, language, item.knowledgeLevel, format, pack))) {
        needed += this.writer.worstCaseCostUsd(view, item.knowledgeLevel, format, pack);
      }
    }
    return (
      needed +
      (await this.outlook.plannedCostUsd(
        edition.map((item, index) => ({
          paperKey: `P${index + 1}`,
          view: views.get(item.analysisId)!,
        })),
        language,
        level,
      ))
    );
  }

  /**
   * Deterministic evidence gaps -> at most `maxPapersPerEdition` papers get selected full-text
   * passages, within the per-article and per-edition token limits and only while the daily
   * budget can reserve the extra input on top of everything this edition still has to write.
   * Retrieval never calls Claude and never fails the run: any problem leaves the article on its
   * abstract.
   */
  private async attachEvidence(
    edition: SelectedArticle[],
    allPending: SelectedArticle[],
    views: Map<string, ResearchPaperView>,
    language: string,
    profile: ReaderProfileModel,
    lease: RunLease,
    checkpoint: PublicationCheckpoint,
  ): Promise<Record<string, EvidenceDecision>> {
    const limits = this.config.evidence;
    const previous = checkpoint.evidence ?? {};
    // Earlier retrieval attempts of this edition (attached or failed) stay exactly as
    // checkpointed, are never repeated and count against the limits.
    const tried = (d: EvidenceDecision) => d.status === 'ATTACHED' || d.attempted === true;
    const kept = Object.entries(previous).filter(([, d]) => tried(d));
    const pending = allPending.filter(
      (item) => !previous[item.analysisId] || !tried(previous[item.analysisId]),
    );
    const issues = new Map(
      await Promise.all(
        pending.map(
          async (item) =>
            [
              item.analysisId,
              await this.writer.priorIssues(
                views.get(item.analysisId)!,
                language,
                item.knowledgeLevel,
              ),
            ] as const,
        ),
      ),
    );
    const decisions: Record<string, EvidenceDecision> = Object.fromEntries(kept);
    for (const item of pending) {
      const gaps = evidenceGaps(views.get(item.analysisId)!, issues.get(item.analysisId) ?? []);
      decisions[item.analysisId] = {
        status: 'NONE',
        gaps,
        reason:
          gaps.length === 0 ? 'Abstract evidence sufficient' : 'Not prioritised for full text',
      };
    }
    const candidates = planEvidence(pending, views, issues, limits.maxTokensPerArticle);
    if (candidates.length === 0) {
      this.logger.log(`Evidence ${profile.reader.userId}: ${describeEvidence(decisions)}`);
      return decisions;
    }

    // Slack against everything this edition still has to pay for: every unwritten article (with
    // passages already attached), and the Ufuk Raporu over the WHOLE edition.
    const { remainingUsd } = await this.llm.budgetStatus();
    let slack =
      remainingUsd -
      (await this.neededUsd(edition, allPending, views, language, leadLevelOf(profile), decisions));
    let papers = kept.length;
    let tokens = kept.reduce((sum, [, d]) => sum + (d.pack?.tokens ?? 0), 0);
    for (const candidate of candidates) {
      const { item } = candidate;
      const decision = decisions[item.analysisId];
      const room = Math.min(candidate.request.maxTokens, limits.maxTokensPerEdition - tokens);
      if (papers >= limits.maxPapersPerEdition) {
        decision.reason = `Edition limit of ${limits.maxPapersPerEdition} retrieved paper(s) reached`;
        continue;
      }
      if (room < MIN_EVIDENCE_TOKENS) {
        decision.reason = `Edition evidence budget of ${limits.maxTokensPerEdition} tokens used`;
        continue;
      }
      const view = views.get(item.analysisId)!;
      await lease.assertHeld();
      // Counted before the attempt and checkpointed after it: failures and retries of the run
      // can never exceed the edition's retrieval limit.
      papers++;
      decision.attempted = true;
      let result;
      try {
        result = await this.evidence.getEvidence(view, { ...candidate.request, maxTokens: room });
      } catch (error) {
        if (error instanceof ClaimLostError) throw error;
        result = { status: 'FAILED' as const, reason: (error as Error).message };
      }
      if (result.status !== 'ATTACHED') {
        decision.reason = `${result.status}: ${result.reason}`.slice(0, 300);
        await this.persistEvidence(lease, checkpoint, decisions);
        continue;
      }
      const format = formatOf(item);
      const extraUsd =
        this.writer.worstCaseCostUsd(view, item.knowledgeLevel, format, result.pack) -
        this.writer.worstCaseCostUsd(view, item.knowledgeLevel, format);
      if (extraUsd > slack) {
        decision.reason = `Daily budget leaves ${Math.max(0, slack).toFixed(4)} USD; the excerpts need up to ${extraUsd.toFixed(4)} USD more`;
        await this.persistEvidence(lease, checkpoint, decisions);
        continue;
      }
      slack -= extraUsd;
      tokens += result.pack.tokens;
      decisions[item.analysisId] = {
        status: 'ATTACHED',
        gaps: candidate.gaps,
        attempted: true,
        pack: result.pack,
      };
      await this.persistEvidence(lease, checkpoint, decisions);
    }
    this.logger.log(`Evidence ${profile.reader.userId}: ${describeEvidence(decisions)}`);
    return decisions;
  }

  private async persistEvidence(
    lease: RunLease,
    checkpoint: PublicationCheckpoint,
    decisions: Record<string, EvidenceDecision>,
  ): Promise<void> {
    checkpoint.evidence = { ...decisions };
    await lease.checkpoint(PublicationStage.WRITING, checkpoint);
  }

  private async loadViews(
    selection: SelectedArticle[],
    topicKeys: string[],
  ): Promise<Map<string, ResearchPaperView>> {
    const views = await this.researchQuery.getByAnalysisIds(
      selection.map((s) => s.analysisId),
      topicKeys,
    );
    const byId = new Map(views.map((v) => [v.analysisId, v]));
    const missing = selection.filter((s) => !byId.has(s.analysisId));
    if (missing.length > 0) {
      throw new PublicationError(
        'RESEARCH_MISSING',
        `Selected analyses are no longer available: ${missing.map((m) => m.analysisId).join(', ')}`,
        false,
      );
    }
    return byId;
  }
}

/**
 * The edition's evidence outcome, with attempts, attachments and failures kept apart:
 * "3 retrieval attempt(s): 1 attached (~1,204 tokens), 1 failed or unavailable, 1 not attached
 * for budget; 2 without a gap".
 */
export function describeEvidence(decisions: Record<string, EvidenceDecision>): string {
  const all = Object.values(decisions);
  const attempted = all.filter((d) => d.attempted || d.status === 'ATTACHED');
  const attached = attempted.filter((d) => d.status === 'ATTACHED');
  const budget = attempted.filter(
    (d) => d.status !== 'ATTACHED' && d.reason?.startsWith('Daily budget'),
  );
  const failed = attempted.length - attached.length - budget.length;
  const tokens = attached.reduce((sum, d) => sum + (d.pack?.tokens ?? 0), 0);
  const notTried = all.filter((d) => !d.attempted && d.status !== 'ATTACHED');
  const noGap = notTried.filter((d) => d.gaps.length === 0).length;
  return (
    `${attempted.length} retrieval attempt(s): ${attached.length} attached (~${tokens} tokens), ` +
    `${failed} failed or unavailable, ${budget.length} not attached for budget; ` +
    `${noGap} without a gap, ${notTried.length - noGap} with a gap not tried (priority or limits)`
  );
}

/** The Ufuk Raporu is narrated for the reader's highest-priority topic level. */
function leadLevelOf(profile: ReaderProfileModel): KnowledgeLevel {
  return [...profile.topics].sort((a, b) => rank(b.priority) - rank(a.priority))[0].knowledgeLevel;
}

/**
 * The worker's hold on one publication run: every state change presents the claim's fencing token,
 * and a background heartbeat renews the lease during long steps (research refresh, Claude calls).
 */
class RunLease {
  private readonly heartbeat: LeaseHeartbeat;

  constructor(
    private readonly runId: string,
    private readonly token: string,
    private readonly leaseSeconds: number,
    private readonly runs: PublicationRunRepositoryService,
  ) {
    this.heartbeat = new LeaseHeartbeat(
      `Publication run ${runId}`,
      () => runs.renew(runId, token, leaseSeconds),
      Math.max(1_000, (leaseSeconds * 1000) / 3),
    );
  }

  assertHeld(): Promise<void> {
    return this.heartbeat.assertHeld();
  }

  checkpoint(stage: PublicationStage, checkpoint: PublicationCheckpoint) {
    return this.runs.checkpoint(this.runId, this.token, stage, checkpoint, this.leaseSeconds);
  }

  async complete(issueId: string): Promise<PublicationRunModel> {
    this.heartbeat.stop();
    return this.runs.complete(this.runId, this.token, issueId);
  }

  async fail(error: Parameters<PublicationRunRepositoryService['fail']>[2]) {
    this.heartbeat.stop();
    return this.runs.fail(this.runId, this.token, error);
  }

  stop(): void {
    this.heartbeat.stop();
  }
}

function rank(priority: TopicPriority): number {
  return priority === TopicPriority.HIGH ? 3 : priority === TopicPriority.MEDIUM ? 2 : 1;
}

/** The planned Ufuk Raporu action as operator commands report it. */
function planSummary(plan: OutlookPlan) {
  return {
    plannedAction: plan.action,
    plannedReason: plan.reason,
    callsIfExecuted: plan.calls,
    plannedWorstCaseUsd: plan.worstCaseUsd,
    inputBytes: plan.inputBytes,
  };
}

/** A draft for `outlook:drafts`: metadata, usage and bounded diagnostics, never the full text. */
function draftView(d: OutlookDraftRecord) {
  const diagnostics = (d.diagnostics ?? null) as Record<string, unknown> | null;
  const patch = d.patch as { edits?: { path?: unknown }[] } | null;
  return {
    revision: d.revision,
    parentRevision: d.parentRevision,
    kind: d.kind,
    attempt: d.attempt,
    status: d.status,
    contract: {
      promptVersion: d.promptVersion,
      schemaVersion: d.schemaVersion,
      validationVersion: d.validationVersion,
    },
    validatorRevision: d.validatorRevision,
    responseBytes: d.responseBytes,
    responseStored: d.response !== null && d.response !== undefined,
    usage: d.usage,
    patchedPaths: Array.isArray(patch?.edits)
      ? patch.edits.map((e) => (typeof e?.path === 'string' ? e.path : null))
      : [],
    diagnostics,
    createdAt: d.createdAt.toISOString(),
    validatedAt: d.validatedAt?.toISOString() ?? null,
  };
}
