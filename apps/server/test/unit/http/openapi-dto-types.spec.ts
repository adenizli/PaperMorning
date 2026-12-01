import type { LoginResponse } from '../../../src/core/auth/auth.controller';
import type { LoginResponseDto } from '../../../src/core/auth/login-response.dto';
import type { HealthDto } from '../../../src/core/health/health.dto';
import type {
  PreferencesResponseDto,
  ReaderPreferenceDto,
  TopicPreferenceDto,
  UserDto,
} from '../../../src/domain/account/controller/dto/account.dto';
import type { PreferencesResponse } from '../../../src/domain/account/controller/preference.controller';
import type { ReaderPreferenceModel } from '../../../src/domain/account/model/reader-preference.model';
import type { TopicPreferenceModel } from '../../../src/domain/account/model/topic-preference.model';
import type { UserModel } from '../../../src/domain/account/model/user.model';
import type * as D from '../../../src/domain/publication/controller/dto/issue-content.dto';
import type {
  FeedbackDto,
  IssueResponseDto,
  IssueSummaryDto,
} from '../../../src/domain/publication/controller/dto/issue.dto';
import type { IssueResponse } from '../../../src/domain/publication/controller/publication.controller';
import type {
  ArticleSection,
  KeyFigure,
} from '../../../src/domain/publication/model/article-variant.model';
import type { FeedbackModel } from '../../../src/domain/publication/model/feedback.model';
import type {
  EditionInfo,
  FrontPage,
  FrontPageStory,
  IssueArticle,
  IssueContentModel,
} from '../../../src/domain/publication/model/issue-content.model';
import type { IssueSummary } from '../../../src/domain/publication/model/issue.model';
import type * as O from '../../../src/domain/publication/model/outlook-report.model';
import type { SourceReferenceModel } from '../../../src/domain/research';

/**
 * Compile-time proof that every OpenAPI response class describes exactly its model: the same
 * property names (none missing, none invented) and mutually assignable types. `tsc` (npm run
 * typecheck) fails on a mismatch; the test below only makes the file part of the suite.
 */
type SameKeys<A, B> = [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never]
  ? true
  : { missingInModel: Exclude<keyof A, keyof B>; missingInDto: Exclude<keyof B, keyof A> };
type Mutual<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : 'model not assignable to DTO'
  : 'DTO not assignable to model';
type Mirror<Dto, Model> =
  SameKeys<Dto, Model> extends true ? Mutual<Dto, Model> : SameKeys<Dto, Model>;

/** A mismatch fails the `T extends true` constraint (compile error). */
type Assert<T extends true> = T;

export type Mirrors = [
  Assert<Mirror<UserDto, UserModel>>,
  Assert<Mirror<ReaderPreferenceDto, ReaderPreferenceModel>>,
  Assert<Mirror<TopicPreferenceDto, TopicPreferenceModel>>,
  Assert<Mirror<PreferencesResponseDto, PreferencesResponse>>,
  Assert<Mirror<LoginResponseDto, LoginResponse>>,
  Assert<Mirror<HealthDto, { status: 'ok'; database: 'up' }>>,
  Assert<Mirror<IssueSummaryDto, IssueSummary>>,
  Assert<Mirror<IssueResponseDto, IssueResponse>>,
  Assert<Mirror<FeedbackDto, FeedbackModel>>,
  Assert<Mirror<D.IssueContentDto, IssueContentModel>>,
  Assert<Mirror<D.IssueArticleDto, IssueArticle>>,
  Assert<Mirror<D.ArticleSourceDto, IssueArticle['source']>>,
  Assert<Mirror<D.ArticleExcerptDto, NonNullable<IssueArticle['source']['excerpts']>[number]>>,
  Assert<Mirror<D.ArticleProvenanceDto, IssueArticle['provenance']>>,
  Assert<Mirror<D.ArticleBodyDto, NonNullable<IssueArticle['body']>>>,
  Assert<Mirror<D.ArticleSectionDto, ArticleSection>>,
  Assert<Mirror<D.GlossaryEntryDto, IssueArticle['glossary'][number]>>,
  Assert<Mirror<D.KeyFigureDto, KeyFigure>>,
  Assert<Mirror<D.SourceReferenceDto, SourceReferenceModel>>,
  Assert<Mirror<D.TocEntryDto, IssueContentModel['toc'][number]>>,
  Assert<Mirror<D.IssueCoverDto, IssueContentModel['cover']>>,
  Assert<Mirror<D.EditionInfoDto, EditionInfo>>,
  Assert<Mirror<D.CoverageWindowDto, EditionInfo['coverage']>>,
  Assert<Mirror<D.FrontPageDto, FrontPage>>,
  Assert<Mirror<D.FrontPageStoryDto, FrontPageStory>>,
  Assert<Mirror<D.FrontPageFigureDto, FrontPage['figures'][number]>>,
  Assert<Mirror<D.OutlookReportDto, O.OutlookReportModel>>,
  Assert<Mirror<D.OutlookClaimDto, O.OutlookClaim>>,
  Assert<Mirror<D.EmergingDirectionDto, O.EmergingDirection>>,
  Assert<Mirror<D.AcademicOpportunityDto, O.AcademicOpportunity>>,
  Assert<Mirror<D.IndustryOpportunityDto, O.IndustryOpportunity>>,
  Assert<Mirror<D.OutlookDevelopmentDto, O.OutlookReportModel['development']>>,
  Assert<Mirror<D.OutlookNextStepDto, O.OutlookReportModel['nextStep']>>,
  Assert<Mirror<D.InsufficientEvidenceDto, O.OutlookReportModel['insufficientEvidence']>>,
];

describe('OpenAPI response DTOs mirror their models', () => {
  it('is checked by the type checker (npm run typecheck)', () => {
    const checked: Mirrors['length'] = 34;
    expect(checked).toBe(34);
  });
});
