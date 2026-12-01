import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import type { FeedbackModel, FeedbackValue } from '../../model/feedback.model';
import {
  FIRST_ISSUE_FAILURES,
  FIRST_ISSUE_STATES,
  type FirstIssueStatus,
} from '../../model/first-issue.model';
import { IssueStatus, IssueSummary } from '../../model/issue.model';
import { IssueContentDto } from './issue-content.dto';

/** OpenAPI response shapes of the issue and feedback endpoints. */

export const FEEDBACK_VALUES: FeedbackValue[] = [1, -1];

@ApiSchema({ name: 'FirstIssueStatus' })
export class FirstIssueStatusDto implements FirstIssueStatus {
  @ApiProperty({ enum: FIRST_ISSUE_STATES, enumName: 'FirstIssueState' })
  state!: FirstIssueStatus['state'];

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  issueId?: string;

  @ApiPropertyOptional({ enum: FIRST_ISSUE_FAILURES, enumName: 'FirstIssueFailure' })
  failure?: FirstIssueStatus['failure'];

  @ApiPropertyOptional()
  canRetry?: boolean;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  retryAt?: Date | null;
}

@ApiSchema({ name: 'IssueSummary' })
export class IssueSummaryDto implements IssueSummary {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'date', example: '2026-11-29' })
  issueDate!: string;

  @ApiProperty({ type: 'integer' })
  issueNumber!: number;

  @ApiProperty({ enum: IssueStatus, enumName: 'IssueStatus' })
  status!: IssueStatus;

  @ApiProperty()
  coverHeadline!: string;

  @ApiProperty({ type: 'integer' })
  articleCount!: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  publishedAt!: Date | null;
}

@ApiSchema({ name: 'Issue' })
export class IssueResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'date', example: '2026-11-29' })
  issueDate!: string;

  @ApiProperty({ enum: IssueStatus, enumName: 'IssueStatus' })
  status!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  publishedAt!: Date | null;

  @ApiProperty({ type: IssueContentDto, description: 'The frozen snapshot (schema 1-4).' })
  content!: IssueContentDto;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer', enum: FEEDBACK_VALUES },
    description: "The reader's votes by content key (article key or 'outlook'): 1 or -1.",
    example: { a1: 1, outlook: -1 },
  })
  feedback!: Record<string, FeedbackValue>;
}

@ApiSchema({ name: 'Feedback' })
export class FeedbackDto implements FeedbackModel {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ format: 'uuid' })
  issueId!: string;

  @ApiProperty({ example: 'a1' })
  contentKey!: string;

  @ApiProperty({ type: 'integer', enum: FEEDBACK_VALUES, enumName: 'FeedbackValue' })
  value!: FeedbackValue;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}
