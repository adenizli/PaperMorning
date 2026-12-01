import {
  htmlParagraphsFor,
  looksLikeFullText,
  pdfParagraphs,
  structureParagraphs,
} from './document-structure';
import { DocumentContentType, DocumentExtractionError, ExtractedDocument } from './document.types';
import { extractPdfText, PdfTextLimits } from './pdf-text';

/**
 * Bump when the text a document yields can change (parser, structure or cleaning rules): the
 * version is part of the extraction cache key, so older extractions are not reused.
 */
export const EXTRACTION_VERSION = 'extract-v1';

export interface ExtractionLimits extends PdfTextLimits {
  /** Characters of body text kept per document (the rest is never read). */
  maxChars: number;
}

/** Local text extraction (no network, no LLM). Throws DocumentExtractionError. */
export async function extractDocument(
  contentType: DocumentContentType,
  bytes: Buffer,
  limits: ExtractionLimits,
): Promise<ExtractedDocument> {
  let pageCount = 0;
  let paragraphs;
  let pagesCut = false;
  if (contentType === 'PDF') {
    const text = await extractPdfText(bytes, limits);
    pageCount = text.pageCount;
    pagesCut = text.pageCount > limits.maxPages;
    paragraphs = pdfParagraphs(text.pages);
  } else {
    paragraphs = htmlParagraphsFor(bytes);
  }
  if (paragraphs.length === 0) {
    throw new DocumentExtractionError(
      'NO_TEXT',
      contentType === 'PDF'
        ? 'The PDF has no text layer (scanned documents need OCR, which is not done)'
        : 'The page has no text',
    );
  }
  const { blocks, charCount, truncated } = structureParagraphs(paragraphs, limits.maxChars);
  if (!looksLikeFullText(blocks, charCount)) {
    throw new DocumentExtractionError(
      'NOT_FULL_TEXT',
      `No recognisable paper sections (${charCount} characters); treated as unavailable`,
    );
  }
  return {
    extractionVersion: EXTRACTION_VERSION,
    pageCount,
    charCount,
    truncated: truncated || pagesCut,
    blocks,
  };
}
