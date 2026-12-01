import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { ContentCoverage, PublicationStatus } from '../../../../common/enum/research.enum';
import { KnowledgeLevel, TopicPriority } from '../../../account';
import type { SourceReferenceModel } from '../../../research';
import {
  ARTICLE_FORMATS,
  ARTICLE_SECTION_KEYS,
  ArticleFormat,
  ArticleSection,
  ArticleSectionKey,
  KeyFigure,
} from '../../model/article-variant.model';
import type {
  ArticleRole,
  EditionInfo,
  FrontPage,
  FrontPageStory,
  IssueArticle,
  IssueContentModel,
} from '../../model/issue-content.model';
import type {
  AcademicOpportunity,
  DirectionKind,
  EmergingDirection,
  EvidenceStrength,
  IndustryOpportunity,
  OutlookClaim,
  OutlookMaturity,
  OutlookMode,
  OutlookReportModel,
} from '../../model/outlook-report.model';

/**
 * OpenAPI shape of the frozen issue snapshot (IssueContentModel), the object the web reader and
 * the PDF renderer both read. Every snapshot schema version (1-4) is served unchanged: fields
 * added by later versions are optional, exactly as in the model. Each class mirrors its model
 * interface (checked at compile time in test/unit/http/openapi-dto-types.spec.ts).
 */

const ARTICLE_ROLES: ArticleRole[] = ['COVER', 'FEATURE', 'BRIEF'];
const OUTLOOK_MODES: OutlookMode[] = ['SINGLE_STUDY', 'CROSS_STUDY'];
const DIRECTION_KINDS: DirectionKind[] = ['OBSERVATION', 'HYPOTHESIS', 'PREDICTION'];
const EVIDENCE_STRENGTHS: EvidenceStrength[] = ['STRONG', 'MODERATE', 'LIMITED'];
const OUTLOOK_MATURITIES: OutlookMaturity[] = ['RESEARCH', 'EARLY_PROTOTYPE', 'FIELD_TESTED'];
const SOURCE_REFERENCE_KINDS: SourceReferenceModel['kind'][] = ['LANDING', 'DOI', 'ARXIV', 'PDF'];
const PAPER_KEYS = { type: String, isArray: true, description: 'Paper keys of this issue ("P1").' };

@ApiSchema({ name: 'SourceReference' })
export class SourceReferenceDto implements SourceReferenceModel {
  @ApiProperty({ enum: SOURCE_REFERENCE_KINDS, enumName: 'SourceReferenceKind' })
  kind!: SourceReferenceModel['kind'];

  @ApiProperty()
  label!: string;

  @ApiProperty({ description: 'Source link as recorded (http or https).' })
  url!: string;
}

/** v4: a full-text passage the article was written with. */
@ApiSchema({ name: 'ArticleExcerpt' })
export class ArticleExcerptDto {
  @ApiProperty({ example: 'E1' })
  ref!: string;

  @ApiProperty({ type: String, nullable: true })
  section!: string | null;

  @ApiProperty({ type: 'integer', nullable: true })
  page!: number | null;
}

@ApiSchema({ name: 'ArticleSource' })
export class ArticleSourceDto implements Required<Omit<IssueArticle['source'], 'excerpts'>> {
  @ApiProperty({ description: 'As supplied by the bibliographic source (may be long).' })
  title!: string;

  @ApiProperty({ type: String, isArray: true })
  authors!: string[];

  @ApiProperty({ example: '2026-11-25' })
  publishedAt!: string;

  @ApiProperty({ type: String, nullable: true })
  venue!: string | null;

  @ApiProperty({ enum: PublicationStatus, enumName: 'PublicationStatus' })
  publicationStatus!: PublicationStatus;

  @ApiProperty({ enum: ContentCoverage, enumName: 'ContentCoverage' })
  coverage!: ContentCoverage;

  @ApiProperty({ type: SourceReferenceDto, isArray: true })
  references!: SourceReferenceDto[];

  @ApiPropertyOptional({ type: ArticleExcerptDto, isArray: true, description: 'v4.' })
  excerpts?: ArticleExcerptDto[];
}

