import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type {
  IssueArticle,
  IssueContentModel,
} from '../../../src/domain/publication/model/issue-content.model';
import { MIN_SLOT_ZOOM, PdfService } from '../../../src/service/pdf/pdf.service';
import type { PrintLayoutReport } from '../../../src/service/pdf/pdf-renderer';
import {
  LONG_SOURCE_TITLE,
  renderRegressionSnapshot,
} from '../../fixtures/render-regression.fixture';
import { inspectPdf, PdfInspection } from '../../support/pdf-text';
import { testConfig } from '../../support/test-config';

jest.setTimeout(240_000);

/**
 * Text compared without any whitespace: a line wrap may fall at a space or after a hyphen
 * ("İnsan-" / "robot"), and where it falls depends on the platform's fonts.
 */
const squash = (text: string) => text.replace(/\s+/g, '');
/** Page text without its footer (a paragraph split across pages reads continuously). */
const body = (page: string) => squash(page.replace(/PaperMorning\s*·\s*\d+\s*\/\s*\d+/g, ' '));
/** Every substantive text of an article and of the report (never source metadata). */
function substantive(content: IssueContentModel): string[] {
  const article = (a: IssueArticle) => [
    a.headline,
    a.dek,
    a.whyItMatters,
    ...(a.body ? [a.body.context, a.body.contribution, a.body.findings, a.body.limitations] : []),
    ...(a.notReported ?? []),
    ...a.glossary.flatMap((g) => [g.term, g.explanation]),
  ];
  const o = content.outlook;
  return [
    ...content.articles.flatMap(article),
    o.synthesis.statement,
    ...o.evidence.map((c) => c.statement),
    ...o.inferences.map((c) => c.statement),
    ...(o.contrasts ?? []).map((c) => c.statement),
    ...o.development.uncertainties,
    ...o.development.falsifiers,
    o.nextStep.action,
  ]
    .filter((t): t is string => Boolean(t))
    .flatMap((t) => t.split(/\n+/))
    .map(squash)
    .filter(Boolean);
}

/**
 * issue-print-v6 on real Chromium: the 2026-11-29 overflow (production-shaped synthetic
 * snapshot), bounded source metadata, and the deterministic fallbacks (half page promoted, full
 * page / cover / report continued) with nothing clipped, dropped or duplicated. Set
 * PM_PRINT_QA_DIR to keep each PDF and per-page PNGs for visual inspection.
 */
