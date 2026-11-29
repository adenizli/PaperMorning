import { KnowledgeLevel } from '../../../src/domain/account';
import { ArticleWritingService } from '../../../src/domain/publication/service/article-writing.service';
import {
  normalizeOutlookResponse,
  OUTLOOK_SCHEMA,
  OutlookPaper,
  OutlookService,
  parseOutlookResponse,
  schemaShape,
  validateOutlook,
} from '../../../src/domain/publication/service/outlook.service';
import { LlmService } from '../../../src/service/llm/llm.service';
import { evidenceView } from '../../fixtures/evidence.fixture';
import { OUTLOOK_SCHEMA_V3 } from '../../fixtures/outlook-schema-v3';
import { cannedOutlook, outlookResponse } from '../../support/publication-fixtures';
import { testConfig } from '../../support/test-config';

const ABSTRACT =
  'We report that a shared policy reduces training compute compared with per-task policies on simulated manipulation tasks.';
const papers = (n: number): OutlookPaper[] =>
  Array.from({ length: n }, (_, i) => ({
    paperKey: `P${i + 1}`,
    view: evidenceView({ analysisId: `a${i}`, analysisFingerprint: `f${i}`, abstract: ABSTRACT }),
  }));
const meta = { fingerprint: 'fp', model: 'claude-sonnet-5-5' };

describe('outlook-v5: a flat provider contract, the same report', () => {
  it('removes the grammar drivers of the rejected schema 3 (enums, unions, object types)', () => {
    const before = schemaShape(OUTLOOK_SCHEMA_V3);
    const after = schemaShape(OUTLOOK_SCHEMA);
    expect(before).toMatchObject({ objects: 12, enums: 3, unions: 3 }); // every claim use counts
    expect(after).toMatchObject({ objects: 3, enums: 0, unions: 0, maxDepth: 2 });
    expect(after.bytes).toBeLessThan(before.bytes);
    expect(JSON.stringify(OUTLOOK_SCHEMA)).not.toMatch(/"enum"|"anyOf"|"oneOf"|"null"/);
  });

  it.each([1, 2, 4])('normalizes to exactly the report the old shape produced (%i papers)', (n) => {
    const set = papers(n);
    const report = cannedOutlook(set.map((p) => p.paperKey));
    expect(parseOutlookResponse(outlookResponse(report), set, meta)).toEqual(
      validateOutlook(report, set, meta),
    );
  });

  it('keeps every section: directions, opportunities, gaps, development, next step, teaser', () => {
    const set = papers(2);
    const parsed = parseOutlookResponse(outlookResponse(cannedOutlook(['P1', 'P2'])), set, meta);
    expect(parsed.emergingDirections![0]).toMatchObject({
      kind: 'OBSERVATION',
      evidenceStrength: 'MODERATE',
    });
    expect(parsed.academicOpportunities[0]).toMatchObject({
      metrics: ['başarı oranı', 'toplam hesaplama'],
    });
    expect(parsed.industryOpportunities[0]).toMatchObject({
      maturity: 'RESEARCH',
      barriers: ['güvenlik', 'entegrasyon maliyeti'],
    });
    expect(parsed.insufficientEvidence).toEqual({
      academic: null,
      industry: null,
      synthesis: null,
    });
    expect(parsed.weekOverview!.paperKeys).toEqual(['P1', 'P2']);
  });

  type Item = Record<string, unknown> & {
    section?: string;
    track?: string;
    kind?: string;
    maturity?: string;
    paperKeys?: string[];
  };
  type Resp = Record<string, unknown> & { claims: Item[]; opportunities: Item[] };
  const response = () => outlookResponse(cannedOutlook(['P1', 'P2'])) as Resp;
  it.each([
    [
      'an unknown section',
      (r: Resp) => r.claims.push({ ...r.claims[0], section: 'SUMMARY' }),
      /not a section/,
    ],
    [
      'two syntheses',
      (r: Resp) => r.claims.push({ ...r.claims[0] }),
      /SYNTHESIS must appear exactly once/,
    ],
    [
      'no week overview',
      (r: Resp) => (r.claims = r.claims.filter((c: Item) => c.section !== 'WEEK_OVERVIEW')),
      /WEEK_OVERVIEW must appear exactly once/,
    ],
    ['an unknown track', (r: Resp) => (r.opportunities[0].track = 'POLICY'), /not a track/],
    [
      'an invalid direction kind',
      (r: Resp) => (r.claims.find((c: Item) => c.section === 'DIRECTION')!.kind = 'GUESS'),
      /kind invalid/,
    ],
    [
      'an invalid maturity',
      (r: Resp) => (r.opportunities[1].maturity = 'MATURE'),
      /maturity invalid/,
    ],
    ['an unknown citation', (r: Resp) => (r.claims[0].paperKeys = ['P9']), /unknown papers P9/],
    [
      'a one-paper cross-study synthesis',
      (r: Resp) => (r.claims[0].paperKeys = ['P1']),
      /at least two papers/,
    ],
    ['claims that are not a list', (r: Resp) => (r.claims = {} as Item[]), /claims is not a list/],
  ])('rejects %s (retryable validation failure)', (_, mutate, error) => {
    const r = response();
    mutate(r);
    expect(() => parseOutlookResponse(r, papers(2), meta)).toThrow(error);
  });

  it('an empty gap string means "no stated reason" (null), a text is kept', () => {
    const r = response();
    r.gapIndustry = 'Sektör pilotu için kanıt yetersiz.';
    expect(
      (normalizeOutlookResponse(r) as { insufficientEvidence: unknown }).insufficientEvidence,
    ).toEqual({
      academic: null,
      industry: 'Sektör pilotu için kanıt yetersiz.',
      synthesis: null,
    });
  });

  it('asks for medium effort for the report and leaves article writing at low', () => {
    const config = testConfig();
    const llm = new LlmService(config, null, {} as never);
    const outlook = new OutlookService(config, llm, {} as never, {} as never, {} as never);
    const request = outlook.requestFor(papers(4), KnowledgeLevel.BEGINNER);
    expect(request).toMatchObject({ effort: 'medium', maxTokens: 10_000, schema: OUTLOOK_SCHEMA });
    const writer = new ArticleWritingService(config, llm, {} as never);
    expect(writer.request(papers(1)[0].view, KnowledgeLevel.BEGINNER, 'HALF_PAGE').effort).toBe(
      'low',
    );
  });
});
