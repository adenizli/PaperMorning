import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  MAX_ARTICLE_LIMIT,
  MIN_CUSTOM_ARTICLE_LIMIT,
} from '../../../../common/publication/article-limits';
import { SUPPORTED_TOPIC_KEYS } from '../../../../common/topic/topic-catalog';
import {
  DAILY_DELIVERY_LOCAL_TIME,
  ReaderLanguage,
  ReaderPreferenceModel,
  SUPPORTED_LANGUAGES,
} from '../../model/reader-preference.model';
import type { ReaderProfileModel } from '../../model/reader-profile.model';
import {
  KnowledgeLevel,
  TopicPreferenceModel,
  TopicPriority,
} from '../../model/topic-preference.model';
import type { UserModel } from '../../model/user.model';

/** Response shapes of the account endpoints (OpenAPI only; controllers return the models). */
@ApiSchema({ name: 'User' })
export class UserDto implements UserModel {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'okur' })
  username!: string;

  @ApiProperty({ format: 'email' })
  email!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

@ApiSchema({ name: 'ReaderPreference' })
export class ReaderPreferenceDto implements ReaderPreferenceModel {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ enum: SUPPORTED_LANGUAGES, enumName: 'ReaderLanguage' })
  language!: ReaderLanguage;

  @ApiProperty({ description: 'IANA timezone name.', example: 'Europe/Istanbul' })
  timezone!: string;

  @ApiProperty({ description: 'Explicit opt-in to the daily email; false until enabled.' })
  dailyEmailEnabled!: boolean;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: MIN_CUSTOM_ARTICLE_LIMIT,
    maximum: MAX_ARTICLE_LIMIT,
    nullable: true,
  })
  articleLimit?: number | null;
}

@ApiSchema({ name: 'TopicPreference' })
export class TopicPreferenceDto implements TopicPreferenceModel {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ enum: SUPPORTED_TOPIC_KEYS, enumName: 'TopicKey' })
  topicKey!: string;

  @ApiProperty({ enum: TopicPriority, enumName: 'TopicPriority' })
  priority!: TopicPriority;

  @ApiProperty({ enum: KnowledgeLevel, enumName: 'KnowledgeLevel' })
  knowledgeLevel!: KnowledgeLevel;
}

@ApiSchema({ name: 'Preferences' })
export class PreferencesResponseDto implements ReaderProfileModel {
  @ApiProperty({ type: ReaderPreferenceDto })
  reader!: ReaderPreferenceDto;

  @ApiProperty({ type: TopicPreferenceDto, isArray: true })
  topics!: TopicPreferenceDto[];

  @ApiProperty({
    description: "Daily delivery time in the reader's timezone (product constant).",
    example: DAILY_DELIVERY_LOCAL_TIME,
  })
  deliveryLocalTime!: string;
}

@ApiSchema({ name: 'TopicCatalogEntry' })
export class TopicCatalogEntryDto {
  @ApiProperty({ enum: SUPPORTED_TOPIC_KEYS, enumName: 'TopicKey' })
  key!: string;

  @ApiProperty({ example: 'Robotik' })
  labelTr!: string;
}

@ApiSchema({ name: 'EditionArticleLimits' })
export class EditionArticleLimitsDto {
  @ApiProperty({ type: 'integer', example: 10 })
  min!: number;

  @ApiProperty({ type: 'integer', example: 15 })
  max!: number;

  @ApiProperty({ type: 'integer', example: 8 })
  default!: number;

  @ApiProperty({ type: 'integer', example: 15 })
  serverMax!: number;
}

@ApiSchema({ name: 'TopicCatalog' })
export class TopicCatalogDto {
  @ApiProperty({ type: TopicCatalogEntryDto, isArray: true })
  topics!: TopicCatalogEntryDto[];

  @ApiProperty({ enum: SUPPORTED_LANGUAGES, enumName: 'ReaderLanguage', isArray: true })
  languages!: ReaderLanguage[];

  @ApiProperty({ type: EditionArticleLimitsDto })
  articleLimits!: EditionArticleLimitsDto;
}
