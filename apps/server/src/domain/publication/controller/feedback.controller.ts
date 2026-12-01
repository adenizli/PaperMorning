import { BadRequestException, Body, Controller, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
  ApiSchema,
} from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../../common/http/authenticated-user';
import { ApiAuthenticated, ApiErrors } from '../../../common/http/openapi';
import type { FeedbackModel, FeedbackValue } from '../model/feedback.model';
import { IssueService } from '../service/issue.service';
import { FEEDBACK_VALUES, FeedbackDto } from './dto/issue.dto';

@ApiSchema({ name: 'FeedbackRequest' })
export class FeedbackInput {
  @ApiProperty({ type: 'integer', enum: FEEDBACK_VALUES, enumName: 'FeedbackValue' })
  @IsIn([1, -1])
  value!: FeedbackValue;
}

const CONTENT_KEY = /^[a-z0-9-]{1,64}$/;

@ApiTags('feedback')
@ApiAuthenticated()
@Controller('issues/:id/feedback')
export class FeedbackController {
  constructor(private readonly issues: IssueService) {}

  /** 👍 = 1, 👎 = -1. One active vote per content key; repeating replaces the previous vote. */
  @ApiOperation({
    operationId: 'voteOnContent',
    summary: 'Vote 👍 (1) or 👎 (-1) on an article or the Ufuk Raporu; replaces an earlier vote',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: "The reader's own issue." })
  @ApiParam({
    name: 'contentKey',
    description: 'An article key of the issue ("a1") or "outlook".',
    schema: { type: 'string', pattern: '^[a-z0-9-]{1,64}$' },
  })
  @ApiOkResponse({ type: FeedbackDto })
  @ApiErrors(400, 403, 404)
  @Put(':contentKey')
  vote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contentKey') contentKey: string,
    @Body() input: FeedbackInput,
  ): Promise<FeedbackModel> {
    if (!CONTENT_KEY.test(contentKey)) throw new BadRequestException('Invalid content key');
    return this.issues.setFeedback(user.id, id, contentKey, input.value);
  }
}
