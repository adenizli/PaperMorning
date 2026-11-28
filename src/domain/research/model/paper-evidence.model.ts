import type {
  DocumentBlock,
  DocumentContentType,
  SectionKind,
} from '../../../service/document/document.types';

export type { SectionKind };

/** Outcome of a full-text retrieval for one paper version (cached; shared by every reader). */
export enum DocumentStatus {
  READY = 'READY',
  /** No legally accessible open-access full text is known. */
  UNAVAILABLE = 'UNAVAILABLE',
  FAILED = 'FAILED',
}

export interface PaperDocumentModel {
  id: string;
  paperVersionId: string;
  status: DocumentStatus;
  /** Where the open-access copy came from: the arXiv record or OpenAlex's best OA location. */
  sourceKind: 'ARXIV' | 'OPENALEX_OA' | null;
  sourceUrl: string | null;
  finalUrl: string | null;
  license: string | null;
  contentType: DocumentContentType | null;
  sha256: string | null;
  sizeBytes: number | null;
  errorKind: string | null;
  errorMessage: string | null;
  attemptCount: number;
  retryAfter: Date | null;
  fetchedAt: Date | null;
}

export interface DocumentExtractionModel {
  sha256: string;
  extractionVersion: string;
  pageCount: number;
  charCount: number;
  truncated: boolean;
  blocks: DocumentBlock[];
}

/** One quoted passage given to the writer, with where it is in the paper. */
export interface EvidenceExcerpt {
  /** "E1", "E2", ... in document order. */
  ref: string;
  /** Heading as printed ("4.2 Ablation study"), when known. */
  section: string | null;
  sectionKind: SectionKind;
  /** 1-based PDF page; null for HTML. */
  page: number | null;
  text: string;
  /** Conservative token estimate (see estimateTokens). */
  tokens: number;
}

/** What the writer needs from the full text (decided deterministically by Publication). */
export interface EvidenceRequest {
  /** Sections to prefer, most wanted first (e.g. METHODS for a thin method description). */
  focus: SectionKind[];
  /** Terms the passages should be about (method words, finding words, numbers). */
  terms: string[];
  maxTokens: number;
}

/**
 * Selected passages of one paper's open-access full text. This is PARTIAL inspection: it never
 * makes an article FULL_TEXT, and absence from these passages is not absence from the paper.
 */
export interface EvidencePack {
  /** Identity of exactly these excerpts: document hash + extraction + selection version + request. */
  fingerprint: string;
  paperVersionId: string;
  documentSha256: string;
  extractionVersion: string;
  selectionVersion: string;
  sourceUrl: string;
  contentType: DocumentContentType;
  /** The document was cut by the page/character limits before selection. */
  documentTruncated: boolean;
  excerpts: EvidenceExcerpt[];
  /** Estimated tokens these passages add to the prompt (text, labels, header): <= the cap. */
  tokens: number;
}

export type EvidenceResult =
  | { status: 'ATTACHED'; pack: EvidencePack }
  | {
      status: 'UNAVAILABLE' | 'FAILED' | 'EMPTY' | 'DEFERRED';
      reason: string;
    };
