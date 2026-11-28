import { Inject, Injectable, Logger } from '@nestjs/common';
import { fingerprint } from '../../../common/text/fingerprint';
import { AppConfig } from '../../../config/app.config';
import { AcademicSourceService } from '../../../service/academic-source/academic-source.service';
import { extractDocument, EXTRACTION_VERSION } from '../../../service/document/document-extractor';
import {
  DOCUMENT_FETCHER,
  DocumentExtractionError,
  DocumentFetcher,
  DocumentFetchError,
} from '../../../service/document/document.types';
import type { ResearchPaperView } from '../model/research-paper-view.model';
import {
  DocumentExtractionModel,
  DocumentStatus,
  EvidencePack,
  EvidenceRequest,
  EvidenceResult,
  PaperDocumentModel,
} from '../model/paper-evidence.model';
import { PaperEvidenceRepositoryService } from '../repository/paper-evidence-repository.service';
import { PaperRepositoryService } from '../repository/paper-repository.service';
import { PaperVersionRepositoryService } from '../repository/paper-version-repository.service';
import { EVIDENCE_SELECTION_VERSION, evidenceTokens, selectEvidence } from './evidence-selection';

const ARXIV_ID = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})$/i;

type Located =
  | { ok: true; doc: PaperDocumentModel; extraction: DocumentExtractionModel }
  | { ok: false; status: 'UNAVAILABLE' | 'FAILED'; reason: string };

/**
 * Selected open-access full-text evidence for one analysed paper version. Three independent,
 * shared caches: the retrieval outcome per paper version (hash, source, failures with a retry
 * time), the extracted text per (document hash, extraction version), and the selected excerpts
 * per evidence fingerprint. Nothing here calls Claude; any failure falls back to the abstract.
 */
@Injectable()
export class PaperEvidenceService {
  private readonly logger = new Logger(PaperEvidenceService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly repo: PaperEvidenceRepositoryService,
    private readonly versions: PaperVersionRepositoryService,
    private readonly papers: PaperRepositoryService,
    private readonly sources: AcademicSourceService,
    @Inject(DOCUMENT_FETCHER) private readonly fetcher: DocumentFetcher,
  ) {}

  isEnabled(): boolean {
    return this.config.evidence.enabled;
  }

  /** Identity of the excerpts a request would select from a document (cache + article key). */
  static fingerprintFor(
    paperVersionId: string,
    sha256: string,
    extractionVersion: string,
    request: EvidenceRequest,
  ): string {
    return fingerprint({
      paperVersionId,
      sha256,
      extractionVersion,
      selectionVersion: EVIDENCE_SELECTION_VERSION,
      focus: request.focus,
      terms: [...new Set(request.terms.map((t) => t.toLowerCase()))].sort(),
      maxTokens: request.maxTokens,
    });
  }

  /**
   * `force` is for the operator's explicit `evidence:inspect --fetch` (acceptance checks before
   * EVIDENCE_RETRIEVAL_ENABLED is turned on); publication never forces.
   */
  async getEvidence(
    view: ResearchPaperView,
    request: EvidenceRequest,
    options: { force?: boolean } = {},
  ): Promise<EvidenceResult> {
    if (!this.isEnabled() && !options.force) {
      return { status: 'DEFERRED', reason: 'Evidence retrieval is disabled' };
    }
    const located = await this.locate(view.paperVersionId);
    if (!located.ok) return { status: located.status, reason: located.reason };
    const { doc, extraction } = located;
    const key = PaperEvidenceService.fingerprintFor(
      view.paperVersionId,
      extraction.sha256,
      extraction.extractionVersion,
      request,
    );
    let selected = await this.repo.findSelection(key);
    if (!selected) {
      const excerpts = selectEvidence(extraction.blocks, request);
      if (excerpts.length === 0) {
        return { status: 'EMPTY', reason: 'No passage of the full text matched the evidence gap' };
      }
      selected = { excerpts, tokenEstimate: evidenceTokens(excerpts) };
      await this.repo.saveSelection({
        fingerprint: key,
        paperVersionId: view.paperVersionId,
        sha256: extraction.sha256,
        extractionVersion: extraction.extractionVersion,
        selectionVersion: EVIDENCE_SELECTION_VERSION,
        request,
        ...selected,
      });
    }
    const pack: EvidencePack = {
      fingerprint: key,
      paperVersionId: view.paperVersionId,
      documentSha256: extraction.sha256,
      extractionVersion: extraction.extractionVersion,
      selectionVersion: EVIDENCE_SELECTION_VERSION,
      sourceUrl: doc.finalUrl ?? doc.sourceUrl ?? '',
      contentType: doc.contentType ?? 'PDF',
      documentTruncated: extraction.truncated,
      excerpts: selected.excerpts,
      tokens: selected.tokenEstimate,
    };
    return { status: 'ATTACHED', pack };
  }

