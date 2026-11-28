import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  DocumentBlock,
  DocumentContentType,
} from '../../../../service/document/document.types';
import type { EvidenceExcerpt, EvidenceRequest } from '../../model/paper-evidence.model';
import { DocumentStatus } from '../../model/paper-evidence.model';

/**
 * Retrieval outcome per paper version (shared by every reader). The downloaded bytes are not
 * kept: the document hash identifies the content, its extracted text is cached separately, and
 * storage stays bounded (no growing archive of third-party PDFs).
 */
@Entity('paper_document')
@Index('UQ_paper_document_version', ['paperVersionId'], { unique: true })
export class PaperDocumentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Research paper_version id (the exact revision the analysis was made from). */
  @Column({ type: 'uuid' })
  paperVersionId!: string;

  @Column({ type: 'varchar', length: 16 })
  status!: DocumentStatus;

  @Column({ type: 'varchar', length: 16, nullable: true })
  sourceKind!: 'ARXIV' | 'OPENALEX_OA' | null;

  @Column({ type: 'text', nullable: true })
  sourceUrl!: string | null;

  @Column({ type: 'text', nullable: true })
  finalUrl!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  license!: string | null;

  @Column({ type: 'varchar', length: 8, nullable: true })
  contentType!: DocumentContentType | null;

  @Column({ type: 'char', length: 64, nullable: true })
  sha256!: string | null;

  @Column({ type: 'integer', nullable: true })
  sizeBytes!: number | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  errorKind!: string | null;

  @Column({ type: 'text', nullable: true })
  errorMessage!: string | null;

  @Column({ type: 'integer', default: 0 })
  attemptCount!: number;

  @Column({ type: 'timestamptz', nullable: true })
  retryAfter!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  fetchedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}

/** Locally extracted text per (document hash, extraction version): reused across versions/readers. */
@Entity('document_extraction')
@Index('UQ_document_extraction', ['sha256', 'extractionVersion'], { unique: true })
export class DocumentExtractionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'char', length: 64 })
  sha256!: string;

  @Column({ type: 'varchar', length: 32 })
  extractionVersion!: string;

  @Column({ type: 'integer' })
  pageCount!: number;

  @Column({ type: 'integer' })
  charCount!: number;

  @Column({ type: 'boolean', default: false })
  truncated!: boolean;

  @Column({ type: 'jsonb' })
  blocks!: DocumentBlock[];

  @Column({ type: 'timestamptz', default: () => 'now()' })
  lastUsedAt!: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/** Selected excerpts per evidence fingerprint (small; kept as the provenance of written articles). */
@Entity('evidence_selection')
@Index('UQ_evidence_selection_fingerprint', ['fingerprint'], { unique: true })
export class EvidenceSelectionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'char', length: 64 })
  fingerprint!: string;

  @Column({ type: 'uuid' })
  paperVersionId!: string;

  @Column({ type: 'char', length: 64 })
  sha256!: string;

  @Column({ type: 'varchar', length: 32 })
  extractionVersion!: string;

  @Column({ type: 'varchar', length: 32 })
  selectionVersion!: string;

  @Column({ type: 'jsonb' })
  request!: EvidenceRequest;

  @Column({ type: 'jsonb' })
  excerpts!: EvidenceExcerpt[];

  @Column({ type: 'integer' })
  tokenEstimate!: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
