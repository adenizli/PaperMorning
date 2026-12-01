import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { SUPPORTED_TOPIC_KEYS } from '../../../../common/topic/topic-catalog';
import { SUPPORTED_LANGUAGES, type ReaderLanguage } from '../reader-preference.model';
import { KnowledgeLevel, TopicPriority } from '../topic-preference.model';

@ApiSchema({ name: 'TopicPreferenceRequest' })
export class TopicPreferenceInput {
  @ApiProperty({ enum: SUPPORTED_TOPIC_KEYS, enumName: 'TopicKey' })
  @IsIn(SUPPORTED_TOPIC_KEYS as string[], { message: 'topicKey must be a supported topic' })
  topicKey!: string;

  @ApiProperty({ enum: TopicPriority, enumName: 'TopicPriority' })
  @IsEnum(TopicPriority)
  priority!: TopicPriority;

  @ApiProperty({ enum: KnowledgeLevel, enumName: 'KnowledgeLevel' })
  @IsEnum(KnowledgeLevel)
  knowledgeLevel!: KnowledgeLevel;
}

/** Full replacement of the reader's settings (PUT semantics). */
@ApiSchema({ name: 'UpdatePreferencesRequest' })
export class UpdatePreferencesInput {
  @ApiProperty({ enum: SUPPORTED_LANGUAGES, enumName: 'ReaderLanguage' })
  @IsIn(SUPPORTED_LANGUAGES as readonly string[])
  language!: ReaderLanguage;

  @ApiProperty({ maxLength: 64, description: 'IANA timezone name.', example: 'Europe/Istanbul' })
  @IsString()
  @MaxLength(64)
  timezone!: string;

  @ApiProperty()
  @IsBoolean()
  dailyEmailEnabled!: boolean;

  @ApiProperty({
    type: TopicPreferenceInput,
    isArray: true,
    maxItems: SUPPORTED_TOPIC_KEYS.length,
    description: "Full replacement of the reader's topics.",
  })
  @IsArray()
  @ArrayMaxSize(SUPPORTED_TOPIC_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => TopicPreferenceInput)
  topics!: TopicPreferenceInput[];
}
