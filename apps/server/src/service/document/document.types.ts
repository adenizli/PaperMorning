/**
 * Open-access full-text documents: types shared by the fetcher, the local extractors and the
 * Research domain. Document content is untrusted data from third-party servers: it is parsed
 * locally under resource limits and only ever passed on as quoted evidence, never as instructions.
 */

export const DOCUMENT_FETCHER = Symbol('DOCUMENT_FETCHER');

export type DocumentContentType = 'PDF' | 'HTML';

export interface FetchedDocument {
  /** The URL that was requested and the one that finally answered (after vetted redirects). */
  url: string;
  finalUrl: string;
  contentType: DocumentContentType;
  bytes: Buffer;
  sha256: string;
}

export type DocumentFetchErrorKind =
  | 'BLOCKED' // URL or resolved address not allowed (SSRF guard)
  | 'REDIRECTS'
  | 'HTTP'
  | 'CONTENT_TYPE'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'NETWORK';

export class DocumentFetchError extends Error {
  constructor(
    readonly kind: DocumentFetchErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DocumentFetchError';
  }
}

export interface DocumentFetcher {
  fetch(url: string): Promise<FetchedDocument>;
}

/** Section of a scientific paper, detected deterministically from headings. */
export type SectionKind =
  | 'FRONT'
  | 'ABSTRACT'
  | 'INTRODUCTION'
  | 'RELATED'
  | 'METHODS'
  | 'RESULTS'
  | 'DISCUSSION'
  | 'LIMITATIONS'
  | 'CONCLUSION'
  | 'REFERENCES'
  | 'APPENDIX'
  | 'OTHER';

/** One paragraph of extracted text with where it came from. */
export interface DocumentBlock {
  /** 1-based PDF page; null for HTML. */
  page: number | null;
  /** The heading as printed ("4.2 Ablation study"), null before the first heading. */
  heading: string | null;
  kind: SectionKind;
  text: string;
}

export interface ExtractedDocument {
  extractionVersion: string;
  pageCount: number;
  charCount: number;
  /** Limits cut the document short (pages or characters); the rest was never read. */
  truncated: boolean;
  blocks: DocumentBlock[];
}

export class DocumentExtractionError extends Error {
  constructor(
    readonly kind: 'NO_TEXT' | 'NOT_FULL_TEXT' | 'PARSE' | 'TIMEOUT' | 'RESOURCES',
    message: string,
  ) {
    super(message);
    this.name = 'DocumentExtractionError';
  }
}
