import { Injectable, Logger } from '@nestjs/common';
import { ClaimLostError } from '../../../common/persistence/claim-lost.error';
import { AppConfig } from '../../../config/app.config';
import { ContentCoverage, PublicationStatus } from '../../../common/enum/research.enum';
import { fingerprint } from '../../../common/text/fingerprint';
import {
  findAbsenceInferences,
  findStudyScopeAbsenceClaims,
} from '../../../common/text/evidence-grounding';
import {
  describeUnsupportedClaims,
  findUnsupportedNumericClaims,
  textFields,
} from '../../../common/text/numeric-claims';
import { LlmService } from '../../../service/llm/llm.service';
import { LlmTask } from '../../../service/llm/llm.types';
import { KnowledgeLevel } from '../../account';
import type { ResearchPaperView } from '../../research';
import {
  ArticleFormat,
  ArticleVariantModel,
  EditorialArticleContent,
  GenerationStatus,
} from '../model/article-variant.model';
import { ArticleVariantRepositoryService } from '../repository/article-variant-repository.service';
import { PublicationError } from './publication-error';

/**
 * article-v2 (2026-11-27): evidence-grounding rules (reported / unknown / PaperMorning's
 * interpretation; no conclusions from unreported data; qualified comparisons) and the
 * `notReported` field. Bumping these changes every variant fingerprint, so variants written by
 * article-v1 are never reused for new issues; already published issues keep their frozen text.
 *
 * article-v3 (2026-11-28): scope of absence. With abstract-only coverage, something missing from
 * the abstract is written as "özette ele alınmıyor", never "bu çalışmada ele alınmıyor"; hypotheses
 * are marked as such. New fingerprints: v2 variants are not reused for new issues (papers are not
 * repeated across a reader's issues, so this costs no extra writing in practice).
 */
// v5 combines the approved evidence brief with the format-specific v4 schema.
export const ARTICLE_PROMPT_VERSION = 'article-v5';
export const ARTICLE_SCHEMA_VERSION = 3;

/** Per-format editorial budget. Upper word bounds reject runaway text; nothing is padded. */
export const FORMAT_RULES: Record<
  ArticleFormat,
  {
    words: [number, number];
    maxWords: number;
    maxTokens: number;
    notReported: number;
    glossary: number;
    keyFigures: number;
  }
> = {
  FULL_PAGE: {
    words: [300, 450],
    maxWords: 600,
    maxTokens: 4000,
    notReported: 3,
    glossary: 3,
    keyFigures: 3,
  },
  HALF_PAGE: {
    words: [150, 220],
    maxWords: 300,
    maxTokens: 2000,
    notReported: 2,
    glossary: 0,
    keyFigures: 0,
  },
};
/** Kept for callers of the v2/v3 API. */
export const MAX_NOT_REPORTED = FORMAT_RULES.FULL_PAGE.notReported;

const LEVEL_GUIDANCE: Record<KnowledgeLevel, string> = {
  [KnowledgeLevel.BEGINNER]:
    'Okur bu alana yeni. Teknik terimi ancak gerekiyorsa kullan ve ilk geçtiği yerde sade bir dille açıkla; ön bilgi varsayma. Basitleştirirken önemli farkları ve belirsizlikleri silme.',
  [KnowledgeLevel.INTERMEDIATE]:
    'Okur alanın temel kavramlarını biliyor. Yalnızca uzmanlık gerektiren terimleri açıkla; yeniliğe ve önceki yaklaşımlarla farkına odaklan.',
  [KnowledgeLevel.ADVANCED]:
    'Okur alanı iyi biliyor. Terimleri olduğu gibi kullanabilirsin; yeniliğe, karşılaştırma tabanına ve sınırlara odaklan, yine de rapor diline kaçma.',
};

