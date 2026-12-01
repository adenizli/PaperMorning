import 'reflect-metadata';
import { ConsoleLogger, INestApplicationContext, LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { config as loadDotenv } from 'dotenv';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { isAbsolute, join, relative, resolve } from 'path';
import { AppModule } from '../app.module';
import { SUPPORTED_TOPIC_KEYS } from '../common/topic/topic-catalog';
import { sha256Hex } from '../common/text/fingerprint';
import { AppConfig, loadAppConfig } from '../config/app.config';
import { DailyPublicationScheduler } from '../core/scheduler/daily-publication.scheduler';
import { AccountService } from '../domain/account/service/account.service';
import type { IssueContentModel } from '../domain/publication/model/issue-content.model';
import { DeliveryService } from '../domain/publication/service/delivery.service';
import { OperationsService } from '../domain/publication/service/operations.service';
import { IssueService } from '../domain/publication/service/issue.service';
import { describePublicationStatus } from '../domain/publication/service/publication-status';
import { PublicationService } from '../domain/publication/service/publication.service';
import { PaperEvidenceService, ResearchQueryService, ResearchRunStatus } from '../domain/research';
import { KnowledgeLevel } from '../domain/account';
import {
  ARTICLE_PROMPT_VERSION,
  ARTICLE_WRITER_VERSION,
  ArticleWritingService,
  checkArticleText,
} from '../domain/publication/service/article-writing.service';
import { evidenceGaps, evidenceRequestFor } from '../domain/publication/service/evidence-planner';
import { ResearchService } from '../domain/research/service/research.service';
import { LlmService, startOfUtcDay } from '../service/llm/llm.service';
import { ISSUE_TEMPLATE_VERSION } from '../service/pdf/issue-html.template';
import { MailService } from '../service/mail/mail.service';
import { describeSandbox } from '../service/pdf/pdf.service';
import { CliResult, envelope, EXIT, exitCodeFor, UsageError } from './cli-outcome';
import { isSingleAddress, MAIL_TEST_ATTACHMENT, mailTestMessage } from './mail-test';
import { runEvidenceSmoke } from './evidence-smoke';
import { runPdfSmoke } from './pdf-smoke';

/**
 * Operator-only command line. Runs inside the server's own environment with the same
 * configuration; there is deliberately no unauthenticated HTTP endpoint for expensive work.
 * Prints exactly one JSON document on stdout (logs go to stderr); exit codes: see cli-outcome.ts.
 *
 *   research:run --topics robotics,quantum-physics [--date 2026-11-24] [--days 7] [--cap 3]
 *   llm:usage [--date 2026-11-24]
 *   publication:prepare --user <username|email> --date 2026-11-24 [--force]  (--force: skip retry back-off only)
 *   publication:status --user <username|email> --date 2026-11-24          (read-only)
 *   article:trial --user <u> --date <d> (--analysis <id> | --match <title>) [--execute]
 *                       (one article, exact production inputs; dry run unless --execute)
 *   publication:recover --user <u> --date <d> [--execute [--reason "<text>"]]
 *                       (exhausted edition: dry run by default; --execute = one audited recovery)
 *   publication:resume-outlook --user <u> --date <d> [--execute [--reason "<text>"]]
 *                       (OUTLOOK blocked by the obsolete-schema grammar rejection; dry run by default)
 *   publication:resume-render --user <u> --date <d> [--execute --reason "<text>"]
 *                       (FROZEN issue whose PDF failed: preflight dry run; render-only, no model call)
 *   outlook:trial --user <u> --date <d> [--execute]   (one Ufuk Raporu attempt: generation + at most one
 *                       targeted repair, or a repair of the stored draft; result reused by prepare)
 *   outlook:drafts --user <u> --date <d>              (read-only: generation, drafts, diagnostics, plan)
 *   outlook:repair --user <u> --date <d> [--execute]  (stored draft only: revalidate (no call) or one
 *                       targeted repair; never a new generation; dry run by default)
 *   issue:preview (--issue <id> | --user <u> --date <d>) [--out <file.pdf>|-] (read-only, no Claude)
 *   delivery:send --user <username|email> --date 2026-11-24      (real send; opt-in + READY required)
 *   delivery:resolve --delivery <id> --as SENT|RETRY             (operator decision for UNKNOWN)
 *   scheduler:plan [--at 2026-11-24T05:00:00Z]                    (dry run: never prepares or sends)
 *   scheduler:tick [--at <ISO instant>] [--send]                  (real preparation; emails only with --send)
 *   system:check                                                  (read-only effective configuration)
 *   ops:status [--user <u>] [--at <ISO instant>] [--limit 10]     (read-only operator overview)
 *   mail:verify                                                   (SMTP connect + TLS + AUTH; sends nothing)
 *   mail:test --to <address>                                      (one synthetic test email; no DB writes)
 *   pdf:smoke [--snapshot <issue.json>] [--out <file.pdf>|-]      (no database: real Chromium render)
 *   evidence:smoke                                                (no database, no network: PDF parse + selection)
 *   evidence:inspect --analysis <id> [--level BEGINNER] [--fetch] (gaps, cache; --fetch downloads, no Claude)
 *   article:check --analysis <id> --text "<sentence>"             (read-only: deterministic checks, no Claude)
 */
type Args = Record<string, string | undefined>;
type Command = (app: INestApplicationContext, args: Args) => Promise<CliResult>;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * The CLI process never runs the cron ticks (it forces SCHEDULER_ENABLED=false for itself), so
 * the server's setting is captured before that override and reported as `enabledInServer`.
 */
let serverSchedulerEnabled: boolean | null = null;
const schedulerEnabledInServer = (config: AppConfig) =>
  serverSchedulerEnabled ?? config.scheduler.enabled;

export const cliCommands: Record<string, Command> = {
  'research:run': async (app, args) => {
    const topicKeys = (args.topics ?? '').split(',').filter(Boolean);
    if (topicKeys.length === 0)
      throw new UsageError(`--topics required (${SUPPORTED_TOPIC_KEYS.join(', ')})`);
    const runs = await app.get(ResearchService).ensureDailyResearch({
      topicKeys,
      runDate: args.date ?? new Date().toISOString().slice(0, 10),
      trigger: 'CLI',
      lookbackDays: args.days ? Number(args.days) : undefined,
      maxCandidatesPerTopic: args.cap ? Number(args.cap) : undefined,
    });
    const statuses = runs.map((r) => r.status);
    return {
      outcome: statuses.some((s) => s === ResearchRunStatus.FAILED)
        ? 'FAILED'
        : statuses.some((s) => s === ResearchRunStatus.RUNNING)
          ? 'IN_PROGRESS'
          : 'OK',
      runs: runs.map(({ runKey, status, stage, counts, errors }) => ({
        runKey,
        status,
        stage,
        counts,
        errors,
      })),
    };
  },
  'llm:usage': async (app, args) => {
    const from = startOfUtcDay(args.date ? new Date(`${args.date}T00:00:00Z`) : new Date());
    const to = new Date(from.getTime() + 24 * 3600 * 1000);
    return { outcome: 'OK', usage: await app.get(LlmService).summarize(from, to) };
  },
  'publication:prepare': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    // --force skips only the retry back-off (never leases, attempt limits, validation or budget).
    const { outcome, reason, issue, run } = await app
      .get(PublicationService)
      .prepareIssue(userId, date, { force: args.force === 'true' });
    const config = app.get(AppConfig);
    return {
      outcome,
      reason: reason ?? null,
      issueId: issue?.id ?? null,
      issueStatus: issue?.status ?? null,
      stage: run?.stage ?? null,
      // The edition at a glance (formats decided by the editorial selection).
      edition: issue
        ? {
            coverage: issue.content.edition?.coverage ?? null,
            articles: issue.content.articles.map((a) => ({
              key: a.key,
              paperKey: a.paperKey,
              format: a.format ?? null,
              headline: a.headline,
            })),
          }
        : null,
      forced: args.force === 'true',
      // Articles left out after their bounded retries were used up (with the reason).
      omitted: run?.checkpoint.omitted ?? [],
      // Kept for backward compatibility with earlier scripts.
      attempts: run?.attemptCount ?? null,
      retry: run
        ? {
            attempts: run.attemptCount,
            maxAttempts: config.publication.maxPreparationAttempts,
            retryable: run.retryable,
            errorKind: run.errorKind,
            nextAttemptAt: iso(run.nextAttemptAt),
          }
        : null,
    };
  },
  // Exhausted, unpublished edition: dry run by default (read-only); --execute runs the single
  // audited recovery (one more fenced attempt that omits exhausted articles).
  'publication:recover': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const service = app.get(PublicationService);
    if (args.execute !== 'true') {
      const plan = await service.planRecovery(userId, date);
      return {
        outcome: plan.recoverable ? 'OK' : 'NOT_RECOVERABLE',
        mode: 'DRY_RUN',
        databaseWrites: 0,
        llmCalls: 0,
        ...plan,
      };
    }
    const result = await service.recover(userId, date, args.reason ?? null);
    return {
      outcome: result.outcome,
      mode: 'EXECUTE',
      reason: result.reason ?? null,
      issueId: result.issue?.id ?? null,
      attempts: result.run?.attemptCount ?? null,
      omitted: result.run?.checkpoint.omitted ?? [],
      recovery: result.run?.checkpoint.recovery ?? null,
      edition: result.issue
        ? result.issue.content.articles.map((a) => ({
            key: a.key,
            paperKey: a.paperKey,
            role: a.role,
            format: a.format ?? null,
            analysisId: a.provenance.analysisId,
          }))
        : null,
      plan: result.plan,
    };
  },
  // One article of an edition with its exact production inputs: dry run by default (request
  // configuration, no call); --execute makes ONE budgeted Claude call and validates the result.
  // Never writes a variant, an issue or publication state.
  'article:trial': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    if (!args.analysis && !args.match) {
      throw new UsageError('--analysis <analysisId> or --match <title text> is required');
    }
    const report = await app
      .get(PublicationService)
      .trialArticle(
        userId,
        date,
        { analysisId: args.analysis, titleMatch: args.match },
        args.execute === 'true',
      );
    const outcome = !report.executed ? 'OK' : report.result?.outcome === 'VALID' ? 'OK' : 'FAILED';
    return { outcome, mode: report.executed ? 'EXECUTE' : 'DRY_RUN', ...report };
  },
  // Edition blocked at OUTLOOK by the provider's grammar rejection of the obsolete outlook
  // contract: dry run by default; --execute = one audited resume (articles reused, report only).
  'publication:resume-outlook': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const service = app.get(PublicationService);
    if (args.execute !== 'true') {
      const plan = await service.planOutlookResume(userId, date);
      return {
        outcome: plan.resumable ? 'OK' : 'NOT_RECOVERABLE',
        mode: 'DRY_RUN',
        databaseWrites: 0,
        llmCalls: 0,
        ...plan,
      };
    }
    const result = await service.resumeOutlook(userId, date, args.reason ?? null);
    return {
      outcome: result.outcome,
      mode: 'EXECUTE',
      reason: result.reason ?? null,
      issueId: result.issue?.id ?? null,
      attempts: result.run?.attemptCount ?? null,
      outlookResume: result.run?.checkpoint.outlookResume ?? null,
      omitted: result.run?.checkpoint.omitted ?? [],
      edition: result.issue
        ? result.issue.content.articles.map((a) => ({
            key: a.key,
            paperKey: a.paperKey,
            role: a.role,
            analysisId: a.provenance.analysisId,
          }))
        : null,
      plan: result.plan,
    };
  },
  // FROZEN issue whose PDF failed to render: dry run by default (a real preflight render, nothing
  // stored, no model call); --execute --reason "<text>" = one audited render-only recovery.
  'publication:resume-render': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const service = app.get(PublicationService);
    if (args.execute !== 'true') {
      const plan = await service.planRenderResume(userId, date);
      return {
        outcome: plan.alreadyReady ? 'READY' : plan.recoverable ? 'OK' : 'NOT_RECOVERABLE',
        mode: 'DRY_RUN',
        databaseWrites: 0,
        ...plan,
      };
    }
    const reason = args.reason?.trim();
    if (!reason || reason === 'true') {
      throw new UsageError('--execute requires --reason "<why this render recovery is run>"');
    }
    const result = await service.resumeRender(userId, date, reason);
    return {
      outcome: result.outcome,
      mode: 'EXECUTE',
      reason: result.reason ?? null,
      issueId: result.issue?.id ?? null,
      issueStatus: result.issue?.status ?? null,
      contentHash: result.issue?.contentHash ?? null,
      pdfSha256: result.issue?.pdfSha256 ?? null,
      attempts: result.run?.attemptCount ?? null,
      renderRecoveries: result.run?.checkpoint.renderRecoveries ?? [],
      articleCalls: 0,
      outlookCalls: 0,
      llmCalls: 0,
      plan: result.plan,
    };
  },
  // Ufuk Raporu for an edition's written articles: dry run by default; --execute = ONE attempt
  // through the normal outlook path (a generation and at most one targeted repair, or a repair of
  // the stored draft; a valid report is cached and reused by preparation).
  'outlook:trial': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const report = await app
      .get(PublicationService)
      .trialOutlook(userId, date, args.execute === 'true');
    const outcome = !report.executed ? 'OK' : report.result?.outcome === 'VALID' ? 'OK' : 'FAILED';
    return { outcome, mode: report.executed ? 'EXECUTE' : 'DRY_RUN', ...report };
  },
  'outlook:drafts': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const view = await app.get(PublicationService).inspectOutlookDrafts(userId, date);
    return { outcome: 'OK', ...view };
  },
  'outlook:repair': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const report = await app
      .get(PublicationService)
      .repairOutlook(userId, date, args.execute === 'true');
    const outcome = report.refusal
      ? 'NOT_RECOVERABLE'
      : !report.executed
        ? 'OK'
        : report.result?.outcome === 'VALID'
          ? 'OK'
          : 'FAILED';
    return { outcome, mode: args.execute === 'true' ? 'EXECUTE' : 'DRY_RUN', ...report };
  },
  'publication:status': async (app, args) => {
    const userId = await requireUser(app, args);
    const date = requireDate(args);
    const issue = await app.get(IssueService).findByUserDate(userId, date);
    const status = describePublicationStatus({
      issue,
      run: await app.get(PublicationService).findRun(userId, date),
      delivery: issue ? await app.get(DeliveryService).findForIssue(issue.id) : null,
      maxAttempts: app.get(AppConfig).publication.maxPreparationAttempts,
      now: new Date(),
    });
    return { outcome: 'OK', user: args.user, date, ...status };
  },
  'issue:preview': async (app, args) => {
    const issues = app.get(IssueService);
    let issueId = args.issue;
    if (!issueId) {
      const userId = await requireUser(app, args);
      const issue = await issues.findByUserDate(userId, requireDate(args));
      if (!issue) throw new UsageError('No issue for this user and date');
      issueId = issue.id;
    }
    const config = app.get(AppConfig);
    const target = previewTarget(args.out, issueId, config);
    const { issue, pdf } = await issues.renderPreview(
      issueId,
      `QA ÖNİZLEMESİ — ${ISSUE_TEMPLATE_VERSION} ile yeniden dizilmiş kopya; yayımlanmış sayı değildir (sayı ${shortId(issueId)}).`,
    );
    // The published PDF is only read and verified here, never written.
    const published = issue.pdfStorageKey
      ? await issues.readVerifiedPdf(issue).then(
          (bytes) => ({ sha256: sha256Hex(bytes), verifiedUnchanged: true }),
          (error: Error) => ({
            sha256: issue.pdfSha256,
            verifiedUnchanged: false,
            error: error.message,
          }),
        )
      : null;
    if (target === '-') process.stdout.write(pdf);
    else writeFileSync(target, pdf, { flag: 'wx' });
    return {
      outcome: 'OK',
      issueId: issue.id,
      issueStatus: issue.status,
      template: ISSUE_TEMPLATE_VERSION,
      preview: {
        path: target === '-' ? 'stdout' : target,
        bytes: pdf.length,
        sha256: sha256Hex(pdf),
      },
      published,
      claudeCalls: 0,
      databaseWrites: 0,
    };
  },
  'delivery:send': async (app, args) => {
    const userId = await requireUser(app, args);
    const { outcome, message, delivery } = await app
      .get(DeliveryService)
      .sendReadyIssue(userId, requireDate(args));
    return {
      outcome,
      message: message ?? null,
      status: delivery?.status ?? null,
      attempts: delivery?.attemptCount ?? null,
      nextAttemptAt: iso(delivery?.nextAttemptAt),
      providerMessageId: delivery?.providerMessageId ?? null,
    };
  },
  'delivery:resolve': async (app, args) => {
    if (!args.delivery || (args.as !== 'SENT' && args.as !== 'RETRY')) {
      throw new UsageError('--delivery <id> and --as SENT|RETRY are required');
    }
    const delivery = await app.get(DeliveryService).resolveUnknown(args.delivery, args.as);
    return { outcome: 'OK', id: delivery.id, status: delivery.status };
  },
  'scheduler:plan': async (app, args) => {
    const scheduler = app.get(DailyPublicationScheduler);
    const at = requireInstant(args);
    const prepare = await scheduler.runPreparation(at, { dryRun: true });
    const deliver = await scheduler.runDelivery(at, { dryRun: true });
    return { outcome: 'OK', dryRun: true, at: at.toISOString(), readers: merge(prepare, deliver) };
  },
  'scheduler:tick': async (app, args) => {
    const scheduler = app.get(DailyPublicationScheduler);
    const at = requireInstant(args);
    const prepare = await scheduler.runPreparation(at);
    const deliver = await scheduler.runDelivery(at, { dryRun: args.send !== 'true' });
    return {
      outcome: 'OK',
      at: at.toISOString(),
      emailsSent: args.send === 'true',
      readers: merge(prepare, deliver),
    };
  },
  'system:check': (app) => {
    const config = app.get(AppConfig);
    return Promise.resolve({
      outcome: 'OK',
      ...systemCheck(config, schedulerEnabledInServer(config)),
    });
  },
  'ops:status': async (app, args) => {
    const at = requireInstant(args);
    const limit = args.limit ? Number(args.limit) : 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new UsageError('--limit must be an integer between 1 and 100');
    }
    const config = app.get(AppConfig);
    const operations = app.get(OperationsService);
    const accounts = app.get(AccountService);
    let schedules = await app.get(DailyPublicationScheduler).describeSchedules(at);
    if (args.user) {
      const userId = await requireUser(app, args);
      schedules = schedules.filter((s) => s.userId === userId);
    }
    const readers = [];
    for (const schedule of schedules) {
      const user = await accounts.getById(schedule.userId);
      readers.push({
        user: user?.username ?? null,
        ...schedule,
        ...(await operations.readerOverview(schedule.userId, schedule.issueDate, at)),
      });
    }
    return {
      outcome: 'OK',
      at: at.toISOString(),
      scheduler: {
        enabledInServer: schedulerEnabledInServer(config),
        prepareLocalTime: config.scheduler.prepareLocalTime,
        deliveryLocalTime: config.scheduler.deliveryLocalTime,
        lateWindowMinutes: config.scheduler.lateWindowMinutes,
      },
      mail: { enabled: config.mail.enabled },
      llm: await app.get(LlmService).budgetStatus(at),
      readers,
      failures: await operations.recentFailures(limit),
    };
  },
  'mail:verify': async (app) => {
    const { mail } = app.get(AppConfig);
    const result = await app.get(MailService).verify();
    return {
      outcome: result.ok ? 'OK' : 'FAILED',
      host: mail.host ?? null,
      port: mail.port,
      security: mail.security,
      authConfigured: Boolean(mail.user),
      mailEnabled: mail.enabled,
      error: result.ok ? null : result.reason,
      messagesSent: 0,
    };
  },
  'evidence:inspect': async (app, args) => {
    if (!args.analysis) throw new UsageError('--analysis <analysisId> is required');
    const [view] = await app
      .get(ResearchQueryService)
      .getByAnalysisIds([args.analysis], [...SUPPORTED_TOPIC_KEYS]);
    if (!view) return { outcome: 'FAILED', error: 'No current completed analysis with this id' };
    const level = (args.level ?? KnowledgeLevel.BEGINNER) as KnowledgeLevel;
    if (!Object.values(KnowledgeLevel).includes(level)) {
      throw new UsageError(`--level must be one of ${Object.values(KnowledgeLevel).join(', ')}`);
    }
    const config = app.get(AppConfig);
    const evidence = app.get(PaperEvidenceService);
    const issues = await app.get(ArticleWritingService).priorIssues(view, 'tr', level);
    const gaps = evidenceGaps(view, issues);
    const request = evidenceRequestFor(view, gaps, issues, config.evidence.maxTokensPerArticle);
    let selection: unknown = null;
    if (args.fetch) {
      // Explicit operator action: works before EVIDENCE_RETRIEVAL_ENABLED is turned on.
      const result = await evidence.getEvidence(view, request, { force: true });
      selection =
        result.status === 'ATTACHED'
          ? {
              status: result.status,
              fingerprint: result.pack.fingerprint,
              sourceUrl: result.pack.sourceUrl,
              tokens: result.pack.tokens,
              documentTruncated: result.pack.documentTruncated,
              excerpts: result.pack.excerpts.map((e) => ({
                ref: e.ref,
                section: e.section,
                kind: e.sectionKind,
                page: e.page,
                tokens: e.tokens,
                preview: e.text.slice(0, 160),
              })),
            }
          : result;
    }
    return {
      outcome: 'OK',
      analysisId: view.analysisId,
      paperVersionId: view.paperVersionId,
      title: view.title,
      retrievalEnabled: config.evidence.enabled,
      gaps,
      priorIssues: issues,
      request: { ...request, terms: request.terms.length },
      cached: await evidence.describe(view.paperVersionId),
      selection,
      llmCalls: 0,
    };
  },
  'article:check': async (app, args) => {
    if (!args.analysis || !args.text) {
      throw new UsageError('--analysis <analysisId> and --text "<sentence>" are required');
    }
    const [view] = await app
      .get(ResearchQueryService)
      .getByAnalysisIds([args.analysis], [...SUPPORTED_TOPIC_KEYS]);
    if (!view) return { outcome: 'FAILED', error: 'No current completed analysis with this id' };
    const problems = checkArticleText(view, [args.text]);
    return {
      outcome: 'OK',
      analysisId: view.analysisId,
      coverage: view.coverage,
      text: args.text,
      accepted: problems.length === 0,
      problems,
      llmCalls: 0,
    };
  },
  'mail:test': async (app, args) => {
    if (!isSingleAddress(args.to)) {
      throw new UsageError('--to <address> is required: exactly one explicit recipient');
    }
    const mailer = app.get(MailService);
    if (!mailer.isEnabled()) {
      return { outcome: 'DISABLED', to: args.to, error: 'MAIL_ENABLED=false or SMTP_HOST unset' };
    }
    // The same renderer as production (real Chromium, Turkish fonts); synthetic content only.
    const { result: smoke, pdf } = await runPdfSmoke(app.get(AppConfig));
    if (!pdf) return { outcome: 'FAILED', to: args.to, error: `test PDF: ${smoke.error}` };
    const sent = await mailer.send(mailTestMessage(args.to, pdf));
    return {
      outcome:
        sent.status === 'ACCEPTED' ? 'SENT' : sent.status === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
      to: args.to,
      messageId: sent.status === 'ACCEPTED' ? sent.messageId : null,
      error: sent.status === 'ACCEPTED' ? null : sent.reason,
      attachment: { filename: MAIL_TEST_ATTACHMENT, bytes: pdf.length, sha256: sha256Hex(pdf) },
      databaseWrites: 0,
    };
  },
};

