import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { OutlookGenerationEntity } from './outlook-generation.entity';

/**
 * One parsed provider output (or targeted repair) of an Ufuk Raporu generation, persisted BEFORE
 * semantic validation so a report that fails one sentence is repaired, not discarded. Technical
 * state, never published: only `outlook_generation.report` (a fully validated report) is ever
 * read by an issue. Bounded: at most two drafts per attempt, response size capped, retention
 * pruned (see OutlookDraftRepositoryService). Holds no prompt, no credentials, no reasoning and no
 * provider metadata beyond token usage.
 */
@Entity('outlook_draft')
@Index('UQ_outlook_draft_revision', ['generationId', 'revision'], { unique: true })
@Index('IDX_outlook_draft_created_at', ['createdAt'])
export class OutlookDraftEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  generationId!: string;

  @ManyToOne(() => OutlookGenerationEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'generation_id' })
  generation?: OutlookGenerationEntity;

  @Column({ type: 'char', length: 64 })
  fingerprint!: string;

  /** 1, 2, ... per generation; a repair's parent is an earlier revision. */
  @Column({ type: 'integer' })
  revision!: number;

  @Column({ type: 'integer', nullable: true })
  parentRevision!: number | null;

  /** The generation's attempt number when the draft was written. */
  @Column({ type: 'integer' })
  attempt!: number;

  /** The attempt's fencing token (identifies the claim that wrote the draft). */
  @Column({ type: 'uuid' })
  attemptId!: string;

  @Column({ type: 'varchar', length: 16 })
  kind!: 'GENERATION' | 'REPAIR';

  @Column({ type: 'varchar', length: 16 })
  status!: 'PENDING' | 'VALID' | 'INVALID' | 'REJECTED';

  @Column({ type: 'varchar', length: 32 })
  promptVersion!: string;

  @Column({ type: 'integer' })
  schemaVersion!: number;

  @Column({ type: 'varchar', length: 32, nullable: true })
  validationVersion!: string | null;

  /** Validator revision of the stored diagnostics (null until validated). */
  @Column({ type: 'varchar', length: 32, nullable: true })
  validatorRevision!: string | null;

  /** The parsed provider-facing JSON (schema 4); null when over the size bound or rejected. */
  @Column({ type: 'jsonb', nullable: true })
  response!: unknown;

  @Column({ type: 'integer', default: 0 })
  responseBytes!: number;

  /** REPAIR drafts: the edits the provider proposed (bounded). */
  @Column({ type: 'jsonb', nullable: true })
  patch!: unknown;

  @Column({ type: 'jsonb', nullable: true })
  diagnostics!: unknown;

  /** Token usage of the call that produced the draft (no content, no reasoning). */
  @Column({ type: 'jsonb', nullable: true })
  usage!: unknown;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  validatedAt!: Date | null;
}