export const ARTICLE_SYSTEM_PROMPT = `Sen PaperMorning'in bilim ve teknoloji muhabirisin. PaperMorning, okurun araştırma alanlarında bu hafta ne olduğunu yaklaşık 15 dakikada anlamasını sağlayan kişisel bir haftalık bilim gazetesidir. Türkçe yazıyorsun.

Kanıt kuralları (her şeyden önce gelir):
- Tek bilgi kaynağın verilen özgün özet ve yapılandırılmış analizdir. Analiz yalnızca özete dayanıyorsa ve bir noktada özetin ötesine geçiyor ya da özetle çelişiyorsa özete uy.
- Okur her cümlenin hangi türden olduğunu anlayabilmelidir: makalenin bildirdiği ("yazarlar ... bildiriyor"), bilinmeyen ("özette belirtilmiyor"), hipotez ("test edilmesi gereken bir olasılık") ve PaperMorning'in yorumu ("olabilir", yalnızca whyItMatters ve limitations içinde). Yazarların iddiasını "kanıtladı" diye değil "bildiriyor" diye aktar.
- Kapsam: "Analizin kapsamı: YALNIZCA ÖZET" ise yalnızca özeti biliyorsun. Özette geçmeyen bir konu makalede olmadığı anlamına gelmez: "bu çalışmada ele alınmıyor", "yazarlar test etmiyor" YAZMA; "özette ele alınmıyor", "özette belirtilmiyor" yaz. Örnek: "Simülasyondan gerçek robota aktarım bu çalışmada ele alınmıyor." yanlış; "Simülasyondan gerçek robota aktarım özette ele alınmıyor." doğru.
- Bildirilmeyen veriden sonuç çıkarma. Özet "on kombinasyonun dokuzunda konum hatası %15–60 azaldı" diyorsa "onuncu kombinasyonda iyileşme olmadı" ya da "yöntem bir durumda işe yaramadı" YAZMA; doğrusu "Kalan bir kombinasyonun sonucu özette belirtilmiyor."
- Karşılaştırma tabanı, örneklem, veri kümesi veya koşullar tanımlanmamışsa karşılaştırmayı nitele ve genelleme yapma. Sayı aralıklarını olduğu gibi aktar (ör. %15–60); en iyi değere indirgeme.
- Verilen metinlerde geçmeyen hiçbir sayıyı, deneyi, veri kümesini, karşılaştırmayı, alıntıyı veya kaynağı ekleme.
- Ön baskı (preprint) ise hakem değerlendirmesinden geçmediğini belirt; hakemli yayınsa bunu da söyle. Yalnızca özet okunduysa tam metni, şekilleri veya tabloları okuduğunu ima etme.

Gazete dili:
- Ciddi bir bilim ve teknoloji gazetesi gibi yaz: güçlü ama bilimsel olarak savunulabilir bir başlık, kısa ve açık paragraflar, doğal Türkçe, ölçülü sonuçlar, tutarlı terimler.
- Akademik rapor dili, denklem, aşırı teknik terim, tanıtım dili ("çığır açan", "devrim"), sansasyon ve kanıtsız öngörü kullanma. Aynı bilgiyi alanlar arasında tekrar etme.
- Tam sayfada, özet izin veriyorsa girdiyi, yöntemi ve çıktının kullanımını birbirine bağla. Bulgularda önce deney düzenini, sonra sonucu ver; varsa veri, örneklem, karşılaştırma tabanı, ölçüt, birim ve koşulları eşleştir. Simülasyon ve gerçek dünya bulgularını ayır. Yarım sayfada yalnızca ana bulguyu anlamak için gerekli ayrıntıları ver.
- Alt başlık yazma: alanlar (lede, context, contribution, findings, whyItMatters, limitations) okurun art arda okuyacağı paragraflardır; düzeni sayfa tasarımı belirler. HTML, Markdown, sayfa numarası veya görsel yönerge yazma.
- Kelime hedefi bir üst sınırdır, doldurulacak bir kota değildir: kaynak az şey söylüyorsa kısa yaz.

Biçimler (istekte hangisi verildiyse):
- FULL_PAGE (haftanın en önemli gelişmeleri, toplam 300–450 kelime): headline; lede (okuru içeri alan 2–3 cümlelik giriş); context (araştırmanın bağlamı: hangi sorun, neden zor); contribution (ana katkı); findings (bildirilen önemli bulgular); whyItMatters (neden önemli; yorum ise öyle işaretle); limitations (kanıtın sınırları). keyFigures: kaynakta açıkça geçen en fazla 3 dikkat çekici sayı (value: kaynaktaki sayı, label: kısa açıklama); uygun sayı yoksa boş dizi. glossary: yalnızca gerçekten gerekli en fazla 3 terim. notReported: okurun soracağı ama kaynakta yanıtı olmayan en fazla 3 kısa madde ("... özette belirtilmiyor").
- HALF_PAGE (önemli ikincil gelişmeler, toplam 150–220 kelime): headline; lede (gelişmenin kısa açıklaması); findings (ana bulgu); whyItMatters; limitations (ilgili belirsizlik veya sınır). notReported en fazla 2 madde. Bağlam, katkı, sayı kutusu ve terimler yok.
- teaser: kapak için tek cümle (en fazla 160 karakter); yazının en önemli bildirdiği gelişmeyi anlatır, sayı tekrarlamak zorunda değildir.`;

