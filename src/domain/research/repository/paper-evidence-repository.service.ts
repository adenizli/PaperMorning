import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DocumentExtractionModel,
  DocumentStatus,
  EvidenceExcerpt,
  EvidenceRequest,
  PaperDocumentModel,
} from '../model/paper-evidence.model';
import {
  DocumentExtractionEntity,
  EvidenceSelectionEntity,
  PaperDocumentEntity,
} from './entity/paper-evidence.entity';

export type DocumentOutcome = Omit<PaperDocumentModel, 'id' | 'paperVersionId' | 'attemptCount'>;

/**
 * The three independent evidence caches. Retrieval and extraction are free (no Claude), so two
 * readers racing on the same paper at worst both download it once; every write is an idempotent
 * upsert and the first stored extraction/selection wins.
 */
@Injectable()
export class PaperEvidenceRepositoryService {
  constructor(
    @InjectRepository(PaperDocumentEntity)
    private readonly documents: Repository<PaperDocumentEntity>,
    @InjectRepository(DocumentExtractionEntity)
    private readonly extractions: Repository<DocumentExtractionEntity>,
    @InjectRepository(EvidenceSelectionEntity)
    private readonly selections: Repository<EvidenceSelectionEntity>,
  ) {}

  async findDocument(paperVersionId: string): Promise<PaperDocumentModel | null> {
    const e = await this.documents.findOneBy({ paperVersionId });
    return e ? toDocument(e) : null;
  }

  async recordDocument(
    paperVersionId: string,
    outcome: DocumentOutcome,
  ): Promise<PaperDocumentModel> {
    await this.documents.query(
      `INSERT INTO paper_document
         (paper_version_id, status, source_kind, source_url, final_url, license, content_type,
          sha256, size_bytes, error_kind, error_message, attempt_count, retry_after, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12, $13)
       ON CONFLICT (paper_version_id) DO UPDATE SET
         status = EXCLUDED.status, source_kind = EXCLUDED.source_kind,
         source_url = EXCLUDED.source_url, final_url = EXCLUDED.final_url,
         license = EXCLUDED.license, content_type = EXCLUDED.content_type,
         sha256 = EXCLUDED.sha256, size_bytes = EXCLUDED.size_bytes,
         error_kind = EXCLUDED.error_kind, error_message = EXCLUDED.error_message,
         attempt_count = paper_document.attempt_count + 1,
         retry_after = EXCLUDED.retry_after, fetched_at = EXCLUDED.fetched_at, updated_at = now()`,
      [
        paperVersionId,
        outcome.status,
        outcome.sourceKind,
        outcome.sourceUrl,
        outcome.finalUrl,
        outcome.license?.slice(0, 64) ?? null,
        outcome.contentType,
        outcome.sha256,
        outcome.sizeBytes,
        outcome.errorKind,
        outcome.errorMessage?.slice(0, 1000) ?? null,
        outcome.retryAfter,
        outcome.fetchedAt,
      ],
    );
    return toDocument(await this.documents.findOneByOrFail({ paperVersionId }));
  }

  async findExtraction(
    sha256: string,
    extractionVersion: string,
  ): Promise<DocumentExtractionModel | null> {
    const e = await this.extractions.findOneBy({ sha256, extractionVersion });
    if (!e) return null;
    await this.extractions.update({ id: e.id }, { lastUsedAt: () => 'now()' });
    return toExtraction(e);
  }

  /** Arrays go to jsonb as JSON text parameters (never interpolated: the text is untrusted). */
  async saveExtraction(extraction: DocumentExtractionModel): Promise<void> {
    await this.extractions.query(
      `INSERT INTO document_extraction
         (sha256, extraction_version, page_count, char_count, truncated, blocks)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (sha256, extraction_version) DO NOTHING`,
      [
        extraction.sha256,
        extraction.extractionVersion,
        extraction.pageCount,
        extraction.charCount,
        extraction.truncated,
        JSON.stringify(extraction.blocks),
      ],
    );
  }

  async findSelection(fingerprint: string): Promise<{
    excerpts: EvidenceExcerpt[];
    tokenEstimate: number;
  } | null> {
    const e = await this.selections.findOneBy({ fingerprint });
    return e ? { excerpts: e.excerpts, tokenEstimate: e.tokenEstimate } : null;
  }

  async saveSelection(row: {
    fingerprint: string;
    paperVersionId: string;
    sha256: string;
    extractionVersion: string;
    selectionVersion: string;
    request: EvidenceRequest;
    excerpts: EvidenceExcerpt[];
    tokenEstimate: number;
  }): Promise<void> {
    await this.selections.query(
      `INSERT INTO evidence_selection
         (fingerprint, paper_version_id, sha256, extraction_version, selection_version, request,
          excerpts, token_estimate)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
       ON CONFLICT (fingerprint) DO NOTHING`,
      [
        row.fingerprint,
        row.paperVersionId,
        row.sha256,
        row.extractionVersion,
        row.selectionVersion,
        JSON.stringify(row.request),
        JSON.stringify(row.excerpts),
        row.tokenEstimate,
      ],
    );
  }

  /** Bounded storage: extracted text unused for `days` is deleted (selections stay). */
  async pruneExtractions(days: number): Promise<number> {
    const result = await this.extractions
      .createQueryBuilder()
      .delete()
      .where(`last_used_at < now() - make_interval(days => :days)`, { days })
      .execute();
    return result.affected ?? 0;
  }

  /** Read-only counts for the operator overview. */
  async stats(): Promise<{
    documents: Record<string, number>;
    extractions: number;
    extractedChars: number;
    selections: number;
  }> {
    const docs: { status: string; n: string }[] = await this.documents.query(
      `SELECT status, count(*) AS n FROM paper_document GROUP BY status`,
    );
    const [ext]: { n: string; chars: string | null }[] = await this.extractions.query(
      `SELECT count(*) AS n, sum(char_count) AS chars FROM document_extraction`,
    );
    const [sel]: { n: string }[] = await this.selections.query(
      `SELECT count(*) AS n FROM evidence_selection`,
    );
    return {
      documents: Object.fromEntries(docs.map((d) => [d.status, Number(d.n)])),
      extractions: Number(ext.n),
      extractedChars: Number(ext.chars ?? 0),
      selections: Number(sel.n),
    };
  }
}

function toDocument(e: PaperDocumentEntity): PaperDocumentModel {
  return {
    id: e.id,
    paperVersionId: e.paperVersionId,
    status: e.status,
    sourceKind: e.sourceKind,
    sourceUrl: e.sourceUrl,
    finalUrl: e.finalUrl,
    license: e.license,
    contentType: e.contentType,
    sha256: e.sha256,
    sizeBytes: e.sizeBytes,
    errorKind: e.errorKind,
    errorMessage: e.errorMessage,
    attemptCount: e.attemptCount,
    retryAfter: e.retryAfter,
    fetchedAt: e.fetchedAt,
  };
}

function toExtraction(e: DocumentExtractionEntity): DocumentExtractionModel {
  return {
    sha256: e.sha256,
    extractionVersion: e.extractionVersion,
    pageCount: e.pageCount,
    charCount: e.charCount,
    truncated: e.truncated,
    blocks: e.blocks,
  };
}

export { DocumentStatus };