/** Effective, secret-free configuration relevant to a controlled activation. */
export function systemCheck(config: AppConfig, enabledInServer = config.scheduler.enabled) {
  return {
    nodeEnv: config.nodeEnv,
    runtime: config.pdf.runtime,
    scheduler: {
      enabledInServer,
      prepareLocalTime: config.scheduler.prepareLocalTime,
      deliveryLocalTime: config.scheduler.deliveryLocalTime,
      lateWindowMinutes: config.scheduler.lateWindowMinutes,
      preparationConcurrency: config.scheduler.preparationConcurrency,
    },
    mail: {
      enabled: config.mail.enabled,
      smtpHostConfigured: Boolean(config.mail.host),
      security: config.mail.security,
      authConfigured: Boolean(config.mail.user),
      fromConfigured: Boolean(config.mail.from),
    },
    llm: {
      apiKeyConfigured: Boolean(config.llm.apiKey),
      dailyBudgetUsd: config.llm.dailyBudgetUsd,
      models: config.llm.models,
    },
    pdf: { template: ISSUE_TEMPLATE_VERSION, sandbox: describeSandbox(config) },
    evidence: {
      retrievalEnabled: config.evidence.enabled,
      maxPapersPerEdition: config.evidence.maxPapersPerEdition,
      maxTokensPerArticle: config.evidence.maxTokensPerArticle,
      maxTokensPerEdition: config.evidence.maxTokensPerEdition,
      articlePromptVersion: ARTICLE_PROMPT_VERSION,
      articleWriterVersion: ARTICLE_WRITER_VERSION,
    },
    publicBaseUrlConfigured: Boolean(config.publication.publicBaseUrl),
    apiDocs: {
      enabled: config.apiDocs.enabled,
      paths: config.apiDocs.enabled ? ['/api/docs', '/api/openapi.json'] : [],
    },
  };
}

