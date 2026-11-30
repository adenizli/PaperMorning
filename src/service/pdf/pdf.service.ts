/// <reference lib="dom" />

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { chromium, type Browser } from 'playwright';
import { AppConfig } from '../../config/app.config';
import type { IssueContentModel } from '../../domain/publication/model/issue-content.model';
import { escapeHtml } from '../../common/text/escape-html';
import {
  ISSUE_TEMPLATE_VERSION,
  PrintLayout,
  RenderIssueOptions,
  renderIssueHtml,
} from './issue-html.template';
import { headingTexts, repairOutlineTitles } from './pdf-outline';
import { PdfRenderer, PdfRenderError, PrintLayoutReport } from './pdf-renderer';

/**
 * Readable typography floor of a fixed print slot (body 10pt -> 7.6pt): the issue-print-v5 value kept by v6,
 * never lowered. Content that does not fit at this zoom gets a layout fallback instead.
 */
export const MIN_SLOT_ZOOM = 76;
/** half -> promoted -> flowing: three measuring passes always settle; one spare. */
const MAX_LAYOUT_PASSES = 4;

const footer = (label: string) =>
  `<div style="width:100%;font-size:8px;color:#666;text-align:center;font-family:'Noto Sans','DejaVu Sans',Helvetica,Arial,sans-serif">
${escapeHtml(label)} · <span class="pageNumber"></span> / <span class="totalPages"></span></div>`;

/**
 * Server-side HTML -> PDF with headless Chromium (Playwright). One short-lived browser per render:
 * JavaScript disabled, every network/file request aborted, bounded time and concurrency, and the
 * browser is always closed. No LLM, no research, no external resources.
 */