describe('print fallbacks (real Chromium, issue-print-v6)', () => {
  const service = new PdfService(testConfig());
  const qaDir = process.env.PM_PRINT_QA_DIR;

  async function render(
    name: string,
    content: IssueContentModel,
  ): Promise<{ doc: PdfInspection; layout: PrintLayoutReport; text: string }> {
    const before = JSON.stringify(content);
    const { pdf, layout } = await service.renderWithLayout(content);
    expect(JSON.stringify(content)).toBe(before); // the snapshot is never modified
    let pngDir: string | undefined;
    if (qaDir) {
      pngDir = join(qaDir, name);
      mkdirSync(pngDir, { recursive: true });
      writeFileSync(join(qaDir, `${name}.pdf`), pdf);
    }
    const doc = inspectPdf(pdf, { pngDir });
    expect(layout.pages).toBe(doc.pages);
    // No empty page: every page carries more than its footer.
    const empty = doc.pageTexts
      .map((page, i) => ({ page: i + 1, chars: body(page).length }))
      .filter((p) => p.chars <= 40);
    expect(empty).toEqual([]);
    // Nothing substantive clipped or dropped, nothing duplicated by the fallback.
    const text = doc.pageTexts.map(body).join('');
    // Whole, or, for an item beside a parallel column at a page break, in exactly two pieces:
    // either way nothing is clipped or dropped.
    const inTwoPieces = (t: string) => {
      for (let k = 5; k <= t.length - 5; k++) {
        if (text.includes(t.slice(0, k)) && text.includes(t.slice(k))) return true;
      }
      return false;
    };
    const missing = substantive(content)
      .filter((t) => !text.includes(t) && !inTwoPieces(t))
      .map((t) => {
        const at = text.indexOf(t.slice(0, 16));
        return {
          expected: t.slice(0, 120),
          extractedNear: at < 0 ? null : text.slice(at, at + 400),
        };
      });
    expect(missing).toEqual([]);
    for (const slot of layout.slots) expect(slot.zoom).toBeGreaterThanOrEqual(MIN_SLOT_ZOOM);
    return { doc, layout, text };
  }
  const pageOf = (doc: PdfInspection, needle: string) =>
    doc.pageTexts.findIndex((t) => body(t).includes(squash(needle))) + 1;
  /** First page of an article: its own lede (the cover lists headlines and teasers only). */
  const articlePage = (doc: PdfInspection, a: IssueArticle) => pageOf(doc, a.dek);

  it('2026-11-29 overflow: the bounded source card restores the normal layout', async () => {
    const content = renderRegressionSnapshot();
    expect(content.articles[1].source.title).toHaveLength(4733);
    const { doc, layout } = await render('production-shaped', content);
    expect(layout).toMatchObject({ template: 'issue-print-v6', promoted: [], flowing: [] });
    // One A4 per full page, the two half pages paired, then the report.
    const [a1, a2, a3, a4] = content.articles;
    expect([a1, a2, a3, a4].map((a) => articlePage(doc, a))).toEqual([2, 3, 4, 4]);
    expect(pageOf(doc, 'Büyük resim:')).toBe(5);
    expect(pageOf(doc, 'Somut ilk adım')).toBe(doc.pages);
    // The title is abbreviated (marked), the source page link stays complete.
    const page3 = body(doc.pageTexts[2]);
    expect(page3).toContain(squash(LONG_SOURCE_TITLE.slice(0, 120)));
    expect(page3).not.toContain(squash(LONG_SOURCE_TITLE.slice(-200)));
    expect(page3).toContain(squash('Kaynak bilgileri baskı için kısaltıldı'));
    expect(doc.links[2]).toContain('https://doi.org/10.5281/zenodo.24612476');
    // Every reference of every article is a working link on its page.
    for (const [i, a] of content.articles.entries()) {
      for (const r of a.source.references) expect(doc.links[[1, 2, 3, 3][i]]).toContain(r.url);
    }
  });

  it('long URLs, author lists, venues and section lists are bounded; links stay complete', async () => {
    const content = renderRegressionSnapshot();
    const a4 = content.articles[3];
    const longUrl = `https://example.org/${'cok-uzun-yol/'.repeat(25)}makale?id=${'x'.repeat(80)}`;
    a4.source.references = [{ kind: 'LANDING', label: 'Kaynak sayfası '.repeat(10), url: longUrl }];
    a4.source.authors = Array.from(
      { length: 40 },
      (_, i) => `Yazar${i} ${'Uzunsoyadlıoğlu'.repeat(6)}`,
    );
    a4.source.venue = 'Uluslararası Robotik ve Özerk Sistemler Konferansı Bildirileri '.repeat(8);
    const { doc, layout } = await render('long-metadata', content);
    expect(layout.promoted).toEqual([]);
    const page = body(doc.pageTexts[3]);
    expect(page).toContain(squash('ve 34 yazar daha'));
    expect(page).not.toContain(squash(a4.source.venue).slice(0, 300));
    expect(doc.links.flat()).toContain(longUrl);
  });

  it('an overflowing half page is promoted to its own page; order is kept', async () => {
    const content = renderRegressionSnapshot();
    const a3 = content.articles[2];
    a3.body!.findings = `${a3.body!.findings}\n${a3.body!.findings.replace(/\./g, '!')}`;
    const { doc, layout } = await render('half-promoted', content);
    expect(layout).toMatchObject({ promoted: ['a3'], flowing: [] });
    const [, , p3, p4] = content.articles.map((a) => articlePage(doc, a));
    expect([p3, p4]).toEqual([4, 5]);
    expect(pageOf(doc, a3.body!.limitations)).toBe(4);
  });

  it('an overflowing full page continues onto further pages without loss or duplication', async () => {
    const content = renderRegressionSnapshot();
    const a2 = content.articles[1];
    const paragraphs = Array.from(
      { length: 14 },
      (_, i) => `Paragraf ${i + 1}: ${a2.body!.findings.slice(0, 420)}`,
    );
    a2.body!.contribution = paragraphs.join('\n');
    const { doc, layout, text } = await render('full-continued', content);
    expect(layout).toMatchObject({ promoted: [], flowing: ['a2'] });
    const start = articlePage(doc, a2);
    const end = pageOf(doc, a2.body!.limitations);
    expect(start).toBe(3);
    expect(end).toBeGreaterThan(start);
    for (let i = 1; i <= 14; i++) {
      expect(text.split(squash(`Paragraf ${i}:`))).toHaveLength(2); // exactly once
    }
    // The next article starts on a fresh page after the continuation; headings are never orphans.
    expect(articlePage(doc, content.articles[2])).toBe(end + 1);
    // The boxes after the body follow it within the continuation, in order.
    const why = pageOf(doc, a2.whyItMatters);
    expect(why).toBeGreaterThanOrEqual(start);
    expect(why).toBeLessThanOrEqual(end);
  });

  it('a long Ufuk Raporu keeps its structure across pages and ends with the next step', async () => {
    const content = renderRegressionSnapshot();
    const o = content.outlook;
    o.evidence = Array.from({ length: 14 }, (_, i) => ({
      statement: `Bulgu ${i + 1}: ${o.synthesis.statement.slice(0, 300)}`,
      paperKeys: ['P1'],
    }));
    o.development.uncertainties = Array.from(
      { length: 10 },
      (_, i) => `Belirsizlik ${i + 1}: ${o.development.direction}`,
    );
    const { doc, text } = await render('long-outlook', content);
    for (let i = 1; i <= 14; i++) expect(text.split(squash(`Bulgu ${i}:`))).toHaveLength(2);
    for (let i = 1; i <= 10; i++) expect(text.split(squash(`Belirsizlik ${i}:`))).toHaveLength(2);
    expect(pageOf(doc, 'Büyük resim:')).toBe(5);
    expect(pageOf(doc, 'Somut ilk adım')).toBe(doc.pages);
    expect(pageOf(doc, 'Akademik araştırma fırsatları')).toBeLessThan(doc.pages + 1);
  });

  it('a cover that cannot fit continues instead of failing; Turkish text intact', async () => {
    const content = renderRegressionSnapshot();
    content.editorialNotes = Array.from(
      { length: 22 },
      (_, i) => `Not ${i + 1}: Işık, ğ, ü, ş, İ, ö, ç harfleri — ${content.intro}`,
    );
    const { doc, layout, text } = await render('cover-continued', content);
    expect(layout.flowing).toEqual(['cover']);
    for (let i = 1; i <= 22; i++)
      expect(text).toContain(squash(`Not ${i}: Işık, ğ, ü, ş, İ, ö, ç harfleri`));
    expect(articlePage(doc, content.articles[0])).toBeGreaterThan(pageOf(doc, 'Not 22:'));
  });
});