  /** Read-only view for operators: what is cached for a paper version (no network). */
  async describe(paperVersionId: string): Promise<{
    document: PaperDocumentModel | null;
    extraction:
      (Omit<DocumentExtractionModel, 'blocks'> & { blocks: number; sections: string[] }) | null;
  }> {
    const document = await this.repo.findDocument(paperVersionId);
    const extraction = document?.sha256
      ? await this.repo.findExtraction(document.sha256, EXTRACTION_VERSION)
      : null;
    return {
      document,
      extraction: extraction && {
        sha256: extraction.sha256,
        extractionVersion: extraction.extractionVersion,
        pageCount: extraction.pageCount,
        charCount: extraction.charCount,
        truncated: extraction.truncated,
        blocks: extraction.blocks.length,
        sections: [...new Set(extraction.blocks.map((b) => b.kind))],
      },
    };
  }

  stats() {
    return this.repo.stats();
  }

  /** Cached document + extraction, or one retrieval attempt (respecting the retry time). */
  private async locate(paperVersionId: string): Promise<Located> {
    const known = await this.repo.findDocument(paperVersionId);
    if (known?.status === DocumentStatus.READY && known.sha256) {
      const extraction = await this.repo.findExtraction(known.sha256, EXTRACTION_VERSION);
      if (extraction) return { ok: true, doc: known, extraction };
      // Extraction pruned or made by an older extractor: fetch again below.
    } else if (known && known.retryAfter && known.retryAfter > new Date()) {
      return {
        ok: false,
        status: known.status === DocumentStatus.UNAVAILABLE ? 'UNAVAILABLE' : 'FAILED',
        reason: `${known.errorKind ?? known.status}: ${known.errorMessage ?? 'cached outcome'} (cached until ${known.retryAfter.toISOString()})`,
      };
    }

    const source = await this.resolveSource(paperVersionId);
    if ('unavailable' in source) {
      await this.record(paperVersionId, {
        status: DocumentStatus.UNAVAILABLE,
        errorKind: 'NO_OPEN_ACCESS',
        errorMessage: source.unavailable,
      });
      return { ok: false, status: 'UNAVAILABLE', reason: source.unavailable };
    }

    let fetched;
    try {
      fetched = await this.fetcher.fetch(source.url);
    } catch (error) {
      const kind = error instanceof DocumentFetchError ? error.kind : 'NETWORK';
      const message = (error as Error).message;
      this.logger.warn(`Full text of ${paperVersionId} not retrieved: ${kind}: ${message}`);
      await this.record(paperVersionId, {
        status: DocumentStatus.FAILED,
        ...source,
        errorKind: kind,
        errorMessage: message,
      });
      return { ok: false, status: 'FAILED', reason: `${kind}: ${message}` };
    }

    let extraction = await this.repo.findExtraction(fetched.sha256, EXTRACTION_VERSION);
    if (!extraction) {
      try {
        const extracted = await extractDocument(fetched.contentType, fetched.bytes, {
          maxPages: this.config.evidence.maxPages,
          maxChars: this.config.evidence.maxChars,
          timeoutMs: this.config.evidence.extractionTimeoutMs,
          maxHeapMb: this.config.evidence.extractionHeapMb,
        });
        extraction = { sha256: fetched.sha256, ...extracted };
        await this.repo.saveExtraction(extraction);
        const pruned = await this.repo.pruneExtractions(this.config.evidence.retentionDays);
        if (pruned > 0) this.logger.log(`Pruned ${pruned} unused document extraction(s)`);
      } catch (error) {
        const kind = error instanceof DocumentExtractionError ? error.kind : 'PARSE';
        const message = (error as Error).message;
        const unusable = kind === 'NO_TEXT' || kind === 'NOT_FULL_TEXT';
        this.logger.warn(`Full text of ${paperVersionId} not extracted: ${kind}: ${message}`);
        await this.record(paperVersionId, {
          status: unusable ? DocumentStatus.UNAVAILABLE : DocumentStatus.FAILED,
          ...source,
          finalUrl: fetched.finalUrl,
          contentType: fetched.contentType,
          sha256: fetched.sha256,
          sizeBytes: fetched.bytes.length,
          errorKind: kind,
          errorMessage: message,
        });
        return {
          ok: false,
          status: unusable ? 'UNAVAILABLE' : 'FAILED',
          reason: `${kind}: ${message}`,
        };
      }
    }
    const doc = await this.record(paperVersionId, {
      status: DocumentStatus.READY,
      ...source,
      finalUrl: fetched.finalUrl,
      contentType: fetched.contentType,
      sha256: fetched.sha256,
      sizeBytes: fetched.bytes.length,
    });
    return { ok: true, doc, extraction };
  }