@ApiSchema({ name: 'ArticleProvenance' })
export class ArticleProvenanceDto {
  @ApiProperty()
  analysisId!: string;

  @ApiProperty()
  variantId!: string;

  @ApiProperty()
  paperId!: string;

  @ApiProperty()
  paperVersionId!: string;
}

@ApiSchema({ name: 'ArticleSection' })
export class ArticleSectionDto implements ArticleSection {
  @ApiProperty({ enum: ARTICLE_SECTION_KEYS, enumName: 'ArticleSectionKey' })
  key!: ArticleSectionKey;

  @ApiProperty()
  heading!: string;

  @ApiProperty()
  body!: string;
}

@ApiSchema({ name: 'GlossaryEntry' })
export class GlossaryEntryDto {
  @ApiProperty()
  term!: string;

  @ApiProperty()
  explanation!: string;
}

/** v3: the article body as typed journalism. */
@ApiSchema({ name: 'ArticleBody' })
export class ArticleBodyDto {
  @ApiProperty({ type: String, nullable: true })
  context!: string | null;

  @ApiProperty({ type: String, nullable: true })
  contribution!: string | null;

  @ApiProperty()
  findings!: string;

  @ApiProperty()
  limitations!: string;
}

@ApiSchema({ name: 'KeyFigure' })
export class KeyFigureDto implements KeyFigure {
  @ApiProperty({ example: '%35' })
  value!: string;

  @ApiProperty()
  label!: string;
}

@ApiSchema({ name: 'IssueArticle' })
export class IssueArticleDto implements IssueArticle {
  @ApiProperty({ example: 'a1', description: 'Stable key inside the issue (anchors, feedback).' })
  key!: string;

  @ApiProperty({ example: 'P1', description: 'Citation label used by the Ufuk Raporu.' })
  paperKey!: string;

  @ApiProperty({ enum: ARTICLE_ROLES, enumName: 'ArticleRole' })
  role!: ArticleRole;

  @ApiProperty()
  topicKey!: string;

  @ApiProperty()
  topicLabel!: string;

  @ApiProperty({ enum: TopicPriority, enumName: 'TopicPriority' })
  priority!: TopicPriority;

  @ApiProperty({ enum: KnowledgeLevel, enumName: 'KnowledgeLevel' })
  knowledgeLevel!: KnowledgeLevel;

  @ApiProperty()
  headline!: string;

  @ApiProperty()
  dek!: string;

  @ApiProperty()
  whyItMatters!: string;

  @ApiProperty({ type: ArticleSectionDto, isArray: true })
  sections!: ArticleSectionDto[];

  @ApiProperty({ type: GlossaryEntryDto, isArray: true })
  glossary!: GlossaryEntryDto[];

  @ApiPropertyOptional({ type: String, isArray: true, description: 'v2.' })
  notReported?: string[];

  @ApiPropertyOptional({ enum: ARTICLE_FORMATS, enumName: 'ArticleFormat', description: 'v3.' })
  format?: ArticleFormat;

  @ApiPropertyOptional({ type: ArticleBodyDto, description: 'v3.' })
  body?: ArticleBodyDto;

  @ApiPropertyOptional({ type: KeyFigureDto, isArray: true, description: 'v3.' })
  keyFigures?: KeyFigureDto[];

  @ApiPropertyOptional({ description: 'v3.' })
  teaser?: string;

  @ApiProperty({ type: ArticleSourceDto })
  source!: ArticleSourceDto;

  @ApiProperty({ type: ArticleProvenanceDto })
  provenance!: ArticleProvenanceDto;
}

@ApiSchema({ name: 'TocEntry' })
export class TocEntryDto {
  @ApiProperty({ example: 'a1' })
  key!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: ['ARTICLE', 'OUTLOOK'], enumName: 'TocEntryKind' })
  kind!: 'ARTICLE' | 'OUTLOOK';
}

@ApiSchema({ name: 'IssueCover' })
export class IssueCoverDto {
  @ApiProperty()
  headline!: string;

  @ApiProperty()
  dek!: string;

  @ApiProperty()
  articleKey!: string;
}

