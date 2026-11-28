import { ContentCoverage, PublicationStatus } from '../../../src/common/enum/research.enum';
import { testConfig } from '../../support/test-config';
import { KnowledgeLevel, ReaderProfileModel, TopicPriority } from '../../../src/domain/account';
import type { EditorialArticleContent } from '../../../src/domain/publication/model/article-variant.model';
import type { IssueContentModel } from '../../../src/domain/publication/model/issue-content.model';
import type { OutlookReportModel } from '../../../src/domain/publication/model/outlook-report.model';
import { formatOf } from '../../../src/domain/publication/model/publication-run.model';
import {
  ARTICLE_PROMPT_VERSION,
  ArticleWritingService,
  buildArticlePrompt,
  groundingSourcesOf,
  validateArticle,
} from '../../../src/domain/publication/service/article-writing.service';
import {
  EditorialService,
  significanceOf,
} from '../../../src/domain/publication/service/editorial.service';
import {
  ComposedArticle,
  IssueService,
  validateIssueContent,
} from '../../../src/domain/publication/service/issue.service';
import {
  OutlookPaper,
  validateOutlook,
} from '../../../src/domain/publication/service/outlook.service';
import type { ResearchPaperView } from '../../../src/domain/research';
import { renderIssueHtml } from '../../../src/service/pdf/issue-html.template';
import { multiPaperV2 } from '../../fixtures/print-fixtures';
import { cannedArticle, cannedOutlook } from '../../support/publication-fixtures';

let n = 0;
const ABSTRACT =
  'We evaluate the method on 12 tasks and report that it reduces training compute by 35% compared with a strong baseline. '.repeat(
    2,
  );

/** A candidate with an explicit analysis: `strong` = quantified, compared, validated findings. */
function paper(
  options: {
    topic?: string;
    relevance?: number;
    strong?: boolean;
    findings?: number;
    publishedAt?: string;
    title?: string;
    author?: string;
    abstract?: string;
    status?: PublicationStatus;
  } = {},
): ResearchPaperView {
  n++;
  const strong = options.strong ?? true;
  const findings = Array.from({ length: options.findings ?? 2 }, (_, i) => ({
    statement: strong
      ? `Compared with the baseline, compute drops by 35% on 12 tasks (${i}).`
      : `The approach is described${'.'.repeat(i + 1)}`, // no digits: nothing quantified
    evidence: strong
      ? 'Real-world experiments on hardware, as stated in the abstract.'
      : 'Abstract.',
  }));
  return {
    analysisId: `an-${n}`,
    analysisFingerprint: `fp-${n}`,
    paperId: `paper-${n}`,
    paperVersionId: `v-${n}`,
    topicKey: options.topic ?? 'robotics',
    topicKeys: [options.topic ?? 'robotics'],
    relevanceScore: options.relevance ?? 0.8,
    title: options.title ?? `Distinct work number ${n} on topic ${options.topic ?? 'robotics'}`,
    authors: [options.author ?? `Author ${n}`],
    doi: null,
    arxivId: `2611.${10000 + n}`,
    publicationStatus: options.status ?? PublicationStatus.PREPRINT,
    publishedAt: options.publishedAt ?? '2026-11-27',
    venue: 'arXiv',
    abstract: options.abstract ?? ABSTRACT,
    coverage: ContentCoverage.ABSTRACT_ONLY,
    analysis: {
      summary: 'Summary.',
      problem: 'Problem.',
      priorApproach: 'Prior.',
      contribution: 'Contribution.',
      methods: 'Methods.',
      findings,
      limitations: ['Abstract only.'],
      keyTerms: [],
      openQuestions: [],
    },
    sourceReferences: [
      { kind: 'LANDING', label: 'arXiv', url: `https://arxiv.org/abs/2611.${10000 + n}` },
    ],
    analyzedAt: new Date('2026-11-27T00:00:00Z'),
  };
}

const reader = (
  topics: [string, TopicPriority][] = [['robotics', TopicPriority.HIGH]],
): ReaderProfileModel => ({
  reader: { userId: 'u', language: 'tr', timezone: 'Europe/Istanbul', dailyEmailEnabled: false },
  topics: topics.map(([topicKey, priority]) => ({
    userId: 'u',
    topicKey,
    priority,
    knowledgeLevel: KnowledgeLevel.INTERMEDIATE,
  })),
});

const editorial = new EditorialService();
const edition = { maxArticles: 8, fullPageMax: 3, minRelevance: 0.3, minScore: 0.35 };

