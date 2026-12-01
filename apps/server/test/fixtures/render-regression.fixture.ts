import { ContentCoverage, PublicationStatus } from '../../src/common/enum/research.enum';
import { KnowledgeLevel, TopicPriority } from '../../src/domain/account';
import type {
  IssueArticle,
  IssueContentModel,
} from '../../src/domain/publication/model/issue-content.model';

/**
 * Minimized, synthetic stand-in for the 2026-11-29 frozen snapshot that failed with
 * "Content cannot fit its print slot: a2" (issue cb672965…, not committed). Same structure and
 * the same field lengths, neutral filler text:
 * - a1 FULL_PAGE cover; a2 FULL_PAGE whose source "title" is 4,733 characters (the paper's
 *   abstract stored as its title by the source); a3 HALF_PAGE written with seven full-text
 *   excerpts and three references (its source card alone overflowed a half page under v5);
 *   a4 HALF_PAGE; a cross-study Ufuk Raporu with three academic opportunities.
 */

const SENTENCES = [
  'Yazarlar, önerilen yöntemin simülasyonda karşılaştırma tabanına göre daha kararlı çalıştığını bildiriyor.',
  'Çalışma, ölçüm koşullarını ve deney düzeneğini özette yalnızca kısaca anlatıyor.',
  'Gerçek robot üzerindeki sınamalar sınırlı sayıda görevle yapılmış görünüyor.',
  'Şeffaf raporlama, bağımsız tekrarın önündeki en önemli engeli kaldırabilir.',
  'Özgün katkı, ölçülebilir bir uç noktayla tanımlanmış bir değerlendirme çerçevesidir.',
  'Bu ölçütler ilerideki çalışmaların karşılaştırılabilirliğini artırabilir; ancak doğrulama gerekiyor.',
  'İnsan-robot etkileşiminde güvenlik sınırları ayrıca ele alınmalıdır.',
  'Yöntem, düşük maliyetli donanımla çalışacak biçimde tasarlanmış.',
];

/** Deterministic Turkish filler text of exactly `length` characters (ends with a full stop). */
export function filler(length: number, offset = 0): string {
  let text = '';
  for (let i = offset; text.length < length; i++) {
    text += (text ? ' ' : '') + SENTENCES[i % SENTENCES.length];
  }
  return `${text.slice(0, length - 1).trimEnd()}.`;
}

/** Filler of exactly `length` characters that starts with a unique tag ("A2·bulgu …"). */
export function tagged(tag: string, length: number, offset = 0): string {
  return `${tag} ${filler(length - tag.length - 1, offset)}`;
}

/** The malformed 4,733-character "title" (an abstract-like run of metadata and prose). */
export const LONG_SOURCE_TITLE = (() => {
  const head =
    'BIOELECTRICAL INTERFACES AND MICRO/NANOROBOTICS FAMILY 06 · F051–F060 · STARLI · WHITE RAINBOW ERA Neural Regenerative Microenvironments × Nano–Quantum Biosensing × 4D Intelligent Autonomous Regeneration 33 × STARLI | Research Working Edition v1.0 ';
  const prose =
    'Regeneration is not merely the return of lost structure but a revisable research programme. Each hypothesis remains open; only offline simulations, synthetic records and inert phantoms are considered. ';
  let title = head;
  while (title.length < 4733) title += prose;
  return title.slice(0, 4733);
})();

const references = (id: string) => [
  { kind: 'LANDING' as const, label: 'Source page', url: `https://arxiv.org/abs/${id}v1` },
  { kind: 'ARXIV' as const, label: `arXiv:${id}`, url: `https://arxiv.org/abs/${id}` },
  { kind: 'PDF' as const, label: 'PDF', url: `https://arxiv.org/pdf/${id}v1` },
];

interface Shape {
  key: string;
  format: 'FULL_PAGE' | 'HALF_PAGE';
  role: IssueArticle['role'];
  headline: number;
  dek: number;
  why: number;
  body: { context: number; contribution: number; findings: number; limitations: number };
  notReported: number[];
  glossary: [number, number][];
  keyFigures: [string, number][];
  source: Partial<IssueArticle['source']>;
}

