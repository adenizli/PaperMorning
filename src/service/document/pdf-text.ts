import { pathToFileURL } from 'url';
import { Worker } from 'worker_threads';
import { DocumentExtractionError } from './document.types';

/** One positioned text run as pdf.js reports it (content-stream order). */
export interface PdfTextItem {
  s: string;
  x: number;
  y: number;
  /** Font size (glyph height in user space) and advance width. */
  h: number;
  w: number;
  eol: boolean;
}

export interface PdfPageText {
  page: number;
  items: PdfTextItem[];
}

export interface PdfTextLimits {
  maxPages: number;
  timeoutMs: number;
  maxHeapMb: number;
}

/**
 * Runs pdf.js in a separate worker thread with its own heap limit and a hard deadline, so a
 * hostile or broken PDF can at worst kill that worker, never the server. No eval, no font
 * loading, no rendering, no network: only the text layer of the first `maxPages` pages.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads');
(async () => {
  const pdfjs = await import(workerData.lib);
  const task = pdfjs.getDocument({
    data: workerData.bytes,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  const pageCount = doc.numPages;
  const pages = [];
  for (let n = 1; n <= Math.min(pageCount, workerData.maxPages); n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent({ includeMarkedContent: false });
    pages.push({
      page: n,
      items: content.items
        .filter((it) => typeof it.str === 'string')
        .map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], h: Math.abs(it.height || it.transform[3] || 0), w: Math.abs(it.width || 0), eol: Boolean(it.hasEOL) })),
    });
    page.cleanup();
  }
  await doc.destroy();
  parentPort.postMessage({ ok: true, pageCount, pages });
})().catch((error) => parentPort.postMessage({ ok: false, error: String((error && error.message) || error).slice(0, 300) }));
`;

let pdfjsUrl: string | undefined;
function pdfjsLibrary(): string {
  pdfjsUrl ??= pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href;
  return pdfjsUrl;
}

export async function extractPdfText(
  bytes: Buffer,
  limits: PdfTextLimits,
): Promise<{ pageCount: number; pages: PdfPageText[] }> {
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    // A copy: pdf.js may detach the buffer it is given.
    workerData: { bytes: new Uint8Array(bytes), lib: pdfjsLibrary(), maxPages: limits.maxPages },
    resourceLimits: {
      maxOldGenerationSizeMb: limits.maxHeapMb,
      maxYoungGenerationSizeMb: Math.min(64, Math.max(16, Math.floor(limits.maxHeapMb / 8))),
    },
    stdout: true,
    stderr: true,
  });
  // pdf.js warnings are not ours to print; the worker's output is drained and dropped.
  worker.stdout.resume();
  worker.stderr.resume();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      action();
    };
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(
            new DocumentExtractionError('TIMEOUT', `PDF parsing exceeded ${limits.timeoutMs} ms`),
          ),
        ),
      limits.timeoutMs,
    );
    worker.on(
      'message',
      (
        message:
          { ok: true; pageCount: number; pages: PdfPageText[] } | { ok: false; error: string },
      ) =>
        finish(() =>
          message.ok
            ? resolve({ pageCount: message.pageCount, pages: message.pages })
            : reject(
                new DocumentExtractionError('PARSE', `PDF could not be parsed: ${message.error}`),
              ),
        ),
    );
    worker.on('error', (error) =>
      finish(() =>
        reject(
          new DocumentExtractionError(
            /memory|heap/i.test(error.message) ? 'RESOURCES' : 'PARSE',
            `PDF worker failed: ${error.message.slice(0, 300)}`,
          ),
        ),
      ),
    );
    worker.on('exit', (code) =>
      finish(() =>
        reject(new DocumentExtractionError('RESOURCES', `PDF worker exited with code ${code}`)),
      ),
    );
  });
}