@Injectable()
export class PdfService implements PdfRenderer, OnModuleInit {
  private readonly logger = new Logger(PdfService.name);
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly config: AppConfig) {}

  onModuleInit(): void {
    this.logger.log(`PDF template ${ISSUE_TEMPLATE_VERSION}; ${describeSandbox(this.config)}`);
  }

  async render(content: IssueContentModel, options: RenderIssueOptions = {}): Promise<Buffer> {
    return (await this.renderWithLayout(content, options)).pdf;
  }

  /**
   * Renders with the deterministic print fallbacks: every fixed slot is fitted down to
   * MIN_SLOT_ZOOM; a half page that still overflows is promoted to its own page, a full page or
   * the cover continues onto further pages; then the document is measured again. Nothing is
   * clipped, hidden or dropped.
   */
  async renderWithLayout(
    content: IssueContentModel,
    options: RenderIssueOptions = {},
  ): Promise<{ pdf: Buffer; layout: PrintLayoutReport }> {
    const size = Buffer.byteLength(JSON.stringify(content));
    if (size > this.config.pdf.maxSnapshotBytes) {
      throw new PdfRenderError(
        `Issue snapshot is ${size} bytes; limit is ${this.config.pdf.maxSnapshotBytes}`,
        false,
      );
    }
    const footerLabel = options.preview
      ? 'QA ÖNİZLEMESİ — yayımlanmış sayı değildir'
      : 'PaperMorning';
    const result = await this.renderLaidOut(
      (layout) => renderIssueHtml(content, { ...options, layout }),
      footerLabel,
    );
    const { layout } = result;
    if (layout.promoted.length || layout.flowing.length) {
      this.logger.log(
        `PDF layout ${layout.template}: promoted=[${layout.promoted.join(',')}] flowing=[${layout.flowing.join(',')}] pages=${layout.pages} passes=${layout.passes}`,
      );
    }
    return result;
  }

  /** Exposed for tests of the isolation guarantees; production callers use render(). */
  async renderHtml(html: string, footerLabel = 'PaperMorning'): Promise<Buffer> {
    return (await this.renderLaidOut(() => html, footerLabel)).pdf;
  }

  private async renderLaidOut(
    htmlFor: (layout: PrintLayout) => string,
    footerLabel: string,
  ): Promise<{ pdf: Buffer; layout: PrintLayoutReport }> {
    await this.acquire();
    const { timeoutMs } = this.config.pdf;
    let browser: Browser | undefined;
    let html = '';
    let timer: NodeJS.Timeout | undefined;

    const work = (async () => {
      browser = await chromium.launch({
        headless: true,
        chromiumSandbox: this.config.pdf.chromiumSandbox,
        executablePath: this.config.pdf.executablePath,
        timeout: timeoutMs,
      });
      const context = await browser.newContext({
        javaScriptEnabled: false,
        offline: true,
        viewport: { width: 672, height: 1000 },
      });
      await context.route('**/*', (route) => route.abort('blockedbyclient'));
      const page = await context.newPage();
      await page.emulateMedia({ media: 'print' });
      const layout: PrintLayout = { promoted: [], flowing: [] };
      let slots: { key: string; kind: string; zoom: number; fits: boolean }[] = [];
      let passes = 0;
      for (;;) {
        html = htmlFor(layout);
        await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
        passes++;
        // The document stays script-disabled. Playwright measures the trusted template's fixed
        // slots after fonts resolve and fits each down to the readable floor, never clipping.
        slots = await page.evaluate(async (minZoom) => {
          await document.fonts.ready;
          return Array.from(document.querySelectorAll<HTMLElement>('.print-slot')).map((slot) => {
            const content = slot.querySelector<HTMLElement>('.slot-content')!;
            const style = getComputedStyle(slot);
            const available =
              slot.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
            let zoom = 100;
            while (content.getBoundingClientRect().height > available && zoom > minZoom) {
              zoom -= 2;
              content.style.zoom = `${zoom}%`;
            }
            return {
              key: slot.dataset.slot ?? 'cover',
              kind: slot.dataset.kind ?? 'full',
              zoom,
              fits: content.getBoundingClientRect().height <= available,
            };
          });
        }, MIN_SLOT_ZOOM);
        const unfit = slots.filter((s) => !s.fits);
        if (unfit.length === 0) break;
        if (passes >= MAX_LAYOUT_PASSES) {
          throw new PdfRenderError(
            `Content cannot fit its print slot: ${unfit.map((s) => s.key).join(', ')}`,
            false,
          );
        }
        // Deterministic fallback: half -> its own page; anything else -> continuation pages.
        for (const slot of unfit) {
          if (slot.kind === 'half') layout.promoted.push(slot.key);
          else layout.flowing.push(slot.key);
        }
      }
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: footer(footerLabel),
        tagged: true,
        outline: true,
      });
      return {
        pdf,
        layout: {
          template: ISSUE_TEMPLATE_VERSION,
          promoted: layout.promoted,
          flowing: layout.flowing,
          slots: slots.map(({ key, kind, zoom }) => ({ key, kind, zoom })),
          passes,
          pages: countPages(pdf),
        },
      };
    })();

    // Cleanup follows the work itself, not the caller: a browser that finishes launching after a
    // timeout is still closed, and the concurrency slot is held until Chromium is really gone.
    const closeBrowser = () =>
      browser?.close().catch((e: Error) => this.logger.warn(`browser close: ${e.message}`));
    void work
      .then(
        () => undefined,
        () => undefined,
      )
      .then(closeBrowser)
      .finally(() => this.release());

    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new PdfRenderError(`PDF rendering exceeded ${timeoutMs} ms`)),
          timeoutMs,
        );
      });
      const { pdf, layout } = await Promise.race([work, timeout]);
      if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new PdfRenderError('Chromium did not return a PDF document');
      }
      const { pdf: repaired, repaired: count } = repairOutlineTitles(pdf, headingTexts(html));
      if (count > 0) this.logger.debug(`Repaired ${count} duplicated bookmark title(s)`);
      return { pdf: repaired, layout };
    } catch (error) {
      if (error instanceof PdfRenderError) {
        await closeBrowser(); // timed out: stop Chromium now if it is already running
        throw error;
      }
      const message = (error as Error).message;
      const hint =
        this.config.pdf.chromiumSandbox && /sandbox/i.test(message)
          ? ` (Chromium sandbox is ON [${this.config.pdf.chromiumSandboxSource}, runtime ${this.config.pdf.runtime}]; inside a container use PDF_CHROMIUM_SANDBOX=auto or false — see README "Chromium sandbox")`
          : '';
      throw new PdfRenderError(`Chromium PDF rendering failed: ${message}${hint}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.config.pdf.maxConcurrency) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(() => (this.active++, resolve())));
  }

  private release(): void {
    this.active--;
    this.waiting.shift()?.();
  }
}

/** Page objects of a PDF (as written by Chromium). */
export function countPages(pdf: Buffer): number {
  return pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g)?.length ?? 0;
}

export function describeSandbox(config: AppConfig): string {
  const { chromiumSandbox, chromiumSandboxSource, runtime } = config.pdf;
  return chromiumSandbox
    ? `Chromium sandbox ON (${chromiumSandboxSource}, runtime ${runtime})`
    : `Chromium sandbox OFF (${chromiumSandboxSource}, runtime ${runtime}): the hardened container/host account is the isolation boundary`;
}
