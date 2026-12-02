import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { ResearchRunStage, ResearchRunStatus } from '../../../research';

export const studioStates = ['IDLE', 'RUNNING', 'READY', 'FAILED', 'INTERRUPTED'] as const;
export type StudioState = (typeof studioStates)[number];

export class StudioResearchDto {
  @ApiProperty()
  topic!: string;
  @ApiProperty({ enum: ResearchRunStage })
  stage!: ResearchRunStage;
  @ApiProperty({ enum: ResearchRunStatus })
  status!: ResearchRunStatus;
  @ApiProperty({ type: 'integer' })
  discovered!: number;
  @ApiProperty({ type: 'integer' })
  screened!: number;
  @ApiProperty({ type: 'integer' })
  accepted!: number;
  @ApiProperty({ type: 'integer' })
  analyzed!: number;
  @ApiProperty({ type: 'integer' })
  reused!: number;
}

export class StudioAnalysisDto {
  @ApiProperty()
  title!: string;
  @ApiProperty()
  output!: string;
  @ApiProperty()
  model!: string;
}

@ApiSchema({ name: 'StudioRun' })
export class StudioRunDto {
  @ApiProperty({ enum: studioStates, enumName: 'StudioState' })
  status!: StudioState;
  @ApiProperty({ type: 'integer', minimum: 0, maximum: 5 })
  currentStep!: number;
  @ApiProperty({ type: String, format: 'date', nullable: true })
  date!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: string | null;
  @ApiProperty({ type: StudioResearchDto, isArray: true })
  research!: StudioResearchDto[];
  @ApiProperty({ type: String, nullable: true })
  discoveredTitle!: string | null;
  @ApiPropertyOptional({ type: StudioAnalysisDto })
  analysis?: StudioAnalysisDto;
  @ApiProperty({ type: 'integer', nullable: true })
  selected!: number | null;
  @ApiProperty({ type: 'integer', nullable: true })
  written!: number | null;
  @ApiProperty({ type: String, nullable: true })
  outlook!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  issueId!: string | null;
}