function shortId(issueId: string): string {
  return issueId.slice(0, 8);
}

/**
 * Preview output: stdout ("-"), an explicit new file, or a fresh file in the OS temp directory.
 * Never inside DATA_DIR (the private archive) and never over an existing file.
 */
export function previewTarget(out: string | undefined, issueId: string, config: AppConfig): string {
  if (out === '-') return '-';
  const path = resolve(out ?? join(tmpdir(), `papermorning-preview-${issueId}-${Date.now()}.pdf`));
  const inData = relative(resolve(config.storage.dataDir), path);
  if (inData === '' || (!inData.startsWith('..') && !isAbsolute(inData))) {
    throw new UsageError('--out must not point into DATA_DIR (the private PDF archive)');
  }
  if (existsSync(path)) throw new UsageError(`--out ${path} already exists`);
  return path;
}

function requireInstant(args: Args): Date {
  const at = args.at ? new Date(args.at) : new Date();
  if (Number.isNaN(at.getTime()))
    throw new UsageError('--at must be an ISO-8601 instant, e.g. 2026-11-24T05:00:00Z');
  return at;
}

function merge(
  prepare: Awaited<ReturnType<DailyPublicationScheduler['runPreparation']>>,
  deliver: Awaited<ReturnType<DailyPublicationScheduler['runDelivery']>>,
) {
  return prepare.map((p) => ({
    ...p,
    delivery: deliver.find((d) => d.userId === p.userId)?.delivery,
  }));
}

