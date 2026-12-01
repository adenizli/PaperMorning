import { Body, Controller, DefaultValuePipe, Get, ParseBoolPipe, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../../common/http/authenticated-user';
import { ApiAuthenticated, ApiErrors } from '../../../common/http/openapi';
import {
  effectiveArticleLimit,
  MAX_ARTICLE_LIMIT,
  MIN_CUSTOM_ARTICLE_LIMIT,
} from '../../../common/publication/article-limits';
import { TOPIC_CATALOG } from '../../../common/topic/topic-catalog';
import { AppConfig } from '../../../config/app.config';
import { UpdatePreferencesInput } from '../model/crud/update-preferences.input';
import { DAILY_DELIVERY_LOCAL_TIME, SUPPORTED_LANGUAGES } from '../model/reader-preference.model';
import type { ReaderProfileModel } from '../model/reader-profile.model';
import { PreferenceService } from '../service/preference.service';
import { PreferencesResponseDto, TopicCatalogDto } from './dto/account.dto';

export type PreferencesResponse = ReaderProfileModel & { deliveryLocalTime: string };

@ApiTags('preferences')
@ApiAuthenticated()
@Controller('preferences')
export class PreferenceController {
  constructor(
    private readonly preferences: PreferenceService,
    private readonly config: AppConfig,
  ) {}

  @ApiOperation({ operationId: 'getPreferences', summary: "The reader's settings and topics" })
  @ApiOkResponse({ type: PreferencesResponseDto })
  @Get()
  async get(@CurrentUser() user: AuthenticatedUser): Promise<PreferencesResponse> {
    return {
      ...(await this.preferences.getForUser(user.id)),
      deliveryLocalTime: DAILY_DELIVERY_LOCAL_TIME,
    };
  }

  @ApiOperation({
    operationId: 'getTopicCatalog',
    summary: 'Supported research topics and languages',
  })
  @ApiOkResponse({ type: TopicCatalogDto })
  @Get('catalog')
  catalog(): TopicCatalogDto {
    return {
      topics: TOPIC_CATALOG.map(({ key, labelTr }) => ({ key, labelTr })),
      languages: [...SUPPORTED_LANGUAGES],
      articleLimits: {
        min: MIN_CUSTOM_ARTICLE_LIMIT,
        max: MAX_ARTICLE_LIMIT,
        default: effectiveArticleLimit(this.config.publication.maxArticlesPerIssue),
        serverMax: this.config.publication.maxArticlesPerIssue,
      },
    };
  }

  @ApiOperation({
    operationId: 'replacePreferences',
    summary: "Replace the reader's settings and topics (full replacement)",
  })
  @ApiOkResponse({ type: PreferencesResponseDto })
  @ApiErrors(400, 403)
  @ApiQuery({
    name: 'preserveEmail',
    required: false,
    type: Boolean,
    description:
      'Preserve the stored email opt-in. A new preference record keeps the default opt-out.',
  })
  @Put()
  async replace(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: UpdatePreferencesInput,
    @Query('preserveEmail', new DefaultValuePipe(false), ParseBoolPipe) preserveEmail: boolean,
  ): Promise<PreferencesResponse> {
    return {
      ...(await this.preferences.replaceForUser(user.id, input, preserveEmail)),
      deliveryLocalTime: DAILY_DELIVERY_LOCAL_TIME,
    };
  }
}
