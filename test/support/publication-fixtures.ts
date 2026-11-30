import { INestApplication } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { findTopic } from '../../src/common/topic/topic-catalog';
import { KnowledgeLevel, TopicPriority } from '../../src/domain/account';
import { AccountService } from '../../src/domain/account/service/account.service';
import { PreferenceService } from '../../src/domain/account/service/preference.service';
import type { ArticleFormat } from '../../src/domain/publication/model/article-variant.model';
import { PaperAnalysisService } from '../../src/domain/research/service/paper-analysis.service';
import { PaperScreeningService } from '../../src/domain/research/service/paper-screening.service';
import { ResearchDiscoveryService } from '../../src/domain/research/service/research-discovery.service';
import { cannedAnalysis, FakeResponse } from './fake-anthropic';
import { academicRecord } from './research-fixtures';

export type TaskName = 'ANALYSIS' | 'ARTICLE' | 'OUTLOOK' | 'OUTLOOK_REPAIR' | 'SCREENING';

export function taskOf(params: Anthropic.MessageCreateParamsNonStreaming): TaskName {
  const system = typeof params.system === 'string' ? params.system : JSON.stringify(params.system);
  if (system.startsWith('You are a careful scientific analyst')) return 'ANALYSIS';
  if (system.startsWith('Sen PaperMorning kapanış raporu düzeltme')) return 'OUTLOOK_REPAIR';
  if (system.includes('Ufuk Raporu')) return 'OUTLOOK';
  if (system.includes('bilim ve teknoloji muhabirisin')) return 'ARTICLE';
  return 'SCREENING';
}

/** Which article-v4 format the request asks for ("Biçim: HALF_PAGE ..."). */
export function formatOfPrompt(params: Anthropic.MessageCreateParamsNonStreaming): ArticleFormat {
  return /Biçim: HALF_PAGE/.test(JSON.stringify(params.messages)) ? 'HALF_PAGE' : 'FULL_PAGE';
}

/** A valid article-v4 response for the given format (no numbers: nothing to ground). */
export function cannedArticle(
  headline = 'Robotlar daha az hesapla öğreniyor',
  format: ArticleFormat = 'FULL_PAGE',
): Record<string, unknown> {
  const half = {
    headline,
    lede: 'Yeni bir eğitim yöntemi, robotların aynı işi daha az hesaplamayla öğrenebileceğini gösteriyor.',
    findings: 'Yazarlar, özetteki karşılaştırmada verimlilikte bir iyileşme bildiriyor.',
    whyItMatters: 'Daha ucuz eğitim, robot öğrenimini daha fazla laboratuvara açabilir.',
    limitations: 'Analiz yalnızca özete dayanıyor; çalışma hakemsiz bir ön baskı.',
    notReported: [],
    teaser: 'Robotlar aynı işi daha az hesaplamayla öğrenebilir.',
  };
  if (format === 'HALF_PAGE') return half;
  return {
    ...half,
    context: 'Robot eğitimi pahalı: her yeni görev büyük hesaplama bütçeleri gerektiriyor.',
    contribution: 'Çalışma yeni bir eğitim prosedürü öneriyor.',
    keyFigures: [],
    glossary: [{ term: 'pekiştirmeli öğrenme', explanation: 'Deneme-yanılma ile öğrenme.' }],
  };
}