async function requireUser(app: INestApplicationContext, args: Args): Promise<string> {
  if (!args.user) throw new UsageError('--user <username|email> is required');
  const user = await app.get(AccountService).findByIdentifier(args.user);
  if (!user) throw new UsageError(`No user ${args.user}`);
  return user.id;
}

function requireDate(args: Args): string {
  if (!args.date || !/^\d{4}-\d{2}-\d{2}$/.test(args.date))
    throw new UsageError('--date YYYY-MM-DD is required');
  return args.date;
}

/** Nest logs (including warnings) go to stderr so stdout carries only the JSON result. */
class StderrLogger extends ConsoleLogger {
  protected override printMessages(
    messages: unknown[],
    context?: string,
    logLevel?: LogLevel,
    _stream?: 'stdout' | 'stderr',
    errorStack?: unknown,
  ): void {
    super.printMessages(messages, context, logLevel, 'stderr', errorStack);
  }
}

export function parseArgs(argv: string[]): { command?: string; args: Args } {
  const [command, ...rest] = argv;
  const args: Args = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args[token.slice(2)] = next;
      i++;
    } else {
      args[token.slice(2)] = 'true';
    }
  }
  return { command, args };
}

function print(command: string, result: CliResult, stream: NodeJS.WriteStream = process.stdout) {
  stream.write(`${JSON.stringify(envelope(command, result), null, 2)}\n`);
  process.exitCode = exitCodeFor(result.outcome);
}