@ApiSchema({ name: 'CoverageWindow' })
export class CoverageWindowDto {
  @ApiProperty({ example: '2026-11-22' })
  from!: string;

  @ApiProperty({ example: '2026-11-29' })
  until!: string;
}

@ApiSchema({ name: 'EditionInfo' })
export class EditionInfoDto implements EditionInfo {
  @ApiProperty({ type: 'integer' })
  number!: number;

  @ApiProperty({ type: CoverageWindowDto })
  coverage!: CoverageWindowDto;

  @ApiProperty({ type: 'integer' })
  coverageDays!: number;

  @ApiProperty({ enum: ['DAILY', 'WEEKLY'], enumName: 'EditionCadence' })
  cadence!: 'DAILY' | 'WEEKLY';
}

@ApiSchema({ name: 'FrontPageStory' })
export class FrontPageStoryDto implements FrontPageStory {
  @ApiProperty()
  articleKey!: string;

  @ApiProperty()
  paperKey!: string;

  @ApiProperty({ enum: ARTICLE_FORMATS, enumName: 'ArticleFormat' })
  format!: ArticleFormat;

  @ApiProperty()
  topicLabel!: string;

  @ApiProperty()
  headline!: string;

  @ApiProperty()
  teaser!: string;
}

@ApiSchema({ name: 'OutlookClaim' })
export class OutlookClaimDto implements OutlookClaim {
  @ApiProperty()
  statement!: string;

  @ApiProperty(PAPER_KEYS)
  paperKeys!: string[];
}

@ApiSchema({ name: 'FrontPageFigure' })
export class FrontPageFigureDto {
  @ApiProperty()
  articleKey!: string;

  @ApiProperty()
  paperKey!: string;

  @ApiProperty()
  value!: string;

  @ApiProperty()
  label!: string;
}

/** v3: the structured front page. */
@ApiSchema({ name: 'FrontPage' })
export class FrontPageDto implements FrontPage {
  @ApiProperty({ type: FrontPageStoryDto })
  lead!: FrontPageStoryDto;

  @ApiProperty({ type: FrontPageStoryDto, isArray: true })
  stories!: FrontPageStoryDto[];

  @ApiProperty({ type: OutlookClaimDto })
  overview!: OutlookClaimDto;

  @ApiProperty({ type: FrontPageFigureDto, isArray: true })
  figures!: FrontPageFigureDto[];

  @ApiProperty()
  outlookTeaser!: string;
}

@ApiSchema({ name: 'EmergingDirection' })
export class EmergingDirectionDto implements EmergingDirection {
  @ApiProperty()
  statement!: string;

  @ApiProperty({ enum: DIRECTION_KINDS, enumName: 'DirectionKind' })
  kind!: DirectionKind;

  @ApiProperty({ enum: EVIDENCE_STRENGTHS, enumName: 'EvidenceStrength' })
  evidenceStrength!: EvidenceStrength;

  @ApiProperty(PAPER_KEYS)
  paperKeys!: string[];
}

@ApiSchema({ name: 'AcademicOpportunity' })
export class AcademicOpportunityDto implements AcademicOpportunity {
  @ApiProperty()
  question!: string;

  @ApiProperty()
  hypothesis!: string;

  @ApiProperty()
  firstExperiment!: string;

  @ApiProperty({ type: String, isArray: true })
  metrics!: string[];

  @ApiProperty()
  risks!: string;

  @ApiProperty(PAPER_KEYS)
  paperKeys!: string[];
}

@ApiSchema({ name: 'IndustryOpportunity' })
export class IndustryOpportunityDto implements IndustryOpportunity {
  @ApiProperty()
  idea!: string;

  @ApiProperty()
  need!: string;

  @ApiProperty()
  pilot!: string;

  @ApiProperty({ type: String, isArray: true })
  metrics!: string[];

  @ApiProperty({ type: String, isArray: true })
  barriers!: string[];

  @ApiProperty({ enum: OUTLOOK_MATURITIES, enumName: 'OutlookMaturity' })
  maturity!: OutlookMaturity;

  @ApiProperty(PAPER_KEYS)
  paperKeys!: string[];
}

