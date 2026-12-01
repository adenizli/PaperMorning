import type { IssueContentModel } from '../../domain/publication/model/issue-content.model';
import type { RenderIssueOptions } from './issue-html.template';

export const PDF_RENDERER = Symbol('PDF_RENDERER');

/**
 * Renders the frozen, validated issue snapshot (the same object the web API serves) into real
 * PDF bytes. Deterministic: no LLM, no research, no network.
 */
export interface PdfRenderer {
  render(content: IssueContentModel, options?: RenderIssueOptions): Promise<Buffer>;
  /** The same render, plus how the print fallbacks laid it out (real renderer only). */
  renderWithLayout?(
    content: IssueContentModel,
    options?: RenderIssueOptions,
  ): Promise<{ pdf: Buffer; layout: PrintLayoutReport }>;
}

/** How the renderer laid out one issue (logged, returned to QA tools and recovery plans). */
export interface PrintLayoutReport {
  template: string;
  /** Half-page articles placed alone on a full-height page. */
  promoted: string[];
  /** Pages ('cover' or article keys) continued onto further pages. */
  flowing: string[];
  /** Final zoom (%) of every fixed slot. */
  slots: { key: string; kind: string; zoom: number }[];
  passes: number;
  pages: number;
}

export class PdfRenderError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'PdfRenderError';
  }
}