export function cannedOutlook(
  paperKeys: string[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const keys = paperKeys.length > 0 ? paperKeys : ['P1'];
  return {
    synthesis: { statement: 'Çalışmalar daha verimli öğrenmeye işaret ediyor.', paperKeys: keys },
    emergingDirections: [
      {
        statement: 'Hesaplama açısından verimli eğitim yöntemleri öne çıkıyor.',
        kind: 'OBSERVATION',
        evidenceStrength: 'MODERATE',
        paperKeys: keys,
      },
    ],
    weekOverview: {
      statement: 'Bu hafta robot öğreniminde verimlilik öne çıktı.',
      paperKeys: keys.slice(0, 2),
    },
    evidence: [
      { statement: 'Yazarlar daha düşük hesaplama maliyeti bildiriyor.', paperKeys: [keys[0]] },
    ],
    inferences: [
      { statement: 'Bu eğilim farklı görevlerde de geçerli olabilir.', paperKeys: keys },
    ],
    contrasts:
      keys.length >= 2
        ? [
            {
              statement:
                'İlişki: Çalışmalar aynı verimlilik sorununu farklı yöntemlerle ele alıyor.',
              paperKeys: keys.slice(0, 2),
            },
          ]
        : [],
    academicOpportunities: [
      {
        question: 'Kazanç farklı ortamlarda korunuyor mu?',
        hypothesis: 'Verimlilik kazancı görev çeşitliliğiyle azalır.',
        firstExperiment: 'Aynı bütçeyle tekrarlanabilir bir karşılaştırma kurmak.',
        metrics: ['başarı oranı', 'toplam hesaplama'],
        risks: 'Laboratuvar sonuçları sahaya taşınmayabilir.',
        paperKeys: [keys[0]],
      },
    ],
    industryOpportunities: [
      {
        idea: 'Depo robotlarında küçük bir pilot',
        need: 'Eğitim maliyetini azaltmak',
        pilot: 'Tek bir görevde kontrollü deneme',
        metrics: ['gecikme', 'hata oranı'],
        barriers: ['güvenlik', 'entegrasyon maliyeti'],
        maturity: 'RESEARCH',
        paperKeys: [keys[0]],
      },
    ],
    development: {
      direction: 'Verimlilik odaklı yöntemler güçleniyor.',
      uncertainties: ['Ölçek belirsiz.'],
      falsifiers: ['Bağımsız tekrar başarısız olursa.'],
    },
    nextStep: {
      action: 'Küçük bir iş yükünde karşılaştırma yapın.',
      measure: 'Görev başarı oranı',
    },
    insufficientEvidence: { academic: null, industry: null, synthesis: null },
    teaser: 'En güçlü fikir: aynı bütçeyle tekrarlanabilir bir verimlilik karşılaştırması.',
    ...overrides,
  };
}

/**
 * The provider-facing (schema 4) form of a report-shaped canned Outlook: what the fake Claude
 * returns; production normalizes it back (normalizeOutlookResponse).
 */
export function outlookResponse(report: Record<string, unknown>): Record<string, unknown> {
  type Claim = { statement: string; paperKeys: string[] };
  const claims = (section: string, list: unknown) =>
    ((list as Claim[] | undefined) ?? []).map((c) => ({
      section,
      statement: c.statement,
      paperKeys: c.paperKeys,
      kind: '',
      evidenceStrength: '',
    }));
  const directions = (
    (report.emergingDirections as (Claim & { kind: string; evidenceStrength: string })[]) ?? []
  ).map((d) => ({ section: 'DIRECTION', ...d }));
  const academic = (report.academicOpportunities as Record<string, unknown>[]) ?? [];
  const industry = (report.industryOpportunities as Record<string, unknown>[]) ?? [];
  const development = (report.development as Record<string, unknown>) ?? {};
  const nextStep = (report.nextStep as Record<string, unknown>) ?? {};
  const gaps = (report.insufficientEvidence as Record<string, string | null>) ?? {};
  return {
    claims: [
      ...claims('SYNTHESIS', [report.synthesis]),
      ...claims('WEEK_OVERVIEW', report.weekOverview ? [report.weekOverview] : []),
      ...claims('EVIDENCE', report.evidence),
      ...claims('INFERENCE', report.inferences),
      ...claims('CONTRAST', report.contrasts),
      ...directions,
    ],
    opportunities: [
      ...academic.map((o) => ({
        track: 'ACADEMIC',
        title: o.question,
        rationale: o.hypothesis,
        firstStep: o.firstExperiment,
        metrics: o.metrics,
        risks: [o.risks],
        maturity: '',
        paperKeys: o.paperKeys,
      })),
      ...industry.map((o) => ({
        track: 'INDUSTRY',
        title: o.idea,
        rationale: o.need,
        firstStep: o.pilot,
        metrics: o.metrics,
        risks: o.barriers,
        maturity: o.maturity,
        paperKeys: o.paperKeys,
      })),
    ],
    direction: development.direction,
    uncertainties: development.uncertainties,
    falsifiers: development.falsifiers,
    nextAction: nextStep.action,
    nextMeasure: nextStep.measure,
    teaser: report.teaser,
    gapAcademic: gaps.academic ?? '',
    gapIndustry: gaps.industry ?? '',
    gapSynthesis: gaps.synthesis ?? '',
  };
}

/** Fake Claude that answers every PaperMorning task with schema-valid canned output. */
export function routingHandler(
  overrides: Partial<
    Record<
      TaskName,
      (params: Anthropic.MessageCreateParamsNonStreaming) => FakeResponse | Promise<FakeResponse>
    >
  > = {},
) {
  return (
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): FakeResponse | Promise<FakeResponse> => {
    const task = taskOf(params);
    if (overrides[task]) return overrides[task](params);
    const prompt = JSON.stringify(params.messages);
    switch (task) {
      case 'ANALYSIS':
        return { data: cannedAnalysis() };
      case 'ARTICLE':
        return { data: cannedArticle(undefined, formatOfPrompt(params)) };
      case 'OUTLOOK':
        return {
          data: outlookResponse(
            cannedOutlook([
              ...new Set([...prompt.matchAll(/\\"paperKey\\": \\"(P\d+)\\"/g)].map((m) => m[1])),
            ]),
          ),
        };
      case 'OUTLOOK_REPAIR':
        return { data: { edits: [] } }; // tests that expect a repair provide their own
      default:
        return { data: { relevant: true, relevanceScore: 0.5, reason: 'relevant' } };
    }
  };
}

let counter = 0;

/** Real Research pipeline (discovery -> screening -> analysis) for one paper on one topic. */
export async function seedAnalyzedPaper(
  app: INestApplication,
  topicKey: string,
  overrides: {
    title?: string;
    publishedAt?: string;
    abstractSuffix?: string;
    authors?: string[];
  } = {},
): Promise<{ versionId: string; analysisId: string; paperId: string }> {
  counter++;
  const topic = findTopic(topicKey)!;
  const id = `2611.${String(10000 + counter)}`;
  const { version } = await app.get(ResearchDiscoveryService).storeRecord(
    academicRecord({
      sourceRecordId: `${id}v1`,
      arxivId: id,
      title: overrides.title ?? `${topic.keywords[0]} study ${counter}`,
      ...(overrides.authors ? { authors: overrides.authors } : {}),
      categories: topic.arxivCategories,
      publishedAt: overrides.publishedAt ?? '2026-11-20',
      landingUrl: `https://arxiv.org/abs/${id}v1`,
      abstract: `We study ${topic.keywords[0]} in setting ${counter}. On 12 tasks it reduces training compute by 35% compared with a strong baseline while matching success rates.${overrides.abstractSuffix ?? ''}`,
    }),
  );
  await app.get(PaperScreeningService).screen(topic, [version.id], 50);
  const outcome = await app.get(PaperAnalysisService).analyze(version.id);
  if (outcome.status !== 'COMPLETED')
    throw new Error(`seed analysis failed: ${JSON.stringify(outcome)}`);
  return { versionId: version.id, analysisId: outcome.analysis.id, paperId: version.paperId };
}

export async function createReader(
  app: INestApplication,
  username: string,
  topics: { topicKey: string; priority: TopicPriority; knowledgeLevel: KnowledgeLevel }[],
  options: { dailyEmailEnabled?: boolean; timezone?: string } = {},
): Promise<string> {
  const user = await app
    .get(AccountService)
    .register({ username, email: `${username}@example.org`, password: 'long-enough-password' });
  await app.get(PreferenceService).replaceForUser(user.id, {
    language: 'tr',
    timezone: options.timezone ?? 'Europe/Istanbul',
    dailyEmailEnabled: options.dailyEmailEnabled ?? false,
    topics,
  });
  return user.id;
}