  /** arXiv copy of the exact version when there is one, else OpenAlex's open-access location. */
  private async resolveSource(paperVersionId: string): Promise<
    | {
        sourceKind: 'ARXIV' | 'OPENALEX_OA';
        sourceUrl: string;
        url: string;
        license: string | null;
      }
    | { unavailable: string }
  > {
    const version = await this.versions.findById(paperVersionId);
    if (!version) return { unavailable: 'Paper version not found' };
    const [paper] = await this.papers.findByIds([version.paperId]);
    if (paper?.arxivId && ARXIV_ID.test(paper.arxivId)) {
      const label =
        version.source === 'ARXIV' && /^v\d{1,3}$/.test(version.versionLabel ?? '')
          ? version.versionLabel!
          : '';
      // export.arxiv.org is arXiv's host for programmatic access.
      const url = `https://export.arxiv.org/pdf/${paper.arxivId}${label}`;
      return { sourceKind: 'ARXIV', sourceUrl: url, url, license: null };
    }
    if (paper?.openAlexId) {
      try {
        const location = await this.sources.openAccessLocation(paper.openAlexId);
        if (location) {
          return {
            sourceKind: 'OPENALEX_OA',
            sourceUrl: location.pdfUrl,
            url: location.pdfUrl,
            license: location.license,
          };
        }
      } catch (error) {
        return { unavailable: `Open-access lookup failed: ${(error as Error).message}` };
      }
    }
    return { unavailable: 'No open-access full text is known for this paper' };
  }

  private record(
    paperVersionId: string,
    outcome: Partial<Omit<PaperDocumentModel, 'id' | 'paperVersionId' | 'attemptCount'>> & {
      status: DocumentStatus;
    },
  ): Promise<PaperDocumentModel> {
    const failed = outcome.status !== DocumentStatus.READY;
    const retryHours =
      this.config.evidence.retryAfterHours *
      (outcome.status === DocumentStatus.UNAVAILABLE ? 7 : 1);
    return this.repo.recordDocument(paperVersionId, {
      status: outcome.status,
      sourceKind: outcome.sourceKind ?? null,
      sourceUrl: outcome.sourceUrl ?? null,
      finalUrl: outcome.finalUrl ?? null,
      license: outcome.license ?? null,
      contentType: outcome.contentType ?? null,
      sha256: outcome.sha256 ?? null,
      sizeBytes: outcome.sizeBytes ?? null,
      errorKind: failed ? (outcome.errorKind ?? null) : null,
      errorMessage: failed ? (outcome.errorMessage ?? null) : null,
      retryAfter: failed ? new Date(Date.now() + retryHours * 3_600_000) : null,
      fetchedAt: outcome.sha256 ? new Date() : null,
    });
  }
}
