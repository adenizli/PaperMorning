import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ContentCoverage, PublicationStatus } from '../../../common/enum/research.enum';
import { ClaimLostError } from '../../../common/persistence/claim-lost.error';
import { AppConfig } from '../../../config/app.config';
import { fingerprint, sha256Hex } from '../../../common/text/fingerprint';
import { safeHttpUrl } from '../../../common/text/escape-html';
import { findTopic } from '../../../common/topic/topic-catalog';
import { FILE_STORAGE, FileStorage } from '../../../service/file-storage/file-storage';
import {
  PDF_RENDERER,
  PdfRenderError,
  PdfRenderer,
  PrintLayoutReport,
} from '../../../service/pdf/pdf-renderer';
import type { ResearchPaperView } from '../../research';
import { shiftDate } from '../../../common/time/calendar-date';
import {
  ArticleSection,
  ArticleVariantModel,
  EditorialArticleContent,
  isEditorialContent,
} from '../model/article-variant.model';
import type { FeedbackModel, FeedbackValue } from '../model/feedback.model';
import {
  FrontPage,
  FrontPageStory,
  ISSUE_CONTENT_SCHEMA_VERSION,
  IssueArticle,
  IssueContentModel,
  OUTLOOK_CONTENT_KEY,
} from '../model/issue-content.model';
import { IssueModel, IssueStatus, IssueSummary } from '../model/issue.model';
import type { OutlookReportModel } from '../model/outlook-report.model';
import { formatOf, SelectedArticle } from '../model/publication-run.model';
import { FeedbackRepositoryService } from '../repository/feedback-repository.service';
import { IssueRepositoryService } from '../repository/issue-repository.service';
import { PublicationError } from './publication-error';

/** Minimum render ownership lease (see IssueService.renderLeaseSeconds). */
export const RENDER_LEASE_SECONDS = 300;

interface StagedPdf {
  key: string;
  sha256: string;
  sizeBytes: number;
  /** Already recorded on the issue by an earlier (interrupted) attempt. */
  staged: boolean;
}

export const PUBLICATION_NAME = 'PaperMorning';

export interface ComposedArticle {
  selection: SelectedArticle;
  view: ResearchPaperView;
  variant: ArticleVariantModel;
}

/**
 * Builds the canonical snapshot, freezes it once per reader/date, renders the PDF from that same
 * frozen object, stores it privately and only then marks the issue READY. Also serves owned reads
 * and feedback.
 */