const STRING = { type: 'string' };
const GLOSSARY = {
  type: 'array',
  items: {
    type: 'object',
    properties: { term: STRING, explanation: STRING },
    required: ['term', 'explanation'],
    additionalProperties: false,
  },
};
const ARTICLE_SCHEMAS: Record<ArticleFormat, Record<string, unknown>> = {
  FULL_PAGE: {
    type: 'object',
    properties: {
      headline: STRING,
      lede: STRING,
      context: STRING,
      contribution: STRING,
      findings: STRING,
      whyItMatters: STRING,
      limitations: STRING,
      keyFigures: {
        type: 'array',
        items: {
          type: 'object',
          properties: { value: STRING, label: STRING },
          required: ['value', 'label'],
          additionalProperties: false,
        },
      },
      glossary: GLOSSARY,
      notReported: { type: 'array', items: STRING },
      teaser: STRING,
    },
    required: [
      'headline',
      'lede',
      'context',
      'contribution',
      'findings',
      'whyItMatters',
      'limitations',
      'keyFigures',
      'glossary',
      'notReported',
      'teaser',
    ],
    additionalProperties: false,
  },
  HALF_PAGE: {
    type: 'object',
    properties: {
      headline: STRING,
      lede: STRING,
      findings: STRING,
      whyItMatters: STRING,
      limitations: STRING,
      notReported: { type: 'array', items: STRING },
      teaser: STRING,
    },
    required: [
      'headline',
      'lede',
      'findings',
      'whyItMatters',
      'limitations',
      'notReported',
      'teaser',
    ],
    additionalProperties: false,
  },
};

/**
 * Writes or reuses the reader-level narration of a shared analysis. Reuse key: analysis
 * fingerprint + language + knowledge level + model/prompt/schema. Two readers with the same
 * language and level share one variant; Sonnet is called only for a missing variant.
 */
@Injectable()
export class ArticleWritingService {
  private readonly logger = new Logger(ArticleWritingService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly llm: LlmService,
    private readonly variants: ArticleVariantRepositoryService,
  ) {}

  /** A variant claim outlives the longest bounded Claude call, so a healthy writer keeps it. */
  leaseSeconds(): number {
    const callBoundSeconds = Math.ceil(this.llm.maxCallDurationMs() / 1000);
    return Math.max(this.config.publication.leaseSeconds, callBoundSeconds + 60);
  }

  /** The format is part of the reuse key: a FULL_PAGE and a HALF_PAGE article never collide. */
  fingerprintFor(
    view: ResearchPaperView,
    language: string,
    level: KnowledgeLevel,
    format: ArticleFormat = 'FULL_PAGE',
  ): string {
    return fingerprint({
      analysisId: view.analysisId,
      analysisFingerprint: view.analysisFingerprint,
      language,
      knowledgeLevel: level,
      format,
      model: this.llm.modelFor(LlmTask.ARTICLE_WRITING),
      promptVersion: ARTICLE_PROMPT_VERSION,
      schemaVersion: ARTICLE_SCHEMA_VERSION,
    });
  }