describe('editorial selection: a newspaper edition, not a ranked list', () => {
  it('keeps relevance and significance apart: evidence outranks mere topicality', () => {
    const topical = paper({ relevance: 1, strong: false, findings: 1 });
    const significant = paper({ relevance: 0.6, strong: true });
    expect(significanceOf(topical)).toBeLessThan(0.2);
    expect(significanceOf(significant)).toBeGreaterThanOrEqual(0.75);
    const [lead] = editorial.select(reader(), [topical, significant], edition);
    expect(lead.paperId).toBe(significant.paperId);
    expect(lead.scores).toMatchObject({ relevance: 0.6 });
  });

  it('rewards recency inside the coverage window and novelty against earlier coverage', () => {
    const old = paper({ publishedAt: '2026-11-22' });
    const fresh = paper({ publishedAt: '2026-11-28' });
    const options = { ...edition, issueDate: '2026-11-28', coverageDays: 7 };
    expect(editorial.select(reader(), [old, fresh], options)[0].paperId).toBe(fresh.paperId);

    const repeat = paper({ title: 'Tactile grasping with learned force models' });
    const novel = paper({ title: 'Legged locomotion on icy terrain' });
    const plan = editorial.plan(reader(), [repeat, novel], {
      ...edition,
      excludedTitles: ['Learned force models for tactile grasping in clutter'],
    });
    const scores = new Map(plan.selection.map((s) => [s.paperId, s.scores!]));
    expect(scores.get(repeat.paperId)!.novelty).toBeLessThan(scores.get(novel.paperId)!.novelty);
    expect(plan.selection[0].paperId).toBe(novel.paperId);
  });

  it('never fills the edition with weak papers; reports why it is short', () => {
    const weak = [
      paper({ relevance: 0.2 }), // below the relevance floor
      paper({ relevance: 0.31, strong: false, findings: 1, publishedAt: '2026-11-21' }),
    ];
    const plan = editorial.plan(reader(), weak, {
      ...edition,
      issueDate: '2026-11-28',
      coverageDays: 7,
    });
    expect(plan).toMatchObject({ selection: [], considered: 2, belowFloor: 2 });

    const good = paper();
    const short = editorial.plan(reader(), [...weak, good], {
      ...edition,
      issueDate: '2026-11-28',
      coverageDays: 7,
    });
    expect(short.selection.map((s) => s.paperId)).toEqual([good.paperId]);
    expect(short.belowFloor).toBe(2);
  });

  it('assigns formats by importance and material: lead full page, rich papers full, rest half', () => {
    const papers = [
      paper({ relevance: 0.95 }),
      paper({ relevance: 0.9 }),
      paper({ relevance: 0.85, findings: 1, abstract: 'Short abstract.', strong: true }), // thin
      paper({ relevance: 0.8 }),
      paper({ relevance: 0.75 }),
      paper({ relevance: 0.7 }),
    ];
    const picks = editorial.select(reader(), papers, edition);
    expect(picks.map((p) => p.format)).toEqual([
      'FULL_PAGE',
      'FULL_PAGE',
      'FULL_PAGE',
      'HALF_PAGE',
      'HALF_PAGE',
      'HALF_PAGE',
    ]);
    expect(picks.map((p) => p.role)).toEqual([
      'COVER',
      'FEATURE',
      'FEATURE',
      'BRIEF',
      'BRIEF',
      'BRIEF',
    ]);
    // The thin paper is not padded into a full page although it ranks third.
    expect(picks.find((p) => p.paperId === papers[2].paperId)!.format).toBe('HALF_PAGE');
    expect(picks.filter((p) => p.format === 'FULL_PAGE')).toHaveLength(3);
    // A thin lead story still leads (full page); it is never left out.
    const [lead] = editorial.select(reader(), [papers[2]], edition);
    expect(lead).toMatchObject({ role: 'COVER', format: 'FULL_PAGE' });
  });

  it('respects topic priority and diversity, and avoids near-duplicate stories', () => {
    const robotics = Array.from({ length: 6 }, () => paper({ topic: 'robotics' }));
    const quantum = Array.from({ length: 3 }, () => paper({ topic: 'quantum-physics' }));
    const picks = editorial.select(
      reader([
        ['robotics', TopicPriority.HIGH],
        ['quantum-physics', TopicPriority.LOW],
      ]),
      [...robotics, ...quantum],
      { ...edition, maxArticles: 6 },
    );
    expect(picks.filter((p) => p.topicKey === 'quantum-physics').length).toBeGreaterThanOrEqual(1);
    expect(picks.filter((p) => p.topicKey === 'robotics').length).toBeGreaterThan(
      picks.filter((p) => p.topicKey === 'quantum-physics').length,
    );

    const a = paper({ title: 'Diffusion policies for dexterous manipulation', relevance: 0.9 });
    const twin = paper({
      title: 'Diffusion policies for dexterous manipulation tasks',
      relevance: 0.89,
    });
    const other = paper({ title: 'Swarm coordination under communication loss', relevance: 0.5 });
    const two = editorial.select(reader(), [a, twin, other], { ...edition, maxArticles: 2 });
    expect(two.map((p) => p.paperId)).toEqual([a.paperId, other.paperId]);
  });

  it('is deterministic and keeps pre-v4 checkpoints readable', () => {
    const papers = Array.from({ length: 5 }, () => paper());
    expect(editorial.select(reader(), papers, edition)).toEqual(
      editorial.select(reader(), papers, edition),
    );
    const legacy = {
      analysisId: 'a',
      paperId: 'p',
      topicKey: 'robotics',
      priority: TopicPriority.HIGH,
      knowledgeLevel: KnowledgeLevel.BEGINNER,
    };
    expect(formatOf({ ...legacy, role: 'COVER' })).toBe('FULL_PAGE');
    expect(formatOf({ ...legacy, role: 'FEATURE' })).toBe('FULL_PAGE');
    expect(formatOf({ ...legacy, role: 'BRIEF' })).toBe('HALF_PAGE');
  });
});

