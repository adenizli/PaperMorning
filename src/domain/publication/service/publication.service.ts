import { Injectable, Logger } from '@nestjs/common';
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
import { ResearchQueryService, ResearchRunStatus, ResearchService } from '../../research';
import type { ResearchPaperView } from '../../research';
import { shiftDate } from '../../../common/time/calendar-date';
import { IssueModel, IssueStatus } from '../model/issue.model';
import {
  PublicationCheckpoint,
  PublicationRunModel,
  PublicationStage,
  SelectedArticle,
  formatOf,
} from '../model/publication-run.model';
import { PublicationRunRepositoryService } from '../repository/publication-run-repository.service';
import { ArticleWritingService } from './article-writing.service';
import { EditorialService } from './editorial.service';
import { ComposedArticle, IssueService } from './issue.service';
import { OUTLOOK_PROMPT_VERSION, OutlookService } from './outlook.service';
import { PublicationError } from './publication-error';

/** Bounded wait for another worker's in-flight research run of the same topic/day. */
const RESEARCH_WAIT_MS = 20 * 60_000;
const RESEARCH_POLL_MS = 2_000;

export type PrepareOutcome = 'READY' | 'IN_PROGRESS' | 'FAILED' | 'SKIPPED';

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
  ) {}

  async prepareIssue(userId: string, issueDate: string): Promise<PrepareResult> {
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

    const { publication } = this.config;
    const claim = await this.runs.claim(
      userId,
      issueDate,
      publication.leaseSeconds,
      publication.maxPreparationAttempts,
    );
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

    const run = claim.run;
    const lease = new RunLease(run.id, claim.claimToken, publication.leaseSeconds, this.runs);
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
      const fullPages = selection.filter((s) => formatOf(s) === 'FULL_PAGE').length;
      this.logger.log(
        `Edition ${profile.reader.userId}/${issueDate}: ${selection.length} article(s) (${fullPages} full page) from ${plan.considered} candidate(s); ${plan.belowFloor} below the floor; ${plan.selection.length - selection.length} dropped for budget`,
      );
      checkpoint.selection = selection;
      run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
    }

    const selection: SelectedArticle[] = checkpoint.selection;
    const views = await this.loadViews(selection, topicKeys);

    // Cached variants return immediately (no LLM call); only missing ones are written.
    checkpoint.variantIds ??= {};
    const articles: ComposedArticle[] = [];
    for (const item of selection) {
      const view = views.get(item.analysisId)!;
      await lease.assertHeld(); // never pay for a run another worker owns
      const variant = await this.writer.getOrWrite(
        view,
        language,
        item.knowledgeLevel,
        formatOf(item),
      );
      articles.push({ selection: item, view, variant });
      if (checkpoint.variantIds[item.analysisId] !== variant.id) {
        checkpoint.variantIds[item.analysisId] = variant.id;
        run = await lease.checkpoint(PublicationStage.WRITING, checkpoint);
      }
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
      needed = 0;
      for (const item of picked) {
        const view = views.get(item.analysisId)!;
        const format = formatOf(item);
        if (!(await this.writer.isCached(view, language, item.knowledgeLevel, format))) {
          needed += this.writer.worstCaseCostUsd(view, item.knowledgeLevel, format);
        }
      }
      needed += await this.outlook.plannedCostUsd(
        picked.map((item, index) => ({
          paperKey: `P${index + 1}`,
          view: views.get(item.analysisId)!,
        })),
        language,
        level,
      );
      if (needed <= remainingUsd) return picked;
      picked = picked.slice(0, -1);
    }
    throw new PublicationError(
      'BUDGET_EXCEEDED',
      `Daily LLM budget leaves ${remainingUsd.toFixed(4)} USD; even the lead story needs up to ${needed.toFixed(4)} USD`,
      true,
    );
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