  /** A completed variant exists: writing this article costs nothing. */
  async isCached(
    view: ResearchPaperView,
    language: string,
    level: KnowledgeLevel,
    format: ArticleFormat,
  ): Promise<boolean> {
    const existing = await this.variants.findByFingerprint(
      this.fingerprintFor(view, language, level, format),
    );
    return existing?.status === GenerationStatus.COMPLETED;
  }

  /** The worst-case cost the budget would reserve for writing this article (USD). */
  worstCaseCostUsd(view: ResearchPaperView, level: KnowledgeLevel, format: ArticleFormat): number {
    return this.llm.worstCaseCostUsd(this.request(view, level, format));
  }

  private request(view: ResearchPaperView, level: KnowledgeLevel, format: ArticleFormat) {
    return {
      task: LlmTask.ARTICLE_WRITING,
      system: ARTICLE_SYSTEM_PROMPT,
      schema: ARTICLE_SCHEMAS[format],
      maxTokens: FORMAT_RULES[format].maxTokens,
      prompt: buildArticlePrompt(view, level, format),
    };
  }

  async getOrWrite(
    view: ResearchPaperView,
    language: string,
    level: KnowledgeLevel,
    format: ArticleFormat = 'FULL_PAGE',
    options: { waitMs?: number; pollMs?: number } = {},
  ): Promise<ArticleVariantModel> {
    const generationFingerprint = this.fingerprintFor(view, language, level, format);
    const existing = await this.variants.findByFingerprint(generationFingerprint);
    if (existing?.status === GenerationStatus.COMPLETED) return existing;
    if (!this.llm.isAvailable()) {
      throw new PublicationError(
        'NOT_CONFIGURED',
        'ANTHROPIC_API_KEY is not configured; article not written',
        true,
      );
    }

    const claim = await this.variants.claim({
      analysisId: view.analysisId,
      analysisFingerprint: view.analysisFingerprint,
      language,
      knowledgeLevel: level,
      generationFingerprint,
      sourceReferences: view.sourceReferences,
      coverage: view.coverage,
      publicationStatus: view.publicationStatus,
      model: this.llm.modelFor(LlmTask.ARTICLE_WRITING),
      promptVersion: ARTICLE_PROMPT_VERSION,
      schemaVersion: ARTICLE_SCHEMA_VERSION,
      leaseSeconds: this.leaseSeconds(),
    });
    if (claim.outcome !== 'CLAIMED') {
      return claim.outcome === 'COMPLETED'
        ? claim.variant
        : this.waitForOther(claim.variant, options);
    }

    try {
      const result = await this.llm.generateJson(this.request(view, level, format));
      const content = validateArticle(result.data, groundingSourcesOf(view), language, format);
      return await this.variants.complete(claim.variant.id, claim.claimToken, {
        content,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costUsd: result.costUsd,
      });
    } catch (error) {
      if (error instanceof ClaimLostError)
        return this.afterLostClaim(claim.variant, error, options);
      const failure = PublicationError.from(error);
      this.logger.warn(
        `Article variant ${generationFingerprint.slice(0, 12)} failed: ${failure.kind}: ${failure.message}`,
      );
      const recorded = await this.variants.fail(
        claim.variant.id,
        claim.claimToken,
        failure.kind,
        failure.message,
        failure.retryable,
      );
      if (!recorded) {
        return this.afterLostClaim(
          claim.variant,
          new ClaimLostError(`Article variant ${claim.variant.id}`),
          options,
        );
      }
      throw failure;
    }
  }

  /** A newer writer owns the variant: use its result instead of our discarded one. */
  private async afterLostClaim(
    claimed: ArticleVariantModel,
    error: ClaimLostError,
    options: { waitMs?: number; pollMs?: number },
  ): Promise<ArticleVariantModel> {
    this.logger.warn(error.message);
    return this.waitForOther((await this.variants.findById(claimed.id)) ?? claimed, options);
  }

