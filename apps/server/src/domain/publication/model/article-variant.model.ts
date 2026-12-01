import type { ContentCoverage, PublicationStatus } from '../../../common/enum/research.enum';
import type { KnowledgeLevel } from '../../account';
import type { SourceReferenceModel } from '../../research';

export enum GenerationStatus {
  RUNNING = 'RUNNING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

export const ARTICLE_SECTION_KEYS = ['problem', 'before', 'new', 'evidence', 'limits'] as const;
export type ArticleSectionKey = (typeof ARTICLE_SECTION_KEYS)[number];

export interface ArticleSection {
  key: ArticleSectionKey;
  heading: string;
  body: string;
}

export interface ArticleContent {
  headline: string;
  dek: string;
  whyItMatters: string;
  sections: ArticleSection[];
  glossary: { term: string; explanation: string }[];
  /**
   * What a reader would naturally ask but the source does not report (schema v2+). Always framed
   * as unknown, never answered. Absent on variants written before article-v2.
   */
  notReported?: string[];
}

/**
 * Newspaper formats (article-v4). FULL_PAGE: the week's most important developments (target
 * 300-450 words). HALF_PAGE: important secondary developments (target 150-220 words); two will
 * share a physical page. Never padded to reach a target.
 */
export type ArticleFormat = 'FULL_PAGE' | 'HALF_PAGE';
export const ARTICLE_FORMATS: readonly ArticleFormat[] = ['FULL_PAGE', 'HALF_PAGE'];

/** A number the source reports, shown as a highlight ("470.000" / "değerlendirilen deneme"). */
export interface KeyFigure {
  value: string;
  label: string;
}

/**
 * Editorial article content (article-v4, schema 3): typed journalism, no headings, HTML, CSS or
 * page positions. The renderer decides presentation; the source reference comes from metadata,
 * never from the model.
 */
export interface EditorialArticleContent {
  format: ArticleFormat;
  headline: string;
  /** Opening paragraph (FULL) or the concise explanation of the development (HALF). */
  lede: string;
  /** FULL only: research context. */
  context: string | null;
  /** FULL only: the main contribution. */
  contribution: string | null;
  /** Important reported findings (FULL) or the main reported finding (HALF). */
  findings: string;
  whyItMatters: string;
  /** Evidence limitations / the relevant uncertainty. */
  limitations: string;
  /** FULL only, at most 3, numerically grounded in the source. */
  keyFigures: KeyFigure[];
  notReported: string[];
  glossary: { term: string; explanation: string }[];
  /** One sentence for the front page. */
  teaser: string;
  /** article-v6: what the writer was given beyond the abstract (absent: abstract only). */
  evidence?: ArticleEvidence;
}

/**
 * Provenance of an article written with selected full-text passages (article-v6). Partial
 * inspection: the article's coverage is ABSTRACT_AND_EXCERPTS, never FULL_TEXT.
 */
export interface ArticleEvidence {
  coverage: 'ABSTRACT_AND_EXCERPTS';
  /** Evidence fingerprint (document hash + extraction + selection inputs); part of the article key. */
  fingerprint: string;
  sourceUrl: string;
  excerpts: { ref: string; section: string | null; page: number | null; tokens: number }[];
  /** Excerpt refs the writer reports using (unknown refs dropped). */
  used: string[];
  /** Numbers of the article that only the excerpts contain, with the excerpts that state them. */
  numbers: { value: string; refs: string[] }[];
}

/** Variants written before article-v4 carry the sectioned ArticleContent. */
export type VariantContent = ArticleContent | EditorialArticleContent;

export function isEditorialContent(content: VariantContent): content is EditorialArticleContent {
  return 'format' in content && 'lede' in content;
}

/**
 * A reader-level narration of one shared analysis, reusable by every reader with the same
 * language and knowledge level. Not owned by a user. Source facts come from the analysis.
 */
export interface ArticleVariantModel {
  id: string;
  analysisId: string;
  analysisFingerprint: string;
  language: string;
  knowledgeLevel: KnowledgeLevel;
  generationFingerprint: string;
  status: GenerationStatus;
  content: VariantContent | null;
  sourceReferences: SourceReferenceModel[];
  coverage: ContentCoverage;
  publicationStatus: PublicationStatus;
  model: string;
  promptVersion: string;
  schemaVersion: number;
  attemptCount: number;
  retryable: boolean;
  errorKind: string | null;
  errorMessage: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  completedAt: Date | null;
  createdAt: Date;
}