const SHAPES: Shape[] = [
  {
    key: 'a1',
    format: 'FULL_PAGE',
    role: 'COVER',
    headline: 124,
    dek: 381,
    why: 365,
    body: { context: 351, contribution: 836, findings: 628, limitations: 539 },
    notReported: [80, 60, 77],
    glossary: [
      [21, 122],
      [31, 99],
      [23, 137],
    ],
    keyFigures: [
      ['%74,5 / %84,5', 58],
      ['1,7 dolar', 70],
      ['75/85 (%88)', 54],
    ],
    source: {
      title: filler(89, 3),
      authors: [
        'Ayşe Yılmaz',
        'Mehmet Öztürk',
        'Çağla Şahin',
        'Ilgaz Ünal',
        'Deniz Kaya',
        'Selin Ağaoğlu',
        'Murat Güneş',
        'Ece Doğan',
      ],
      venue: 'arXiv',
      references: references('2611.34750'),
    },
  },
  {
    key: 'a2',
    format: 'FULL_PAGE',
    role: 'FEATURE',
    headline: 115,
    dek: 311,
    why: 322,
    body: { context: 494, contribution: 571, findings: 676, limitations: 408 },
    notReported: [85, 103, 93],
    glossary: [
      [13, 134],
      [17, 195],
      [14, 62],
    ],
    keyFigures: [
      ['10', 42],
      ['300', 20],
      ['200', 26],
    ],
    source: {
      title: LONG_SOURCE_TITLE,
      authors: ['33'],
      venue: 'Zenodo (CERN European Organization for Nuclear Research)',
      references: [
        { kind: 'LANDING', label: 'Source page', url: 'https://doi.org/10.5281/zenodo.24612476' },
      ],
    },
  },
  {
    key: 'a3',
    format: 'HALF_PAGE',
    role: 'BRIEF',
    headline: 110,
    dek: 301,
    why: 241,
    body: { context: 0, contribution: 0, findings: 938, limitations: 315 },
    notReported: [93, 58],
    glossary: [],
    keyFigures: [],
    source: {
      title: filler(101, 5),
      authors: [
        'Yujia Zeng',
        'Yuxin Chen',
        'Yuzhen Song',
        'Runhan Huang',
        'Chensheng Peng',
        'Yiyang Shao',
        'Koushil Sreenath',
        'Masayoshi Tomizuka',
        'Yilun Du',
      ],
      venue: 'arXiv',
      coverage: ContentCoverage.ABSTRACT_AND_EXCERPTS,
      excerpts: [
        { ref: 'E1', section: '3. Method', page: 3 },
        { ref: 'E2', section: '3.2. Generation-Guided Agentic Manipulation', page: 4 },
        { ref: 'E3', section: '4.1. Experimental Setup', page: 5 },
        { ref: 'E4', section: '4.3. FingerBench Evaluation', page: 6 },
        { ref: 'E5', section: '4.3. FingerBench Evaluation', page: 6 },
        { ref: 'E6', section: 'Method Floating ↑ G1 ↑', page: 7 },
        { ref: 'E7', section: '4.4. Robot Execution', page: 8 },
      ],
      references: references('2611.34884'),
    },
  },
  {
    key: 'a4',
    format: 'HALF_PAGE',
    role: 'BRIEF',
    headline: 82,
    dek: 273,
    why: 222,
    body: { context: 0, contribution: 0, findings: 846, limitations: 233 },
    notReported: [68, 96],
    glossary: [],
    keyFigures: [],
    source: {
      title: filler(89, 6),
      authors: [
        'Shuaijun Liu',
        'Qifu Wen',
        'Xingwei Chen',
        'Xinwen Hu',
        'Feiyang You',
        'Sijia Chen',
        'Lin Zhao',
      ],
      venue: 'arXiv',
      references: references('2611.34925'),
    },
  },
];

function articleOf(shape: Shape, index: number): IssueArticle {
  const n = index + 1;
  const tag = (field: string) => `${shape.key.toUpperCase()}·${field}`;
  const body = {
    context: shape.body.context ? tagged(tag('bağlam'), shape.body.context, n) : null,
    contribution: shape.body.contribution
      ? tagged(tag('katkı'), shape.body.contribution, n + 1)
      : null,
    findings: tagged(tag('bulgu'), shape.body.findings, n + 2),
    limitations: tagged(tag('sınır'), shape.body.limitations, n + 3),
  };
  return {
    key: shape.key,
    paperKey: `P${n}`,
    role: shape.role,
    format: shape.format,
    topicKey: 'robotics',
    topicLabel: 'Robotik',
    priority: TopicPriority.HIGH,
    knowledgeLevel: KnowledgeLevel.INTERMEDIATE,
    headline: `${shape.key.toUpperCase()} ${filler(shape.headline - 3, n)}`.replace(/\.$/, ''),
    dek: tagged(tag('dek'), shape.dek, n + 4),
    whyItMatters: tagged(tag('neden'), shape.why, n + 5),
    body,
    keyFigures: shape.keyFigures.map(([value, label], i) => ({
      value,
      label: filler(label, i).replace(/\.$/, ''),
    })),
    glossary: shape.glossary.map(([term, explanation], i) => ({
      term: filler(term, i + 2).replace(/\.$/, ''),
      explanation: tagged(tag(`terim${i + 1}`), explanation, i + 3),
    })),
    notReported: shape.notReported.map((length, i) => tagged(tag(`eksik${i + 1}`), length, n + i)),
    teaser: filler(134, n),
    sections: [
      ...(body.context ? [{ key: 'problem' as const, heading: 'Bağlam', body: body.context }] : []),
      ...(body.contribution
        ? [{ key: 'new' as const, heading: 'Yenilik', body: body.contribution }]
        : []),
      { key: 'evidence' as const, heading: 'Bulgular', body: body.findings },
      { key: 'limits' as const, heading: 'Kanıtın sınırları', body: body.limitations },
    ],
    source: {
      title: '',
      authors: [],
      publishedAt: '2026-11-25',
      venue: null,
      publicationStatus: PublicationStatus.PREPRINT,
      coverage: ContentCoverage.ABSTRACT_ONLY,
      references: [],
      ...shape.source,
    },
    provenance: {
      analysisId: `analysis-${n}`,
      variantId: `variant-${n}`,
      paperId: `paper-${n}`,
      paperVersionId: `version-${n}`,
    },
  };
}