async function main(): Promise<void> {
  const { command, args } = parseArgs(process.argv.slice(2));
  const known = [...Object.keys(cliCommands), 'pdf:smoke', 'evidence:smoke'];
  if (!command || !known.includes(command)) {
    process.stderr.write(`Usage: npm run cli -- <${known.join('|')}> [--options]\n`);
    print(command ?? '', { outcome: 'USAGE_ERROR', error: `Unknown command ${command ?? ''}` });
    return;
  }
  if (process.env.NODE_ENV !== 'test') loadDotenv({ quiet: true });
  // A binary PDF on stdout moves the JSON summary to stderr.
  const resultStream = args.out === '-' ? process.stderr : process.stdout;

  if (command === 'evidence:smoke') {
    let config: AppConfig;
    try {
      config = loadAppConfig(process.env);
    } catch (error) {
      print(command, { outcome: 'ERROR', error: (error as Error).message }, resultStream);
      return;
    }
    print(command, await runEvidenceSmoke(config), resultStream);
    return;
  }
  if (command === 'pdf:smoke') {
    // No database, no Nest context: proves Chromium works in this environment.
    let config: AppConfig;
    try {
      config = loadAppConfig(process.env);
    } catch (error) {
      print(command, { outcome: 'ERROR', error: (error as Error).message }, resultStream);
      return;
    }
    let snapshot: IssueContentModel | undefined;
    if (args.snapshot) {
      try {
        snapshot = JSON.parse(readFileSync(resolve(args.snapshot), 'utf8')) as IssueContentModel;
      } catch (error) {
        print(command, { outcome: 'USAGE_ERROR', error: (error as Error).message }, resultStream);
        return;
      }
    }
    const { result, pdf } = await runPdfSmoke(config, snapshot);
    if (pdf && args.out === '-') process.stdout.write(pdf);
    else if (pdf && args.out) writeFileSync(resolve(args.out), pdf, { flag: 'wx' });
    print(command, { ...result }, resultStream);
    return;
  }

  // CLI processes never run the cron ticks; the long-running server owns scheduling. Record what
  // the server is configured to do first, so status commands report it truthfully.
  try {
    serverSchedulerEnabled = loadAppConfig(process.env).scheduler.enabled;
  } catch {
    serverSchedulerEnabled = null; // the context creation below reports the configuration error
  }
  process.env.SCHEDULER_ENABLED = 'false';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: new StderrLogger('cli', { logLevels: ['error', 'warn', 'log'] }),
  });
  try {
    print(command, await cliCommands[command](app, args), resultStream);
  } catch (error) {
    const usage = error instanceof UsageError;
    print(
      command,
      { outcome: usage ? 'USAGE_ERROR' : 'ERROR', error: (error as Error).message },
      resultStream,
    );
    if (!usage) process.stderr.write(`${(error as Error).stack ?? ''}\n`);
  } finally {
    await app.close();
  }
  if (process.exitCode === undefined) process.exitCode = EXIT.OK;
}

if (require.main === module) void main();
