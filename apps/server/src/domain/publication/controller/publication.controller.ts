import {
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../../common/http/authenticated-user';
import { ApiAuthenticated, ApiErrors } from '../../../common/http/openapi';
import type { FeedbackValue } from '../model/feedback.model';
import type { FirstIssueStatus } from '../model/first-issue.model';
import type { IssueContentModel } from '../model/issue-content.model';
import type { IssueSummary } from '../model/issue.model';
import { IssueService } from '../service/issue.service';
import { PublicationService } from '../service/publication.service';
import { FirstIssueStatusDto, IssueResponseDto, IssueSummaryDto } from './dto/issue.dto';

const ISSUE_ID = { name: 'id', format: 'uuid', description: "The reader's own issue." };

export interface IssueResponse {
  id: string;
  issueDate: string;
  status: string;
  publishedAt: Date | null;
  content: IssueContentModel;
  feedback: Record<string, FeedbackValue>;
}

/** Reader's own archive. Identity comes only from the auth guard; others' issues are 404. */
@ApiTags('issues')
@ApiAuthenticated()
@Controller('issues')
export class PublicationController {
  constructor(
    private readonly issues: IssueService,
    private readonly publications: PublicationService,
  ) {}

  @ApiOperation({ operationId: 'listIssues', summary: "The reader's published (READY) issues" })
  @ApiOkResponse({ type: IssueSummaryDto, isArray: true })
  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<IssueSummary[]> {
    return this.issues.listForUser(user.id);
  }

  @ApiOperation({ operationId: 'getFirstIssueStatus', summary: "The reader's first issue status" })
  @ApiOkResponse({ type: FirstIssueStatusDto })
  @Get('first')
  @Header('Cache-Control', 'private, no-store')
  getFirstIssue(@CurrentUser() user: AuthenticatedUser): Promise<FirstIssueStatus> {
    return this.publications.firstIssue(user.id);
  }

  @ApiOperation({
    operationId: 'startFirstIssue',
    summary: "Start the reader's first issue using saved topics",
  })
  @ApiAcceptedResponse({ type: FirstIssueStatusDto })
  @ApiErrors(403)
  @Post('first')
  @HttpCode(HttpStatus.ACCEPTED)
  @Header('Cache-Control', 'private, no-store')
  startFirstIssue(@CurrentUser() user: AuthenticatedUser): Promise<FirstIssueStatus> {
    return this.publications.firstIssue(user.id, true);
  }

  @ApiOperation({
    operationId: 'getIssue',
    summary: "One published issue: the frozen snapshot and the reader's votes",
  })
  @ApiParam(ISSUE_ID)
  @ApiOkResponse({ type: IssueResponseDto })
  @ApiErrors(400, 404)
  @Get(':id')
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<IssueResponse> {
    const { issue, feedback } = await this.issues.getForUser(user.id, id);
    return {
      id: issue.id,
      issueDate: issue.issueDate,
      status: issue.status,
      publishedAt: issue.publishedAt,
      content: issue.content,
      feedback,
    };
  }

  @ApiOperation({
    operationId: 'downloadIssuePdf',
    summary: "The issue's verified, immutable PDF",
  })
  @ApiParam(ISSUE_ID)
  @ApiOkResponse({
    description: 'PDF bytes (attachment).',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
    headers: {
      'Content-Disposition': {
        description: 'attachment; filename="PaperMorning-<issueDate>.pdf"',
        schema: { type: 'string' },
      },
      'Cache-Control': { schema: { type: 'string', example: 'private, no-store' } },
    },
  })
  @ApiErrors(400, 404)
  @Get(':id/pdf')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const { bytes, filename } = await this.issues.getPdfForUser(user.id, id);
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: bytes.length,
    });
  }
}