  private async waitForOther(
    busy: ArticleVariantModel,
    { waitMs = 120_000, pollMs = 1_000 }: { waitMs?: number; pollMs?: number },
  ): Promise<ArticleVariantModel> {
    const deadline = Date.now() + waitMs;
    let current = busy;
    for (let first = true; first || Date.now() < deadline; first = false) {
      if (!first) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        current = (await this.variants.findById(busy.id)) ?? current;
      }
      if (current.status === GenerationStatus.COMPLETED) return current;
      if (current.status === GenerationStatus.FAILED) {
        throw new PublicationError(
          current.errorKind ?? 'WRITING_FAILED',
          current.errorMessage ?? 'Article writing failed',
          current.retryable,
        );
      }
    }
    throw new PublicationError(
      'IN_PROGRESS',
      'Article variant is being written by another worker',
      true,
    );
  }
}

/**
 * Source material for the deterministic checks. Numbers may come from the title, abstract or
 * analysis. For "what does the source say about the unreported cases" the authority is the
 * abstract when the analysis itself was written from the abstract only (the analysis is derived
 * text and must not license claims the abstract does not make).
 */
export function groundingSourcesOf(view: ResearchPaperView): GroundingSources {
  const primary = `${view.title}\n${view.abstract ?? ''}`;
  const numbers = `${primary}\n${JSON.stringify(view.analysis)}`;
  const abstractOnly = view.coverage === ContentCoverage.ABSTRACT_ONLY;
  return { numbers, statements: abstractOnly ? primary : numbers, abstractOnly };
}

export interface GroundingSources {
  numbers: string;
  statements: string;
  /** Only the abstract was read: "not in the abstract" must never become "not in the study". */
  abstractOnly?: boolean;
}

export function buildArticlePrompt(
  view: ResearchPaperView,
  level: KnowledgeLevel,
  format: ArticleFormat = 'FULL_PAGE',
): string {
  const status =
    view.publicationStatus === PublicationStatus.PREPRINT
      ? 'Ön baskı (preprint), hakem değerlendirmesinden geçmemiş'
      : view.publicationStatus === PublicationStatus.PEER_REVIEWED
        ? 'Hakemli dergide yayımlanmış'
        : 'Yayın durumu bilinmiyor';
  const abstractOnly = view.coverage === ContentCoverage.ABSTRACT_ONLY;
  const [min, max] = FORMAT_RULES[format].words;
  return [
    `Biçim: ${format} (${format === 'FULL_PAGE' ? 'tam sayfa' : 'yarım sayfa'}, toplam en fazla ${max} kelime; hedef ${min}–${max}, doldurmak için yazma)`,
    `Okur düzeyi: ${level}. ${LEVEL_GUIDANCE[level]}`,
    '',
    `Makale başlığı: ${view.title}`,
    `Yayın durumu: ${status}`,
    `Analizin kapsamı: ${abstractOnly ? 'YALNIZCA ÖZET (tam metin okunmadı; özet birincil kaynaktır)' : 'Tam metin'}`,
    '',
    'Özgün özet (birincil kaynak):',
    view.abstract ?? '(özet yok)',
    '',
    'Yapılandırılmış bilimsel analiz (özetten türetilmiştir; özetle çelişirse özete uy):',
    JSON.stringify(view.analysis, null, 2),
  ].join('\n');
}

const wordCount = (text: string | null): number =>
  text ? text.split(/\s+/).filter(Boolean).length : 0;

/** Body words the reader reads (headline, teaser and boxes excluded). */
export function articleWordCount(content: EditorialArticleContent): number {
  return [
    content.lede,
    content.context,
    content.contribution,
    content.findings,
    content.whyItMatters,
    content.limitations,
  ].reduce((sum, part) => sum + wordCount(part), 0);
}

/**
 * Validates a format-specific article response for its format. Fields the format does not have are dropped
 * (never a paid retry for an extra field); missing required text, runaway length, ungrounded
 * numbers, conclusions about unreported cases and study-scope absence claims are rejected
 * (retryable VALIDATION_FAILED).
 */
