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
import {
  PaperEvidenceService,
  ResearchQueryService,
  ResearchRunStatus,
  ResearchService,
} from '../../research';
import type { EvidencePack, ResearchPaperView } from '../../research';
import { shiftDate } from '../../../common/time/calendar-date';
import { IssueModel, IssueStatus } from '../model/issue.model';
import {
  EvidenceDecision,
  OmittedArticle,
  PublicationCheckpoint,
  PublicationRunModel,
  PublicationStage,
  SelectedArticle,
  formatOf,
} from '../model/publication-run.model';
import { PublicationRunRepositoryService } from '../repository/publication-run-repository.service';
import { ARTICLE_PROMPT_VERSION, ArticleWritingService } from './article-writing.service';
import { EditorialService } from './editorial.service';
import { evidenceGaps, planEvidence } from './evidence-planner';
import { ComposedArticle, IssueService } from './issue.service';
import { OUTLOOK_PROMPT_VERSION, OutlookService } from './outlook.service';
import { PublicationError } from './publication-error';

/** Below this, a slice of the edition's evidence budget is not worth a passage. */
const MIN_EVIDENCE_TOKENS = 200;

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

    const { publication } = this.config;
    const claim = await this.runs.claim(
      userId,
      issueDate,
      publication.leaseSeconds,
      publication.maxPreparationAttempts,
      ARTICLE_PROMPT_VERSION,
      options.force === true,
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
    const selection: SelectedArticle[] = checkpoint.selection.filter(
      (item) => !omitted.has(item.analysisId),
    );
    const views = await this.loadViews(selection, topicKeys);

    // Articles this run already finished are reused as checkpointed, even across a prompt
    // upgrade (they passed the checks of their version; the issue is not frozen yet).
    checkpoint.variantIds ??= {};
    const finished = await this.writer.findFinished(checkpoint.variantIds, selection, language);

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
   * are used up on validation failures (a persistently invalid article; infrastructure errors,
   * budget and leases never qualify), and only when the rest still makes an edition under the
   * existing editorial rules: at least one article left, led by a FULL_PAGE article.
   */
  private async omissionFor(
    item: SelectedArticle,
    view: ResearchPaperView,
    language: string,
    evidence: EvidencePack | null,
    selection: SelectedArticle[],
    omitted: Set<string>,
  ): Promise<OmittedArticle | null> {
    const exhausted = await this.writer.exhaustedValidationFailure(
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
