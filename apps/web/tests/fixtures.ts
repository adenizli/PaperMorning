import releaseSnapshot from './release-edition.json' with { type: 'json' };
import type {
  Issue,
  IssueSummary,
  Preferences,
  TopicCatalog,
  User,
} from '@papermorning/api-client';

// The repository's six-paper print QA snapshot, copied into the isolated browser fixture.
const raw = releaseSnapshot as Issue['content'];
const date = '2026-11-28';
const currentContent: Issue['content'] = {
  ...raw,
  issueDate: date,
  articles: raw.articles.map((article, index) =>
    index !== 0
      ? article
      : {
          ...article,
          source: {
            ...article.source,
            title: `${article.source.title} ${'UZUNKAYIT'.repeat(360)} Tam künye sonu`,
            coverage: 'ABSTRACT_AND_EXCERPTS',
            excerpts: [{ ref: 'E1', section: 'Methods', page: 3 }],
          },
        },
  ),
};

export const alice: User = {
  id: '00000000-0000-4000-8000-000000000001',
  username: 'ayse',
  email: 'ayse@example.test',
  createdAt: '2026-10-01T00:00:00.000Z',
};
export const bob: User = {
  id: '00000000-0000-4000-8000-000000000002',
  username: 'baris',
  email: 'baris@example.test',
  createdAt: '2026-10-01T00:00:00.000Z',
};
export const current: Issue = {
  id: '00000000-0000-4000-8000-000000000011',
  status: 'READY',
  issueDate: date,
  publishedAt: `${date}T10:00:00.000Z`,
  content: currentContent,
  feedback: {},
};

const dateOld = '2026-10-17';
export const historical: Issue = {
  id: '00000000-0000-4000-8000-000000000012',
  status: 'READY',
  issueDate: dateOld,
  publishedAt: `${dateOld}T10:00:00.000Z`,
  feedback: {},
  content: {
    ...current.content,
    schemaVersion: 1,
    issueDate: dateOld,
    issueNumber: 1,
    edition: undefined,
    frontPage: undefined,
    cover: { headline: 'Ekim araştırma sayısı', dek: 'Arşivdeki ilk sayı.', articleKey: 'a1' },
    toc: [{ kind: 'ARTICLE', key: 'a1', title: current.content.articles[0].headline }],
    articles: [
      {
        ...current.content.articles[0],
        body: undefined,
        format: undefined,
        notReported: undefined,
        keyFigures: undefined,
        sections: [
          {
            key: 'evidence',
            heading: 'Özetten çıkan bulgular',
            body: 'Tarihsel sayı içeriği. <em>Kaynak metni</em>',
          },
        ],
      },
    ],
    outlook: {
      ...current.content.outlook,
      mode: undefined,
      emergingDirections: undefined,
      contrasts: undefined,
    },
  },
};

export function summarize({ id, issueDate, publishedAt, content }: Issue): IssueSummary {
  return {
    id,
    issueDate,
    publishedAt,
    status: 'READY',
    issueNumber: content.issueNumber,
    coverHeadline: content.cover.headline,
    articleCount: content.articles.length,
  };
}
export const readyList = [summarize(historical), summarize(current)];

export const startingPreferences: Preferences = {
  reader: {
    userId: alice.id,
    language: 'tr',
    timezone: 'Europe/Istanbul',
    dailyEmailEnabled: true,
  },
  topics: [
    { userId: alice.id, topicKey: 'robotics', priority: 'HIGH', knowledgeLevel: 'INTERMEDIATE' },
    {
      userId: alice.id,
      topicKey: 'artificial-intelligence',
      priority: 'MEDIUM',
      knowledgeLevel: 'ADVANCED',
    },
  ],
  deliveryLocalTime: '08:00',
};

export const localCatalog: TopicCatalog = {
  topics: [
    { key: 'artificial-intelligence', labelTr: 'Yapay zekâ' },
    { key: 'machine-learning', labelTr: 'Makine öğrenmesi (ML)' },
    { key: 'natural-language-processing', labelTr: 'Doğal dil işleme (NLP)' },
    { key: 'radio-frequency', labelTr: 'Radyo frekansı (RF)' },
    { key: 'signal-processing', labelTr: 'Sinyal işleme' },
    { key: 'wireless-networking', labelTr: 'Kablosuz haberleşme ve ağlar' },
    { key: 'computer-vision', labelTr: 'Bilgisayarlı görü' },
    { key: 'embedded-edge-computing', labelTr: 'Gömülü sistemler ve uç bilişim' },
    { key: 'control-systems', labelTr: 'Kontrol sistemleri' },
    { key: 'computer-architecture', labelTr: 'Bilgisayar mimarisi' },
    { key: 'quantum-physics', labelTr: 'Kuantum fiziği' },
    { key: 'aerospace', labelTr: 'Havacılık ve uzay' },
    { key: 'satellite-remote-sensing', labelTr: 'Uydu sistemleri ve uzaktan algılama' },
    { key: 'medicine', labelTr: 'Tıp' },
    { key: 'robotics', labelTr: 'Robotik' },
    { key: 'climate-science', labelTr: 'İklim bilimi' },
  ],
  languages: ['tr'],
};
