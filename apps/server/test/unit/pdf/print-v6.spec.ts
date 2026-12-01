import {
  ISSUE_TEMPLATE_VERSION,
  renderIssueHtml,
} from '../../../src/service/pdf/issue-html.template';
import {
  clipText,
  displayUrl,
  presentSource,
  SOURCE_DISPLAY_LIMITS,
} from '../../../src/service/pdf/source-presentation';
import {
  LONG_SOURCE_TITLE,
  renderRegressionSnapshot,
} from '../../fixtures/render-regression.fixture';

const graphemes = (s: string) =>
  Array.from(new Intl.Segmenter('tr', { granularity: 'grapheme' }).segment(s)).length;

describe('source metadata print limits (issue-print-v6)', () => {
  it('bounds the 4,733-character production title, marks it, keeps the snapshot', () => {
    const snapshot = renderRegressionSnapshot();
    const before = JSON.stringify(snapshot);
    const source = presentSource(snapshot.articles[1].source);
    expect(LONG_SOURCE_TITLE).toHaveLength(4733);
    expect(graphemes(source.title.text)).toBeLessThanOrEqual(SOURCE_DISPLAY_LIMITS.title);
    expect(source.title).toMatchObject({ clipped: true });
    expect(source.title.text.endsWith('…')).toBe(true);
    expect(LONG_SOURCE_TITLE.startsWith(source.title.text.slice(0, -1).trimEnd())).toBe(true);
    expect(source.abbreviated).toBe(true);
    expect(source.references[0].href).toBe('https://doi.org/10.5281/zenodo.24612476');
    expect(JSON.stringify(snapshot)).toBe(before); // canonical metadata untouched
    expect(snapshot.articles[1].source.title).toBe(LONG_SOURCE_TITLE);
  });

  it('never splits Turkish letters, combining marks or emoji; cuts at a word boundary', () => {
    const combining = 'I\u0307'; // I + combining dot above, one grapheme
    const text = `${'Işık ğüşöç İstanbul '.repeat(20)}${combining}${'🧪'.repeat(5)}`;
    for (const max of [10, 31, 57, 100]) {
      const { text: out, clipped } = clipText(text, max);
      expect(clipped).toBe(true);
      expect(graphemes(out)).toBeLessThanOrEqual(max);
      expect(out).not.toMatch(/\uFFFD/);
      expect(text.startsWith(out.slice(0, -1).trimEnd())).toBe(true);
    }
    const emoji = clipText('🧪👩\u200D🔬'.repeat(30), 7).text;
    expect(
      Array.from(new Intl.Segmenter('tr', { granularity: 'grapheme' }).segment(emoji)).every(
        (s) => s.segment !== '\u200D',
      ),
    ).toBe(true);
    expect(clipText('Kısa başlık', 240)).toEqual({ text: 'Kısa başlık', clipped: false });
    expect(clipText('  satır\nsonu\u2028ayırıcı  ', 240).text).toBe('satır sonu ayırıcı');
  });

  it('shortens displayed URLs in the middle and keeps host and tail', () => {
    const url = `https://example.org/${'a/'.repeat(80)}paper.pdf`;
    const shown = displayUrl(url);
    expect(shown.clipped).toBe(true);
    expect(graphemes(shown.text)).toBeLessThanOrEqual(SOURCE_DISPLAY_LIMITS.url);
    expect(shown.text.startsWith('example.org/')).toBe(true);
    expect(shown.text.endsWith('paper.pdf')).toBe(true);
    expect(displayUrl('https://arxiv.org/abs/2611.34884')).toEqual({
      text: 'arxiv.org/abs/2611.34884',
      clipped: false,
    });
  });

  it('bounds authors, venue and inspected sections; identifiers stay visible', () => {
    const snapshot = renderRegressionSnapshot();
    const a3 = snapshot.articles[2].source;
    const shown = presentSource(a3);
    expect(shown.authors.text).toMatch(/ve 3 yazar daha$/);
    expect(shown.sections).toHaveLength(SOURCE_DISPLAY_LIMITS.sections);
    expect(shown.moreSections).toBe(2); // 7 excerpts, 6 distinct sections
    expect(shown.references.map((r) => r.label)).toContain('arXiv:2611.34884');
    expect(shown.abbreviated).toBe(false); // fewer items shown is not abbreviated text
  });
});

describe('issue-print-v6 HTML', () => {
  it('normal layout: full pages alone, half pages paired, slots measurable', () => {
    const html = renderIssueHtml(renderRegressionSnapshot());
    expect(ISSUE_TEMPLATE_VERSION).toBe('issue-print-v6');
    const slots = [...html.matchAll(/data-slot="([^"]+)" data-kind="([^"]+)"/g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(slots).toEqual([
      ['cover', 'cover'],
      ['a1', 'full'],
      ['a2', 'full'],
      ['a3', 'half'],
      ['a4', 'half'],
    ]);
    expect(html).not.toContain('data-flow=');
    expect(html).toContain('Kaynak bilgileri baskı için kısaltıldı');
    expect(html).toContain('href="https://doi.org/10.5281/zenodo.24612476"');
    expect(html).not.toContain(LONG_SOURCE_TITLE.slice(-300));
    expect(html).not.toMatch(/overflow:\s*hidden/);
  });

  it('fallback layout: a promoted half page and a continued full page keep reading order', () => {
    const html = renderIssueHtml(renderRegressionSnapshot(), {
      layout: { promoted: ['a3'], flowing: ['a2'] },
    });
    const order = [...html.matchAll(/data-(?:slot|flow)="([^"]+)"(?: data-kind="([^"]+)")?/g)].map(
      (m) => `${m[1]}:${m[2] ?? 'flow'}`,
    );
    expect(order).toEqual(['cover:cover', 'a1:full', 'a2:flow', 'a3:promoted', 'a4:half']);
    // Every article appears exactly once.
    for (const key of ['a1', 'a2', 'a3', 'a4']) {
      expect(
        html.split(`<article class="article`).filter((s) => s.includes(`id="${key}"`)),
      ).toHaveLength(1);
    }
  });
});
