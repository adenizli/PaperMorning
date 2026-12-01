import type { ContentCoverage, PublicationStatus } from '../../../common/enum/research.enum';
import type { KnowledgeLevel, TopicPriority } from '../../account';
import type { SourceReferenceModel } from '../../research';
import type { ArticleFormat, ArticleSection, KeyFigure } from './article-variant.model';
import type { OutlookReportModel } from './outlook-report.model';

/**
 * v2: optional `notReported` per article and optional `mode`/`contrasts` on the Ufuk Raporu.
 * v3 (newspaper editions): per-article `format`, `body`, `keyFigures`, `teaser`; issue-level
 * `edition` (coverage window vs. cadence) and `frontPage`. Every v3 field is optional and the
 * legacy fields (cover, intro, toc, sections) stay filled, so existing readers keep working.
 * Readers of the snapshot (web, PDF) must keep accepting v1 and v2 snapshots unchanged.
 * v4 (article-v6): `source.coverage` may be ABSTRACT_AND_EXCERPTS (abstract plus selected
 * full-text passages; never FULL_TEXT) and `source.excerpts` lists the inspected passages with
 * section and page. Both are additive; v1-v3 snapshots are read unchanged.
 */
export const ISSUE_CONTENT_SCHEMA_VERSION = 4;
export const OUTLOOK_CONTENT_KEY = 'outlook';

export type ArticleRole = 'COVER' | 'FEATURE' | 'BRIEF';

export interface IssueArticle {
  /** Stable key inside this issue (e.g. "a1"); used for feedback and TOC anchors. */
  key: string;
  /** Citation label used by the Ufuk Raporu (e.g. "P1"). */
  paperKey: string;
  role: ArticleRole;
  topicKey: string;
  topicLabel: string;
  priority: TopicPriority;
  knowledgeLevel: KnowledgeLevel;
  headline: string;
  dek: string;
  whyItMatters: string;
  sections: ArticleSection[];
  glossary: { term: string; explanation: string }[];
  /** Questions the source leaves unanswered (v2+; absent in v1 snapshots). */
  notReported?: string[];
  /** v3: newspaper format chosen by the editorial selection. */
  format?: ArticleFormat;
  /** v3: the article body as typed journalism (dek is the lede). */
  body?: {
    context: string | null;
    contribution: string | null;
    findings: string;
    limitations: string;
  };
  /** v3: source-reported numbers for highlights (FULL_PAGE only). */
  keyFigures?: KeyFigure[];
  /** v3: one-sentence front-page teaser. */
  teaser?: string;
  source: {
    title: string;
    authors: string[];
    publishedAt: string;
    venue: string | null;
    publicationStatus: PublicationStatus;
    coverage: ContentCoverage;
    references: SourceReferenceModel[];
    /** v4: the full-text passages the article was written with (ABSTRACT_AND_EXCERPTS only). */
    excerpts?: { ref: string; section: string | null; page: number | null }[];
  };
  provenance: { analysisId: string; variantId: string; paperId: string; paperVersionId: string };
}

/** A front-page story: always one of the issue's own articles (never invented). */
export interface FrontPageStory {
  articleKey: string;
  paperKey: string;
  format: ArticleFormat;
  topicLabel: string;
  headline: string;
  teaser: string;
}

/**
 * v3 front page: an editorial overview, not a copy of the articles. Physical page numbers are the
 * renderer's job and never appear here.
 */
export interface FrontPage {
  lead: FrontPageStory;
  stories: FrontPageStory[];
  /** The week in a few sentences; cites the papers it mentions. */
  overview: { statement: string; paperKeys: string[] };
  /** Optional highlights, copied from FULL_PAGE articles' grounded key figures. */
  figures: { articleKey: string; paperKey: string; value: string; label: string }[];
  outlookTeaser: string;
}

/**
 * v3: the editorial coverage window (which research the edition covers) is independent of the
 * publication cadence (how often an edition is produced; still daily in production).
 */
export interface EditionInfo {
  number: number;
  coverage: { from: string; until: string };
  coverageDays: number;
  cadence: 'DAILY' | 'WEEKLY';
}

/**
 * The canonical frozen issue snapshot (JSONB on Issue). The web API and the PDF renderer both
 * read exactly this object; it is never regenerated after publication.
 */
export interface IssueContentModel {
  schemaVersion: number;
  publicationName: string;
  issueDate: string;
  issueNumber: number;
  language: string;
  generatedAt: string;
  cover: { headline: string; dek: string; articleKey: string };
  intro: string;
  toc: { key: string; title: string; kind: 'ARTICLE' | 'OUTLOOK' }[];
  articles: IssueArticle[];
  /** v3: edition metadata and the structured front page. */
  edition?: EditionInfo;
  frontPage?: FrontPage;
  /** Always the last section of the issue. */
  outlook: OutlookReportModel;
  editorialNotes: string[];
}