export function validateArticle(
  data: unknown,
  sources: GroundingSources,
  language = 'tr',
  format: ArticleFormat = 'FULL_PAGE',
): EditorialArticleContent {
  const fail = (message: string): never => {
    throw new PublicationError('VALIDATION_FAILED', `Article output invalid: ${message}`, true);
  };
  if (typeof data !== 'object' || data === null) fail('not an object');
  const d = data as Record<string, unknown>;
  const rules = FORMAT_RULES[format];
  const full = format === 'FULL_PAGE';
  // Generous field caps (bounded by maxTokens anyway): the word limit below must see runaway text
  // and reject it, not a silently truncated paragraph.
  const text = (value: unknown, field: string, max = 8000): string =>
    typeof value === 'string' && value.trim()
      ? value.trim().slice(0, max)
      : fail(`${field} is empty`);
  const list = (value: unknown, max: number, length = 300): string[] =>
    (Array.isArray(value) ? value : [])
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .slice(0, max)
      .map((item) => item.trim().slice(0, length));

  const content: EditorialArticleContent = {
    format,
    headline: text(d.headline, 'headline', 200),
    lede: text(d.lede, 'lede', 1200),
    context: full ? text(d.context, 'context') : null,
    contribution: full ? text(d.contribution, 'contribution') : null,
    findings: text(d.findings, 'findings'),
    whyItMatters: text(d.whyItMatters, 'whyItMatters', 1500),
    limitations: text(d.limitations, 'limitations', 1500),
    keyFigures: (Array.isArray(d.keyFigures) ? (d.keyFigures as Record<string, unknown>[]) : [])
      .slice(0, rules.keyFigures)
      .map((k, i) => ({
        value: text(k?.value, `keyFigures[${i}].value`, 40),
        label: text(k?.label, `keyFigures[${i}].label`, 120),
      })),
    notReported: list(d.notReported, rules.notReported),
    glossary: (Array.isArray(d.glossary) ? (d.glossary as Record<string, unknown>[]) : [])
      .slice(0, rules.glossary)
      .map((g, i) => ({
        term: text(g?.term, `glossary[${i}].term`, 100),
        explanation: text(g?.explanation, `glossary[${i}].explanation`, 500),
      })),
    teaser: text(d.teaser, 'teaser', 400),
  };
  if (content.teaser.length > 220) fail(`teaser is ${content.teaser.length} characters (max 220)`);
  const bad = content.keyFigures.find((k) => !/\d/.test(k.value));
  if (bad) fail(`keyFigures value "${bad.value}" is not a number`);
  const words = articleWordCount(content);
  if (words > rules.maxWords) {
    fail(
      `${format} body has ${words} words (target ${rules.words.join('–')}, max ${rules.maxWords})`,
    );
  }

  // Turkish output ("470.000", "470 bin", "42,8") is compared by value with the English source.
  const unsupported = findUnsupportedNumericClaims(
    textFields(content, new Set(['format'])),
    sources.numbers,
    language === 'tr' ? 'tr' : 'en',
  );
  if (unsupported.length > 0)
    fail(`numbers not present in the analysis/abstract: ${describeUnsupportedClaims(unsupported)}`);
  const absence = findAbsenceInferences(articleTexts(content), sources.statements);
  if (absence.length > 0) {
    fail(
      `conclusion drawn from data the source does not report (${absence[0].partition} reported): "${absence[0].sentence.slice(0, 200)}"`,
    );
  }
  if (sources.abstractOnly) {
    const [overreach] = findStudyScopeAbsenceClaims(articleTexts(content));
    if (overreach) {
      fail(
        `absence in the abstract stated as absence in the study (write "özette ..."): "${overreach.slice(0, 200)}"`,
      );
    }
  }
  return content;
}

function articleTexts(content: EditorialArticleContent): string[] {
  return [
    content.headline,
    content.lede,
    content.context ?? '',
    content.contribution ?? '',
    content.findings,
    content.whyItMatters,
    content.limitations,
    content.teaser,
    ...content.keyFigures.map((k) => `${k.value} ${k.label}`),
    ...content.glossary.map((g) => g.explanation),
    ...content.notReported,
  ].filter(Boolean);
}