@Injectable()
export class IssueService {
  constructor(
    private readonly config: AppConfig,
    private readonly issues: IssueRepositoryService,
    private readonly feedback: FeedbackRepositoryService,
    @Inject(PDF_RENDERER) private readonly pdfRenderer: PdfRenderer,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  buildContent(params: {
    issueDate: string;
    issueNumber: number;
    language: string;
    articles: ComposedArticle[];
    outlook: OutlookReportModel;
    generatedAt: Date;
    /** Editorial coverage window in days (default 7); the cadence stays daily. */
    coverageDays?: number;
  }): IssueContentModel {
    const articles: IssueArticle[] = params.articles.map(({ selection, view, variant }, index) => {
      const content = variant.content!;
      const base = {
        key: `a${index + 1}`,
        paperKey: `P${index + 1}`,
        role: selection.role,
        topicKey: selection.topicKey,
        topicLabel: findTopic(selection.topicKey)?.labelTr ?? selection.topicKey,
        priority: selection.priority,
        knowledgeLevel: selection.knowledgeLevel,
        source: {
          title: view.title,
          authors: view.authors,
          publishedAt: view.publishedAt,
          venue: view.venue,
          publicationStatus: view.publicationStatus,
          // What THIS article was written from (abstract, or abstract + selected passages).
          coverage: variant.coverage ?? view.coverage,
          references: view.sourceReferences,
          ...(content && isEditorialContent(content) && content.evidence
            ? {
                excerpts: content.evidence.excerpts.map(({ ref, section, page }) => ({
                  ref,
                  section,
                  page,
                })),
              }
            : {}),
        },
        provenance: {
          analysisId: view.analysisId,
          variantId: variant.id,
          paperId: view.paperId,
          paperVersionId: view.paperVersionId,
        },
      };
      if (isEditorialContent(content)) {
        return {
          ...base,
          format: content.format,
          headline: content.headline,
          dek: content.lede,
          whyItMatters: content.whyItMatters,
          sections: legacySections(content),
          glossary: content.glossary,
          notReported: content.notReported,
          body: {
            context: content.context,
            contribution: content.contribution,
            findings: content.findings,
            limitations: content.limitations,
          },
          keyFigures: content.keyFigures,
          teaser: content.teaser,
        };
      }
      // A pre-v4 variant (only reachable from an older checkpoint): sectioned text, unchanged.
      return {
        ...base,
        format: formatOf(selection),
        headline: content.headline,
        dek: content.dek,
        whyItMatters: content.whyItMatters,
        sections: content.sections,
        glossary: content.glossary,
        ...(content.notReported ? { notReported: content.notReported } : {}),
        teaser: content.dek,
      };
    });
    const cover = articles[0];
    const topicLabels = [...new Set(articles.map((a) => a.topicLabel))];
    const notes = [
      "Ufuk Raporu'ndaki yorum ve öneriler PaperMorning'in çıkarımıdır; kaynakların gösterdiği bulgulardan ayrı etiketlenmiştir.",
    ];
    if (articles.some((a) => a.source.coverage === ContentCoverage.ABSTRACT_AND_EXCERPTS)) {
      notes.unshift(
        'Kaynak kartında “Özet ve seçilmiş tam metin bölümleri” yazan makalelerde, açık erişimli tam metinden otomatik seçilen birkaç bölüm de kullanıldı; makalelerin tamamı incelenmedi ve bu bölümlerde geçmeyen bir bilgi makalede olmadığı anlamına gelmez.',
      );
    }
    if (articles.some((a) => a.source.coverage !== ContentCoverage.FULL_TEXT)) {
      notes.unshift(
        'Bu sayıdaki analizler yalnızca makale özetlerine ve yayın bilgilerine dayanır; tam metinler incelenmedi.',
      );
    }
    if (articles.some((a) => a.source.publicationStatus === PublicationStatus.PREPRINT)) {
      notes.unshift(
        'Ön baskı (preprint) olarak işaretlenen çalışmalar henüz hakem değerlendirmesinden geçmemiştir.',
      );
    }

    const fallbackIntro =
      articles.length === 1
        ? `Bu sayıda tek bir araştırma var (${topicLabels.join(', ')}): “${cover.headline}”. Sayı, bu çalışmayı eleştirel olarak değerlendiren Ufuk Raporu ile kapanıyor.`
        : `Bu sayıda ${articles.length} araştırma var (${topicLabels.join(', ')}). Kapak dosyası: “${cover.headline}”. Sayı, çalışmaları birlikte değerlendiren Ufuk Raporu ile kapanıyor.`;
    const overview = params.outlook.weekOverview ?? {
      statement: fallbackIntro,
      paperKeys: articles.map((a) => a.paperKey),
    };
    const coverageDays = params.coverageDays ?? 7;
    const content: IssueContentModel = {
      schemaVersion: ISSUE_CONTENT_SCHEMA_VERSION,
      publicationName: PUBLICATION_NAME,
      issueDate: params.issueDate,
      issueNumber: params.issueNumber,
      language: params.language,
      generatedAt: params.generatedAt.toISOString(),
      cover: {
        headline: cover.headline,
        dek: cover.teaser ?? cover.dek,
        articleKey: cover.key,
      },
      intro: overview.statement,
      toc: [
        ...articles.map((a) => ({ key: a.key, title: a.headline, kind: 'ARTICLE' as const })),
        { key: OUTLOOK_CONTENT_KEY, title: params.outlook.title, kind: 'OUTLOOK' as const },
      ],
      articles,
      edition: {
        number: params.issueNumber,
        coverage: { from: shiftDate(params.issueDate, -coverageDays), until: params.issueDate },
        coverageDays,
        cadence: 'DAILY',
      },
      frontPage: buildFrontPage(articles, overview, params.outlook.teaser),
      outlook: params.outlook,
      editorialNotes: notes,
    };
    validateIssueContent(content);
    return content;
  }

  /**
   * Freezes the snapshot (first writer wins) and publishes its PDF exactly once:
   * - one renderer at a time per issue (render claim with fencing token);
   * - content-addressed storage keys (`issues/<user>/<issue>-<sha256>.pdf`), so no writer can ever
   *   replace the bytes behind a recorded checksum, even a stale one;
   * - a verified, stored PDF is staged on the FROZEN issue before READY, so a retry after a crash
   *   reuses it instead of rendering again;
   * - READY only after durable write + read-back verification, by the current render owner.
   */
  async publish(
    params: { userId: string; issueDate: string; timezone: string; content: IssueContentModel },
    options: { waitMs?: number; pollMs?: number } = {},
  ): Promise<IssueModel> {
    const { issue } = await this.issues.freeze({
      userId: params.userId,
      issueDate: params.issueDate,
      timezone: params.timezone,
      language: params.content.language,
      content: params.content,
      contentHash: fingerprint(params.content),
    });
    return this.finishFrozen(issue, options);
  }

  /**
   * Renders, stores, verifies and marks READY an existing FROZEN issue from its frozen snapshot
   * (never a new candidate): the second half of publish(), also used by the audited render-only
   * recovery. A READY issue is returned unchanged.
   */
  async finishFrozen(
    issue: IssueModel,
    options: { waitMs?: number; pollMs?: number } = {},
  ): Promise<IssueModel> {
    if (issue.status === IssueStatus.READY) return issue;

    const renderToken = await this.issues.claimRender(issue.id, this.renderLeaseSeconds());
    if (!renderToken) return this.awaitOtherRenderer(issue.id, options);
    try {
      const pdf = (await this.reuseStagedPdf(issue)) ?? (await this.renderAndStore(issue));
      if (!pdf.staged) await this.issues.stagePdf(issue.id, renderToken, pdf);
      return await this.issues.markReady(issue.id, renderToken);
    } catch (error) {
      // A newer render owner took over (our lease expired): its result is authoritative.
      if (error instanceof ClaimLostError) return this.awaitOtherRenderer(issue.id, options);
      await this.issues.releaseRender(issue.id, renderToken);
      throw error;
    }
  }

  /**
   * Render preflight of a frozen snapshot with the current template: the real renderer, nothing
   * stored, no claim, no state change. Throws PDF_RENDER_FAILED like a real render would.
   */
  async preflightRender(issue: IssueModel): Promise<{
    pages: number | null;
    bytes: number;
    layout: PrintLayoutReport | null;
    durationMs: number;
  }> {
    const started = Date.now();
    try {
      if (this.pdfRenderer.renderWithLayout) {
        const { pdf, layout } = await this.pdfRenderer.renderWithLayout(issue.content);
        assertPdf(pdf);
        return { pages: layout.pages, bytes: pdf.length, layout, durationMs: Date.now() - started };
      }
      const pdf = await this.pdfRenderer.render(issue.content);
      assertPdf(pdf);
      return { pages: null, bytes: pdf.length, layout: null, durationMs: Date.now() - started };
    } catch (error) {
      throw new PublicationError(
        'PDF_RENDER_FAILED',
        (error as Error).message,
        !(error instanceof PdfRenderError) || error.retryable,
      );
    }
  }

  /** Someone holds an unexpired render claim on this issue. */
  hasActiveRenderLease(issueId: string): Promise<boolean> {
    return this.issues.hasActiveRenderLease(issueId);
  }

  /**
   * Render ownership must outlive one bounded render (browser launch and page rendering each
   * capped by PDF_TIMEOUT_MS) plus storage verification.
   */
  renderLeaseSeconds(): number {
    return Math.max(RENDER_LEASE_SECONDS, Math.ceil((2 * this.config.pdf.timeoutMs) / 1000) + 60);
  }

  /** A stored, still-intact PDF from an interrupted earlier attempt. */
  private async reuseStagedPdf(issue: IssueModel): Promise<StagedPdf | null> {
    if (!issue.pdfStorageKey || !issue.pdfSha256 || issue.pdfSizeBytes === null) return null;
    try {
      const bytes = await this.storage.read(issue.pdfStorageKey);
      if (sha256Hex(bytes) !== issue.pdfSha256 || bytes.length !== issue.pdfSizeBytes) return null;
      assertPdf(bytes);
      return {
        key: issue.pdfStorageKey,
        sha256: issue.pdfSha256,
        sizeBytes: bytes.length,
        staged: true,
      };
    } catch {
      return null;
    }
  }

  /** Always renders the FROZEN snapshot (the one the web API serves), never a fresh candidate. */
  private async renderAndStore(issue: IssueModel): Promise<StagedPdf> {
    let pdf: Buffer;
    try {
      pdf = await this.pdfRenderer.render(issue.content);
    } catch (error) {
      throw new PublicationError(
        'PDF_RENDER_FAILED',
        (error as Error).message,
        !(error instanceof PdfRenderError) || error.retryable,
      );
    }
    assertPdf(pdf);

    const sha256 = sha256Hex(pdf);
    const key = `issues/${issue.userId}/${issue.id}-${sha256}.pdf`;
    try {
      const stored = await this.storage.write(key, pdf);
      if (stored.sha256 !== sha256 || stored.sizeBytes !== pdf.length) {
        throw new Error('stored PDF does not match rendered bytes');
      }
      const readBack = await this.storage.read(key);
      if (sha256Hex(readBack) !== sha256)
        throw new Error('stored PDF failed read-back verification');
      return { key, sha256, sizeBytes: pdf.length, staged: false };
    } catch (error) {
      throw new PublicationError('PDF_STORAGE_FAILED', (error as Error).message, true);
    }
  }

  /** Another worker is rendering this issue: wait briefly for its READY result. */
  private async awaitOtherRenderer(
    issueId: string,
    { waitMs = 30_000, pollMs = 500 }: { waitMs?: number; pollMs?: number },
  ): Promise<IssueModel> {
    const deadline = Date.now() + waitMs;
    for (let first = true; first || Date.now() < deadline; first = false) {
      if (!first) await new Promise((resolve) => setTimeout(resolve, pollMs));
      const current = await this.issues.findById(issueId);
      if (current?.status === IssueStatus.READY) return current;
    }
    throw new PublicationError(
      'PDF_RENDER_IN_PROGRESS',
      'The PDF of this issue is being rendered by another worker',
      true,
    );
  }

  /**
   * Layout-only QA preview of an existing snapshot (FROZEN or READY) with the current template.
   * Read-only by construction: no Claude call, no database write, no storage write; the
   * published PDF, its checksum and the issue state are never touched.
   */
  async renderPreview(issueId: string, note: string): Promise<{ issue: IssueModel; pdf: Buffer }> {
    const issue = await this.issues.findById(issueId);
    if (!issue) throw new PublicationError('NOT_FOUND', `No issue ${issueId}`, false);
    const pdf = await this.pdfRenderer.render(issue.content, { preview: { note } });
    assertPdf(pdf);
    return { issue, pdf };
  }

  findById(issueId: string): Promise<IssueModel | null> {
    return this.issues.findById(issueId);
  }

  nextIssueNumber(userId: string): Promise<number> {
    return this.issues.countForUser(userId).then((count) => count + 1);
  }

  findByUserDate(userId: string, issueDate: string): Promise<IssueModel | null> {
    return this.issues.findByUserDate(userId, issueDate);
  }

  listUsedPaperIds(userId: string, beforeDate: string): Promise<string[]> {
    return this.issues.listUsedPaperIds(userId, beforeDate);
  }

  listUsedPaperTitles(userId: string, beforeDate: string): Promise<string[]> {
    return this.issues.listUsedPaperTitles(userId, beforeDate);
  }

  listForUser(userId: string): Promise<IssueSummary[]> {
    return this.issues.listReady(userId);
  }

  findFirstReadyId(userId: string): Promise<string | null> {
    return this.issues.findFirstReadyId(userId);
  }

  /** Owned READY issue or 404 (another reader's issue is indistinguishable from a missing one). */
  async getForUser(
    userId: string,
    issueId: string,
  ): Promise<{ issue: IssueModel; feedback: Record<string, FeedbackValue> }> {
    const issue = await this.requireOwnedReady(userId, issueId);
    const votes = await this.feedback.listForIssue(userId, issueId);
    return { issue, feedback: Object.fromEntries(votes.map((v) => [v.contentKey, v.value])) };
  }

  async getPdfForUser(
    userId: string,
    issueId: string,
  ): Promise<{ bytes: Buffer; filename: string }> {
    const issue = await this.requireOwnedReady(userId, issueId);
    return {
      bytes: await this.readVerifiedPdf(issue),
      filename: `PaperMorning-${issue.issueDate}.pdf`,
    };
  }

  /** Reads the stored PDF and verifies it is the exact file recorded for this issue. */
  async readVerifiedPdf(issue: IssueModel): Promise<Buffer> {
    if (issue.status !== IssueStatus.READY || !issue.pdfStorageKey || !issue.pdfSha256) {
      throw new PublicationError('PDF_MISSING', 'Issue has no stored PDF', false);
    }
    const bytes = await this.storage.read(issue.pdfStorageKey);
    if (sha256Hex(bytes) !== issue.pdfSha256 || bytes.length !== issue.pdfSizeBytes) {
      throw new PublicationError(
        'PDF_INTEGRITY',
        'Stored PDF does not match the published checksum',
        false,
      );
    }
    assertPdf(bytes);
    return bytes;
  }

  async setFeedback(
    userId: string,
    issueId: string,
    contentKey: string,
    value: FeedbackValue,
  ): Promise<FeedbackModel> {
    const issue = await this.requireOwnedReady(userId, issueId);
    const keys = new Set([...issue.content.articles.map((a) => a.key), OUTLOOK_CONTENT_KEY]);
    if (!keys.has(contentKey))
      throw new BadRequestException(`Unknown content key for this issue: ${contentKey}`);
    return this.feedback.upsert(userId, issueId, contentKey, value);
  }

  private async requireOwnedReady(userId: string, issueId: string): Promise<IssueModel> {
    const issue = await this.issues.findOwned(userId, issueId);
    if (!issue || issue.status !== IssueStatus.READY)
      throw new NotFoundException('Issue not found');
    return issue;
  }
}

export function assertPdf(bytes: Buffer): void {
  const header = bytes.subarray(0, 5).toString('latin1');
  const tail = bytes.subarray(Math.max(0, bytes.length - 1024)).toString('latin1');
  if (header !== '%PDF-' || !tail.includes('%%EOF')) {
    throw new PublicationError(
      'PDF_INVALID',
      'Renderer output is not a complete PDF document',
      true,
    );
  }
}

/** Structural checks before anything is frozen. */
export function validateIssueContent(content: IssueContentModel): void {
  const problems: string[] = [];
  if (content.articles.length === 0) problems.push('issue has no articles');
  const keys = content.articles.map((a) => a.key);
  if (new Set(keys).size !== keys.length) problems.push('duplicate article keys');
  for (const article of content.articles) {
    if (!article.source.references.some((ref) => safeHttpUrl(ref.url))) {
      problems.push(`article ${article.key} has no valid source link`);
    }
  }
  const last = content.toc[content.toc.length - 1];
  if (!last || last.kind !== 'OUTLOOK' || last.key !== OUTLOOK_CONTENT_KEY)
    problems.push('Ufuk Raporu must be the last section');
  const paperKeys = new Set(content.articles.map((a) => a.paperKey));
  const cited = [
    content.outlook.synthesis,
    ...(content.outlook.emergingDirections ?? []),
    ...(content.outlook.weekOverview ? [content.outlook.weekOverview] : []),
    ...content.outlook.evidence,
    ...content.outlook.inferences,
    ...(content.outlook.contrasts ?? []),
    ...content.outlook.academicOpportunities,
    ...content.outlook.industryOpportunities,
  ].flatMap((item) => item.paperKeys);
  const unknown = cited.filter((key) => !paperKeys.has(key));
  if (unknown.length > 0)
    problems.push(
      `Ufuk Raporu cites papers not in this issue: ${[...new Set(unknown)].join(', ')}`,
    );
  if (content.frontPage) problems.push(...frontPageProblems(content));
  if (problems.length > 0)
    throw new PublicationError('INVALID_SNAPSHOT', problems.join('; '), false);
}

/** Every front-page item must point at a real article of this issue, never at an invented story. */
function frontPageProblems(content: IssueContentModel): string[] {
  const problems: string[] = [];
  const front = content.frontPage!;
  const byKey = new Map(content.articles.map((a) => [a.key, a]));
  const stories = [front.lead, ...front.stories];
  if (front.lead.articleKey !== content.articles[0]?.key) {
    problems.push('front-page lead must be the first article');
  }
  const seen = new Set<string>();
  for (const story of stories) {
    const article = byKey.get(story.articleKey);
    if (!article) problems.push(`front page references unknown article ${story.articleKey}`);
    else if (article.paperKey !== story.paperKey) {
      problems.push(`front page story ${story.articleKey} cites ${story.paperKey}, not its paper`);
    }
    if (seen.has(story.articleKey)) problems.push(`front page repeats ${story.articleKey}`);
    seen.add(story.articleKey);
    if (!story.teaser.trim()) problems.push(`front page story ${story.articleKey} has no teaser`);
  }
  for (const figure of front.figures) {
    const article = byKey.get(figure.articleKey);
    const grounded = article?.keyFigures?.some(
      (k) => k.value === figure.value && k.label === figure.label,
    );
    if (!grounded || article?.paperKey !== figure.paperKey) {
      problems.push(`front page figure "${figure.value}" is not one of its article's key figures`);
    }
  }
  const paperKeys = new Set(content.articles.map((a) => a.paperKey));
  const unknown = front.overview.paperKeys.filter((k) => !paperKeys.has(k));
  if (unknown.length > 0)
    problems.push(`front page overview cites unknown papers ${unknown.join(', ')}`);
  return problems;
}

/**
 * The editorial front page, built deterministically from the selected articles: the lead story,
 * the other stories' teasers, at most three grounded figures (one per FULL_PAGE article, lead
 * first) and the Ufuk Raporu teaser. Nothing here is generated separately, so nothing can be
 * invented.
 */
export function buildFrontPage(
  articles: IssueArticle[],
  overview: { statement: string; paperKeys: string[] },
  outlookTeaser: string,
): FrontPage {
  const story = (a: IssueArticle): FrontPageStory => ({
    articleKey: a.key,
    paperKey: a.paperKey,
    format: a.format ?? (a.role === 'BRIEF' ? 'HALF_PAGE' : 'FULL_PAGE'),
    topicLabel: a.topicLabel,
    headline: a.headline,
    teaser: a.teaser ?? a.dek,
  });
  const [lead, ...rest] = articles;
  return {
    lead: story(lead),
    stories: rest.map(story),
    overview: { statement: overview.statement, paperKeys: [...new Set(overview.paperKeys)] },
    figures: articles
      .filter((a) => a.format === 'FULL_PAGE' && a.keyFigures?.length)
      .map((a) => ({ articleKey: a.key, paperKey: a.paperKey, ...a.keyFigures![0] }))
      .slice(0, 3),
    outlookTeaser,
  };
}

/** Compatibility view for existing web clients that read the sectioned article API. */
function legacySections(content: EditorialArticleContent): ArticleSection[] {
  const sections: ArticleSection[] = [];
  if (content.context) sections.push({ key: 'problem', heading: 'Bağlam', body: content.context });
  if (content.contribution) {
    sections.push({ key: 'new', heading: 'Yenilik', body: content.contribution });
  }
  sections.push({ key: 'evidence', heading: 'Bulgular', body: content.findings });
  sections.push({ key: 'limits', heading: 'Kanıtın sınırları', body: content.limitations });
  return sections;
}