/** The production-shaped snapshot (deep copy; safe to modify). */
export function renderRegressionSnapshot(): IssueContentModel {
  const articles = SHAPES.map(articleOf);
  const keys = articles.map((a) => a.paperKey);
  let claims = 0;
  const claim = (length: number, i: number, paperKeys = keys) => ({
    statement: tagged(`R${++claims}`, length, i),
    paperKeys,
  });
  const story = (a: IssueArticle) => ({
    articleKey: a.key,
    paperKey: a.paperKey,
    format: a.format!,
    topicLabel: a.topicLabel,
    headline: a.headline,
    teaser: a.teaser!,
  });
  return {
    schemaVersion: 4,
    publicationName: 'PaperMorning',
    issueDate: '2026-11-29',
    issueNumber: 3,
    language: 'tr',
    generatedAt: '2026-11-29T05:00:00.000Z',
    cover: { headline: articles[0].headline, dek: articles[0].dek, articleKey: 'a1' },
    intro: filler(349, 2),
    toc: [
      ...articles.map((a) => ({ key: a.key, title: a.headline, kind: 'ARTICLE' as const })),
      { key: 'outlook', title: 'Ufuk Raporu — Araştırma ve Uygulama Fırsatları', kind: 'OUTLOOK' },
    ],
    articles,
    edition: {
      number: 3,
      coverage: { from: '2026-11-22', until: '2026-11-29' },
      coverageDays: 7,
      cadence: 'DAILY',
    },
    frontPage: {
      lead: story(articles[0]),
      stories: articles.slice(1).map(story),
      overview: claim(347, 1),
      figures: [{ articleKey: 'a1', paperKey: 'P1', value: '%74,5 / %84,5', label: filler(58, 0) }],
      outlookTeaser: filler(152, 3),
    },
    outlook: {
      fingerprint: 'f'.repeat(64),
      title: 'Ufuk Raporu — Araştırma ve Uygulama Fırsatları',
      mode: 'CROSS_STUDY',
      model: 'claude-sonnet-5-5',
      promptVersion: 'outlook-v5',
      synthesis: claim(603, 0),
      weekOverview: claim(347, 1),
      emergingDirections: [184, 222, 174].map((length, i) => ({
        ...claim(length, i, ['P1', 'P2']),
        kind: (['OBSERVATION', 'HYPOTHESIS', 'PREDICTION'] as const)[i],
        evidenceStrength: 'MODERATE' as const,
      })),
      evidence: [316, 201, 251, 251].map((length, i) => claim(length, i + 2, [keys[i]])),
      inferences: [174, 198].map((length, i) => claim(length, i + 4, ['P1', 'P3'])),
      contrasts: [205, 159, 157].map((length, i) => claim(length, i + 5, ['P1', 'P2'])),
      academicOpportunities: [
        [81, 110, 151, 65],
        [85, 128, 99, 51],
        [59, 163, 99, 340],
      ].map(([q, h, f, r], i) => ({
        question: filler(q, i).replace(/\.$/, '?'),
        hypothesis: filler(h, i + 1),
        firstExperiment: filler(f, i + 2),
        metrics: ['başarı oranı', 'tekrar sayısı', 'kalibrasyon hatası'],
        risks: filler(r, i + 3),
        paperKeys: [keys[i]],
      })),
      industryOpportunities: [],
      development: {
        direction: filler(216, 4),
        uncertainties: [118, 120, 71, 111].map((length, i) => tagged(`U${i + 1}`, length, i)),
        falsifiers: [122, 105, 90].map((length, i) => tagged(`F${i + 1}`, length, i + 2)),
      },
      nextStep: { action: tagged('ADIM', 135, 1), measure: filler(134, 2) },
      insufficientEvidence: {
        academic: null,
        industry: filler(196, 3),
        synthesis: filler(231, 4),
      },
      teaser: filler(152, 3),
    },
    editorialNotes: [
      'Ön baskı (preprint) olarak işaretlenen çalışmalar henüz hakem değerlendirmesinden geçmemiştir.',
      'Bu sayıdaki analizler yalnızca makale özetlerine ve yayın bilgilerine dayanır; tam metinler incelenmedi.',
    ],
  };
}