describe('article-v6: FULL_PAGE and HALF_PAGE', () => {
  const view = paper();
  const sources = groundingSourcesOf(view);

  it('accepts a full page and keeps grounded key figures', () => {
    const content = validateArticle(
      {
        ...cannedArticle('Robotlar daha az hesapla öğreniyor'),
        keyFigures: [{ value: '%35', label: 'daha az eğitim hesaplaması' }],
      },
      sources,
      'tr',
      'FULL_PAGE',
    );
    expect(content).toMatchObject({ format: 'FULL_PAGE', keyFigures: [{ value: '%35' }] });
    expect(content.context).toBeTruthy();
  });

  it('a half page drops full-page-only fields instead of failing', () => {
    const content = validateArticle(cannedArticle('Kısa', 'FULL_PAGE'), sources, 'tr', 'HALF_PAGE');
    expect(content).toMatchObject({
      format: 'HALF_PAGE',
      context: null,
      contribution: null,
      keyFigures: [],
      glossary: [],
    });
  });

  it.each([
    [{ context: '' }, 'FULL_PAGE', /context is empty/],
    [{ keyFigures: [{ value: 'çok', label: 'x' }] }, 'FULL_PAGE', /is not a number/],
    [
      { keyFigures: [{ value: '%47', label: 'iyileşme' }] },
      'FULL_PAGE',
      /numbers not present.*47 \[keyFigures\[0\]\.value/,
    ],
    [{ teaser: 'x'.repeat(221) }, 'FULL_PAGE', /teaser is 221 characters/],
    [
      { findings: 'kelime '.repeat(320) },
      'HALF_PAGE',
      /HALF_PAGE body has \d+ words \(target 150–220, max 300\)/,
    ],
    [{ findings: 'kelime '.repeat(620) }, 'FULL_PAGE', /FULL_PAGE body has \d+ words/],
    [
      { limitations: 'Simülasyondan gerçek robota aktarım bu çalışmada ele alınmıyor.' },
      'HALF_PAGE',
      /absence in the abstract stated as absence in the study/,
    ],
  ] as const)('rejects %j as %s', (patch, format, error) => {
    expect(() =>
      validateArticle({ ...cannedArticle('Başlık', format), ...patch }, sources, 'tr', format),
    ).toThrow(error);
  });

  it('the format and the prompt version are part of the cache key', () => {
    const writer = new ArticleWritingService(
      testConfig(),
      { modelFor: () => 'claude-sonnet-5-5' } as never,
      {} as never,
    );
    const full = writer.fingerprintFor(view, 'tr', KnowledgeLevel.BEGINNER, 'FULL_PAGE');
    const half = writer.fingerprintFor(view, 'tr', KnowledgeLevel.BEGINNER, 'HALF_PAGE');
    expect(full).not.toBe(half);
    expect(ARTICLE_PROMPT_VERSION).toBe('article-v6');
    expect(buildArticlePrompt(view, KnowledgeLevel.BEGINNER, 'HALF_PAGE')).toMatch(
      /^Biçim: HALF_PAGE \(yarım sayfa, toplam en fazla 220 kelime/,
    );
  });
});

describe('outlook-v4: emerging directions and the week overview', () => {
  const meta = { fingerprint: 'f'.repeat(64), model: 'claude-sonnet-5-5' };
  const preprint = paper();
  const reviewed = paper({ status: PublicationStatus.PEER_REVIEWED });
  const papers: OutlookPaper[] = [
    { paperKey: 'P1', view: preprint },
    { paperKey: 'P2', view: reviewed },
    { paperKey: 'P3', view: paper() },
  ];
  const direction = (paperKeys: string[], evidenceStrength = 'STRONG', kind = 'PREDICTION') => ({
    statement: 'Verimli eğitim yöntemleri yaygınlaşabilir.',
    kind,
    evidenceStrength,
    paperKeys,
  });

  it('lowers an evidence strength the cited sources cannot carry', () => {
    const report = validateOutlook(
      {
        ...cannedOutlook(['P1', 'P2', 'P3']),
        emergingDirections: [
          direction(['P1']), // one paper: never STRONG
          direction(['P1', 'P3']), // two preprints: not STRONG
          direction(['P1', 'P2']), // two papers, one peer-reviewed: STRONG stays
          direction(['P2'], 'LIMITED', 'HYPOTHESIS'),
        ],
      },
      papers,
      meta,
    );
    expect(report.emergingDirections!.map((d) => d.evidenceStrength)).toEqual([
      'MODERATE',
      'MODERATE',
      'STRONG',
      'LIMITED',
    ]);
    expect(report.weekOverview!.paperKeys).toEqual(['P1', 'P2']);
  });

  it.each([
    [{ emergingDirections: [direction(['P9'])] }, /cites unknown papers P9/],
    [{ emergingDirections: [direction(['P1'], 'STRONG', 'GUESS')] }, /kind invalid/],
    [
      { weekOverview: { statement: 'Haftada tek çalışma öne çıktı.', paperKeys: ['P1'] } },
      /at least two of the papers/,
    ],
    [
      { emergingDirections: [{ ...direction(['P1']), statement: 'Hata %73 azalacak.' }] },
      /numbers not present in the analyses: 73/,
    ],
  ] as const)('rejects %j', (patch, error) => {
    expect(() =>
      validateOutlook({ ...cannedOutlook(['P1', 'P2', 'P3']), ...patch }, papers, meta),
    ).toThrow(error);
  });
});

describe('issue snapshot v3: front page, edition and backward compatibility', () => {
  const issues = new IssueService({} as never, {} as never, {} as never, {} as never, {} as never);
  const editorialContent = (
    format: 'FULL_PAGE' | 'HALF_PAGE',
    headline: string,
    keyFigures: { value: string; label: string }[] = [],
  ): EditorialArticleContent => ({
    format,
    headline,
    lede: `${headline}: giriş.`,
    context: format === 'FULL_PAGE' ? 'Bağlam.' : null,
    contribution: format === 'FULL_PAGE' ? 'Katkı.' : null,
    findings: 'Bulgular.',
    whyItMatters: 'Önemi.',
    limitations: 'Sınırlar.',
    keyFigures,
    notReported: [],
    glossary: [],
    teaser: `${headline} — kapak cümlesi.`,
  });
  const composed = (): ComposedArticle[] =>
    (
      [
        ['FULL_PAGE', 'COVER', 'Kapak haberi', [{ value: '%35', label: 'daha az hesaplama' }]],
        ['FULL_PAGE', 'FEATURE', 'İkinci haber', []],
        ['HALF_PAGE', 'BRIEF', 'Kısa haber', []],
      ] as const
    ).map(([format, role, headline, figures], i) => ({
      selection: {
        analysisId: `an-${i}`,
        paperId: `p-${i}`,
        topicKey: 'robotics',
        role,
        priority: TopicPriority.HIGH,
        knowledgeLevel: KnowledgeLevel.BEGINNER,
        format,
      },
      view: paper(),
      variant: {
        id: `variant-${i}`,
        content: editorialContent(format, headline, [...figures]),
      } as never,
    }));
  const build = (): IssueContentModel =>
    issues.buildContent({
      issueDate: '2026-11-29',
      issueNumber: 3,
      language: 'tr',
      articles: composed(),
      outlook: {
        ...(cannedOutlook(['P1', 'P2', 'P3']) as unknown as OutlookReportModel),
        fingerprint: 'f',
        title: 'Ufuk Raporu',
        mode: 'CROSS_STUDY',
        model: 'm',
        promptVersion: 'outlook-v4',
      },
      generatedAt: new Date('2026-11-29T03:00:00Z'),
      coverageDays: 7,
    });

  it('builds the front page only from selected articles, with coverage window and cadence', () => {
    const content = build();
    expect(content.schemaVersion).toBe(4);
    expect(content.edition).toEqual({
      number: 3,
      coverage: { from: '2026-11-22', until: '2026-11-29' },
      coverageDays: 7,
      cadence: 'DAILY',
    });
    expect(content.frontPage).toMatchObject({
      lead: {
        articleKey: 'a1',
        paperKey: 'P1',
        format: 'FULL_PAGE',
        teaser: 'Kapak haberi — kapak cümlesi.',
      },
      stories: [
        { articleKey: 'a2', paperKey: 'P2', format: 'FULL_PAGE' },
        { articleKey: 'a3', paperKey: 'P3', format: 'HALF_PAGE' },
      ],
      overview: {
        statement: 'Bu hafta robot öğreniminde verimlilik öne çıktı.',
        paperKeys: ['P1', 'P2'],
      },
      figures: [{ articleKey: 'a1', paperKey: 'P1', value: '%35', label: 'daha az hesaplama' }],
    });
    // The legacy fields still serve today's renderer, web client and email.
    expect(content.cover).toMatchObject({ headline: 'Kapak haberi', articleKey: 'a1' });
    expect(content.intro).toBe(content.frontPage!.overview.statement);
    expect(content.articles[0].sections.map((s) => s.heading)).toEqual([
      'Bağlam',
      'Yenilik',
      'Bulgular',
      'Kanıtın sınırları',
    ]);
    expect(content.articles[2].sections.map((s) => s.key)).toEqual(['evidence', 'limits']);
    expect(JSON.stringify(content)).not.toMatch(/<[a-z]|page \d|sayfa \d/i);
  });

  it.each([
    [
      'an unknown story',
      (c: IssueContentModel) => (c.frontPage!.stories[0].articleKey = 'a9'),
      /unknown article a9/,
    ],
    [
      'a wrong paper key',
      (c: IssueContentModel) => (c.frontPage!.stories[0].paperKey = 'P3'),
      /cites P3, not its paper/,
    ],
    [
      'a repeated story',
      (c: IssueContentModel) => (c.frontPage!.stories[1] = { ...c.frontPage!.lead }),
      /repeats a1/,
    ],
    [
      'an invented figure',
      (c: IssueContentModel) => (c.frontPage!.figures[0].value = '%90'),
      /"%90" is not one of its article's key figures/,
    ],
    [
      'an overview citing nothing real',
      (c: IssueContentModel) => (c.frontPage!.overview.paperKeys = ['P7']),
      /overview cites unknown papers P7/,
    ],
    [
      'an outlook direction citing another issue',
      (c: IssueContentModel) => (c.outlook.emergingDirections![0].paperKeys = ['P8']),
      /cites papers not in this issue: P8/,
    ],
  ])('rejects %s', (_label, mutate, error) => {
    const content = build();
    mutate(content);
    expect(() => validateIssueContent(content)).toThrow(error);
  });

  it('renders v3 with today’s template: flowing body, figures, directions, teasers; v2 still renders', () => {
    const html = renderIssueHtml(build());
    expect(html).toContain('<div class="body">');
    expect(html).toContain('<aside class="figures" aria-label="Rakamlarla">');
    expect(html).toContain('Kanıtın sınırları:');
    expect(html).toContain('<h3>Yükselen yönler</h3>');
    expect(html).toContain('Belirsizlikler ve karşı argümanlar');
    expect(html).toContain('<span class="c-teaser">İkinci haber — kapak cümlesi.</span>');
    // No mechanically repeated section headings in v4 articles.
    expect(html).not.toContain('<h4>Bulgular</h4>');

    const legacy = multiPaperV2(3);
    expect(() => validateIssueContent(legacy)).not.toThrow();
    const old = renderIssueHtml(legacy);
    expect(old).toContain('<section class="sec">');
    expect(old).not.toContain('Yükselen yönler');
  });
});