@ApiSchema({ name: 'OutlookDevelopment' })
export class OutlookDevelopmentDto {
  @ApiProperty()
  direction!: string;

  @ApiProperty({ type: String, isArray: true })
  uncertainties!: string[];

  @ApiProperty({ type: String, isArray: true })
  falsifiers!: string[];
}

@ApiSchema({ name: 'OutlookNextStep' })
export class OutlookNextStepDto {
  @ApiProperty()
  action!: string;

  @ApiProperty()
  measure!: string;
}

@ApiSchema({ name: 'InsufficientEvidence' })
export class InsufficientEvidenceDto {
  @ApiProperty({ type: String, nullable: true })
  academic!: string | null;

  @ApiProperty({ type: String, nullable: true })
  industry!: string | null;

  @ApiProperty({ type: String, nullable: true })
  synthesis!: string | null;
}

/** The closing Ufuk Raporu (always the last section of the issue). */
@ApiSchema({ name: 'OutlookReport' })
export class OutlookReportDto implements OutlookReportModel {
  @ApiProperty()
  fingerprint!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ enum: OUTLOOK_MODES, enumName: 'OutlookMode', description: 'v2.' })
  mode?: OutlookMode;

  @ApiProperty({ type: OutlookClaimDto })
  synthesis!: OutlookClaimDto;

  @ApiPropertyOptional({ type: EmergingDirectionDto, isArray: true, description: 'outlook-v4.' })
  emergingDirections?: EmergingDirectionDto[];

  @ApiPropertyOptional({ type: OutlookClaimDto, description: 'outlook-v4.' })
  weekOverview?: OutlookClaimDto;

  @ApiProperty({ type: OutlookClaimDto, isArray: true })
  evidence!: OutlookClaimDto[];

  @ApiProperty({ type: OutlookClaimDto, isArray: true })
  inferences!: OutlookClaimDto[];

  @ApiPropertyOptional({ type: OutlookClaimDto, isArray: true, description: 'v2.' })
  contrasts?: OutlookClaimDto[];

  @ApiProperty({ type: AcademicOpportunityDto, isArray: true })
  academicOpportunities!: AcademicOpportunityDto[];

  @ApiProperty({ type: IndustryOpportunityDto, isArray: true })
  industryOpportunities!: IndustryOpportunityDto[];

  @ApiProperty({ type: OutlookDevelopmentDto })
  development!: OutlookDevelopmentDto;

  @ApiProperty({ type: OutlookNextStepDto })
  nextStep!: OutlookNextStepDto;

  @ApiProperty({ type: InsufficientEvidenceDto })
  insufficientEvidence!: InsufficientEvidenceDto;

  @ApiProperty()
  teaser!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty()
  promptVersion!: string;
}

/** The canonical frozen issue snapshot (schema versions 1-4). */
@ApiSchema({ name: 'IssueContent' })
export class IssueContentDto implements IssueContentModel {
  @ApiProperty({ type: 'integer', minimum: 1, example: 4 })
  schemaVersion!: number;

  @ApiProperty({ example: 'PaperMorning' })
  publicationName!: string;

  @ApiProperty({ example: '2026-11-29' })
  issueDate!: string;

  @ApiProperty({ type: 'integer' })
  issueNumber!: number;

  @ApiProperty({ example: 'tr' })
  language!: string;

  @ApiProperty({ format: 'date-time' })
  generatedAt!: string;

  @ApiProperty({ type: IssueCoverDto })
  cover!: IssueCoverDto;

  @ApiProperty()
  intro!: string;

  @ApiProperty({ type: TocEntryDto, isArray: true })
  toc!: TocEntryDto[];

  @ApiProperty({ type: IssueArticleDto, isArray: true })
  articles!: IssueArticleDto[];

  @ApiPropertyOptional({ type: EditionInfoDto, description: 'v3.' })
  edition?: EditionInfoDto;

  @ApiPropertyOptional({ type: FrontPageDto, description: 'v3.' })
  frontPage?: FrontPageDto;

  @ApiProperty({ type: OutlookReportDto })
  outlook!: OutlookReportDto;

  @ApiProperty({ type: String, isArray: true })
  editorialNotes!: string[];
}
