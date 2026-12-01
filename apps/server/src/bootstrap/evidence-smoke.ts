import { AppConfig } from '../config/app.config';
import { estimateTokens, EVIDENCE_SELECTION_VERSION } from '../domain/research';
import { selectEvidence } from '../domain/research/service/evidence-selection';
import { extractDocument, EXTRACTION_VERSION } from '../service/document/document-extractor';
import { syntheticPaperPdf } from '../service/document/synthetic-pdf';
import type { CliResult } from './cli-outcome';

/**
 * No database, no network, no Claude: proves this environment (e.g. the production image) can
 * parse a PDF with pdf.js in the isolated worker and select passages from it.
 */
export async function runEvidenceSmoke(config: AppConfig): Promise<CliResult> {
  const started = Date.now();
  try {
    const pdf = syntheticPaperPdf();
    const doc = await extractDocument('PDF', pdf, {
      maxPages: config.evidence.maxPages,
      maxChars: config.evidence.maxChars,
      timeoutMs: config.evidence.extractionTimeoutMs,
      maxHeapMb: config.evidence.extractionHeapMb,
    });
    const excerpts = selectEvidence(doc.blocks, {
      focus: ['RESULTS', 'METHODS'],
      terms: ['compute', 'baseline', 'tasks', 'trials'],
      maxTokens: 400,
    });
    return {
      outcome: excerpts.length > 0 ? 'OK' : 'FAILED',
      extractionVersion: EXTRACTION_VERSION,
      selectionVersion: EVIDENCE_SELECTION_VERSION,
      pages: doc.pageCount,
      sections: [...new Set(doc.blocks.map((b) => b.kind))],
      excerpts: excerpts.map((e) => ({
        ref: e.ref,
        section: e.section,
        page: e.page,
        tokens: e.tokens,
      })),
      excerptTokens: excerpts.reduce((sum, e) => sum + e.tokens, 0),
      documentTokens: estimateTokens(doc.blocks.map((b) => b.text).join('\n')),
      durationMs: Date.now() - started,
      network: false,
      llmCalls: 0,
    };
  } catch (error) {
    return { outcome: 'FAILED', error: (error as Error).message, durationMs: Date.now() - started };
  }
}
