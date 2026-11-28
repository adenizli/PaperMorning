import { Inject, Injectable, Logger } from '@nestjs/common';
import { PublicationStatus } from '../../../common/enum/research.enum';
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
import { PaperVersionRepositoryService } from '../repository/paper-version-repository.service';
import {
  documentMatchesAbstract,
  EVIDENCE_SELECTION_VERSION,
  evidenceTokens,
  selectEvidence,
} from './evidence-selection';

/** An arXiv record id with its exact revision: "2611.00001v2", "hep-th/9901001v1". */
const ARXIV_REVISION = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(v\d{1,3})$/i;

/** OpenAlex location versions that are the same kind of text as the analysed version. */
const SAME_VERSION_KIND: Record<PublicationStatus, string[]> = {
  [PublicationStatus.PEER_REVIEWED]: ['publishedVersion', 'acceptedVersion'],
  [PublicationStatus.PREPRINT]: ['submittedVersion'],
  [PublicationStatus.UNKNOWN]: [],
};

interface ResolvedSource {
  sourceKind: 'ARXIV' | 'OPENALEX_OA';
  sourceUrl: string;
  url: string;
  license: string | null;
  /** Set when the copy is not pinned to the analysed revision: it must carry this abstract. */
  abstract: string | null;
}
interface Unresolved {
  kind: 'NO_OPEN_ACCESS' | 'VERSION_UNVERIFIED' | 'VERSION_MISMATCH';
  unavailable: string;
}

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

    const resolved = await this.resolveSource(paperVersionId);
    if ('unavailable' in resolved) {
      await this.record(paperVersionId, {
        status: DocumentStatus.UNAVAILABLE,
        errorKind: resolved.kind,
        errorMessage: resolved.unavailable,
      });
      return {
        ok: false,
        status: 'UNAVAILABLE',
        reason: `${resolved.kind}: ${resolved.unavailable}`,
      };
    }
    const { abstract, ...source } = resolved;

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
    // A copy not pinned to the analysed revision must carry the analysed abstract.
    if (abstract !== null && !documentMatchesAbstract(extraction.blocks, abstract)) {
      const message = 'The open-access copy does not carry the analysed abstract';
      await this.record(paperVersionId, {
        status: DocumentStatus.UNAVAILABLE,
        ...source,
        finalUrl: fetched.finalUrl,
        contentType: fetched.contentType,
        sha256: fetched.sha256,
        sizeBytes: fetched.bytes.length,
        errorKind: 'IDENTITY_MISMATCH',
        errorMessage: message,
      });
      return { ok: false, status: 'UNAVAILABLE', reason: `IDENTITY_MISMATCH: ${message}` };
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

  /**
   * The open-access copy of EXACTLY the analysed version, or nothing (abstract-only coverage):
   * - an arXiv record: that record's own revision ("2611.00001v2"); an arXiv record that names no
   *   revision is not used (the latest revision may not be the analysed one);
   * - an OpenAlex record: only that record's own best open-access location, and only when the
   *   location is the same kind of version (peer-reviewed <-> published/accepted manuscript,
   *   preprint <-> submitted version). An arXiv preprint is never used for a peer-reviewed
   *   version. Such locations are not pinned to a revision, so the document must also carry the
   *   analysed abstract (checked after extraction).
   */
  private async resolveSource(paperVersionId: string): Promise<ResolvedSource | Unresolved> {
    const version = await this.versions.findById(paperVersionId);
    if (!version) return { kind: 'NO_OPEN_ACCESS', unavailable: 'Paper version not found' };
    if (version.source === 'ARXIV') {
      const exact = ARXIV_REVISION.exec(version.sourceRecordId);
      if (!exact) {
        return {
          kind: 'VERSION_UNVERIFIED',
          unavailable: `arXiv record ${version.sourceRecordId} names no exact revision`,
        };
      }
      // export.arxiv.org is arXiv's host for programmatic access.
      const url = `https://export.arxiv.org/pdf/${exact[1]}${exact[2]}`;
      return { sourceKind: 'ARXIV', sourceUrl: url, url, license: null, abstract: null };
    }
    let location;
    try {
      location = await this.sources.openAccessLocation(version.sourceRecordId);
    } catch (error) {
      return {
        kind: 'NO_OPEN_ACCESS',
        unavailable: `Open-access lookup failed: ${(error as Error).message}`,
      };
    }
    if (!location) {
      return { kind: 'NO_OPEN_ACCESS', unavailable: 'No open-access full text is known' };
    }
    const accepted = SAME_VERSION_KIND[version.publicationStatus];
    if (!location.version || !accepted.includes(location.version)) {
      return {
        kind: 'VERSION_MISMATCH',
        unavailable: `Open-access copy is a ${location.version ?? 'unspecified'} version; the analysed version is ${version.publicationStatus}`,
      };
    }
    if (!version.abstract) {
      return { kind: 'VERSION_UNVERIFIED', unavailable: 'No abstract to verify the copy against' };
    }
    return {
      sourceKind: 'OPENALEX_OA',
      sourceUrl: location.pdfUrl,
      url: location.pdfUrl,
      license: location.license,
      abstract: version.abstract,
    };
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
