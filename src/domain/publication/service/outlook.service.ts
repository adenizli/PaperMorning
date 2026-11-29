import { Injectable, Logger } from '@nestjs/common';
import { ContentCoverage, PublicationStatus } from '../../../common/enum/research.enum';
import { ClaimLostError } from '../../../common/persistence/claim-lost.error';
import { AppConfig } from '../../../config/app.config';
import { fingerprint } from '../../../common/text/fingerprint';
import {
  explicitNegativesOf,
  findAbsenceInferences,
  licensedByExplicitNegative,
  splitSentences,
  studyScopeViolations,
} from '../../../common/text/evidence-grounding';
import {
  describeUnsupportedClaims,
  findUnsupportedNumericClaims,
} from '../../../common/text/numeric-claims';
import { LlmService } from '../../../service/llm/llm.service';
import { LlmTask } from '../../../service/llm/llm.types';
import type { KnowledgeLevel } from '../../account';
import type { ResearchPaperView } from '../../research';
import type {
  AcademicOpportunity,
  DirectionKind,
  EmergingDirection,
  EvidenceStrength,
  IndustryOpportunity,
  OutlookClaim,
  OutlookMaturity,
  OutlookMode,
  OutlookReportModel,
} from '../model/outlook-report.model';
import { GenerationStatus } from '../model/article-variant.model';
import { IssueRepositoryService } from '../repository/issue-repository.service';
import {
  OutlookGenerationRecord,
  OutlookGenerationRepositoryService,
  MAX_OUTLOOK_ATTEMPTS,
} from '../repository/outlook-generation-repository.service';
import { PublicationError } from './publication-error';
import { FEEDBACK_WORST_CASE, feedbackSection, issuesFromFailure } from './validation-feedback';

/**
 * outlook-v2 (2026-11-27): separate single-study / cross-study instructions, evidence-grounding
 * rules, `contrasts`, and per-mode item limits. Part of the fingerprint, so v1 reports are never
 * reused for new issues; reports frozen into published issues are untouched.
 *
 * outlook-v3 (2026-11-28): scope of absence for abstract-only sources ("özette ele alınmıyor"),
 * and explicit cross-study duties: relationships, agreements and disagreements as labelled
 * contrasts, research gaps, no fabricated consensus. Schema unchanged.
 *
 * outlook-v4 (newspaper editions): organized as the big picture, emerging directions (each an
 * observation, hypothesis or prediction with an evidence strength), academic and industrial
 * opportunities, and uncertainties / counterarguments; plus the week's overview for the front
 * page. Schema 3 adds `emergingDirections` and `weekOverview`; same single Claude call.
 */
/**
 * outlook-v5 / schema 4 (2026-11-29): the provider rejected the schema-3 response format
 * ("The compiled grammar is too large", HTTP 400). Same sections, same report model, same checks;
 * the provider-facing schema is flat: one uniform `claims` list (section-tagged), one uniform
 * `opportunities` list (track-tagged) and plain strings, with no enums and no null unions. The
 * response is normalized deterministically into OutlookReportModel and validated as before.
 * One Claude call per report; `medium` effort where the model supports it.
 */
export const OUTLOOK_PROMPT_VERSION = 'outlook-v5';
export const OUTLOOK_SCHEMA_VERSION = 4;
/** Outlook contracts the provider rejected for grammar size (resumable, see publication). */
export const OBSOLETE_OUTLOOK_CONTRACTS: readonly {
  promptVersion: string;
  schemaVersion: number;
}[] = [{ promptVersion: 'outlook-v4', schemaVersion: 3 }];
/** The provider's rejection of a response schema whose grammar is too large. */
export const GRAMMAR_TOO_LARGE = /compiled grammar is too large/i;
export const OUTLOOK_EFFORT = 'medium' as const;
/**
 * Validation contract of the report (independent of prompt and provider schema):
 * - (none) until 2026-11-29: grounding against the pooled sources of all papers;
 * - citation-1: citation-aware grounding (each claim against the papers it cites; see
 *   checkCitedGrounding). Part of the current fingerprint only, so the fingerprints of earlier
 *   contracts (and the obsolete-v4 rejection lookup) are unchanged.
 */
export const OUTLOOK_VALIDATION_VERSION = 'citation-1';
/** The outlook-v5 contract before citation-aware grounding (its failures feed retry feedback). */
export const POOLED_VALIDATION_CONTRACT = { promptVersion: 'outlook-v5', schemaVersion: 4 };

export interface OutlookContract {
  promptVersion: string;
  schemaVersion: number;
  validationVersion?: string;
}
const CURRENT_CONTRACT: OutlookContract = {
  promptVersion: OUTLOOK_PROMPT_VERSION,
  schemaVersion: OUTLOOK_SCHEMA_VERSION,
  validationVersion: OUTLOOK_VALIDATION_VERSION,
};
const DIRECTION_KINDS: DirectionKind[] = ['OBSERVATION', 'HYPOTHESIS', 'PREDICTION'];
const STRENGTHS: EvidenceStrength[] = ['STRONG', 'MODERATE', 'LIMITED'];
export const OUTLOOK_TITLE = 'Ufuk Raporu — Araştırma ve Uygulama Fırsatları';
const MATURITIES: OutlookMaturity[] = ['RESEARCH', 'EARLY_PROTOTYPE', 'FIELD_TESTED'];
export const SINGLE_PAPER_NOTE =
  'Bu sayıda yalnızca tek bir çalışma bulunduğundan makaleler arası sentez kurulamadı; aşağıdaki değerlendirme tek kaynağa dayanır.';

/** Item limits per mode. Extra items are dropped deterministically (no paid regeneration). */
export const OUTLOOK_LIMITS: Record<
  OutlookMode,
  {
    evidence: number;
    inferences: number;
    contrasts: number;
    academic: number;
    industry: number;
    uncertainties: number;
    falsifiers: number;
    listItems: number;
    directions: number;
  }
> = {
  SINGLE_STUDY: {
    evidence: 3,
    inferences: 2,
    contrasts: 0,
    academic: 2,
    industry: 1,
    uncertainties: 3,
    falsifiers: 2,
    listItems: 3,
    directions: 2,
  },
  CROSS_STUDY: {
    evidence: 6,
    inferences: 4,
    contrasts: 4,
    academic: 3,
    industry: 2,
    uncertainties: 4,
    falsifiers: 3,
    listItems: 4,
    directions: 4,
  },
};

export function outlookModeFor(paperCount: number): OutlookMode {
  return paperCount < 2 ? 'SINGLE_STUDY' : 'CROSS_STUDY';
}

export interface OutlookPaper {
  paperKey: string;
  view: ResearchPaperView;
}

const STRING = { type: 'string' };
const STRINGS = { type: 'array', items: STRING };
/** Claim sections of the flat schema and where they land in OutlookReportModel. */
export const CLAIM_SECTIONS = [
  'SYNTHESIS',
  'WEEK_OVERVIEW',
  'EVIDENCE',
  'INFERENCE',
  'CONTRAST',
  'DIRECTION',
] as const;
export const OPPORTUNITY_TRACKS = ['ACADEMIC', 'INDUSTRY'] as const;

/**
 * Provider-facing response schema (schema 4): two uniform item types and plain strings. Section,
 * track, kind, strength and maturity are plain strings checked locally (no enums), and "no
 * reason" is an empty string (no null unions).
 */
export const OUTLOOK_SCHEMA = {
  type: 'object',
  properties: {
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          section: STRING,
          statement: STRING,
          paperKeys: STRINGS,
          kind: STRING,
          evidenceStrength: STRING,
        },
        required: ['section', 'statement', 'paperKeys', 'kind', 'evidenceStrength'],
        additionalProperties: false,
      },
    },
    opportunities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          track: STRING,
          title: STRING,
          rationale: STRING,
          firstStep: STRING,
          metrics: STRINGS,
          risks: STRINGS,
          maturity: STRING,
          paperKeys: STRINGS,
        },
        required: [
          'track',
          'title',
          'rationale',
          'firstStep',
          'metrics',
          'risks',
          'maturity',
          'paperKeys',
        ],
        additionalProperties: false,
      },
    },
    direction: STRING,
    uncertainties: STRINGS,
    falsifiers: STRINGS,
    nextAction: STRING,
    nextMeasure: STRING,
    teaser: STRING,
    gapAcademic: STRING,
    gapIndustry: STRING,
    gapSynthesis: STRING,
  },
  required: [
    'claims',
    'opportunities',
    'direction',
    'uncertainties',
    'falsifiers',
    'nextAction',
    'nextMeasure',
    'teaser',
    'gapAcademic',
    'gapIndustry',
    'gapSynthesis',
  ],
  additionalProperties: false,
};

const single = OUTLOOK_LIMITS.SINGLE_STUDY;
const cross = OUTLOOK_LIMITS.CROSS_STUDY;

export const OUTLOOK_SYSTEM_PROMPT = `Sen PaperMorning'in kapanış bölümü "Ufuk Raporu"nu Türkçe yazıyorsun. PaperMorning kişisel bir haftalık bilim gazetesidir; Ufuk Raporu onun en önemli bölümüdür. Makaleleri tek tek yeniden özetlemez: seçilen araştırmaları birlikte yorumlar, yönleri ve fırsatları ölçülü bir dille tartışır.

Kanıt kuralları:
- Yalnızca verilen özetleri ve yapılandırılmış analizleri kullan. Her esaslı araştırma iddiası ve her öneri paperKeys alanında verilen anahtarlardan (P1, P2, ...) en az birine dayanmalı. Başka kaynak uydurma.
- Gözlem, hipotez ve öngörüyü ayır. EVIDENCE iddiaları yalnızca kaynakların gerçekten bildirdiği bulgulardır ("yazarlar ... bildiriyor"). INFERENCE iddiaları PaperMorning'in yorumudur ve kanıtlanmış sonuç gibi yazılmaz. Öneriler (akademik/sektörel fırsatlar, nextAction) ayrıca önerdir.
- Bildirilmeyen veriden sonuç çıkarma: kaynak "on kombinasyonun dokuzunda iyileşme" diyorsa onuncu hakkında hiçbir şey bilinmez; "kalan bir kombinasyonun sonucu belirtilmiyor" de.
- Karşılaştırma tabanı, örneklem, veri kümesi veya deney koşulları belirtilmemişse karşılaştırmaları nitele ve genelleme yapma. Ön baskı ve yalnızca özete dayanan analizlerde kesinlik düzeyini düşür ve bunu belirsizlikler arasında an. Hakemli yayın ile ön baskıyı ayırt et.
- Analizlerde ve özetlerde geçmeyen hiçbir sayıyı yazma; yalnızca yer doldurmak için istatistik tekrarlama.
- Kapsam: coverage "ABSTRACT_ONLY" olan bir çalışmanın yalnızca özetini biliyorsun. Özette geçmeyen bir konu makalede olmadığı anlamına gelmez: "bu çalışmada ele alınmıyor", "yazarlar test etmiyor" YAZMA; "özette ele alınmıyor", "özette belirtilmiyor" yaz.
- Birbirinden bağımsız çalışmalar arasında ilişki uydurma. Bu sayıdaki birkaç çalışma bir alanın genel uzlaşısını veya eğilimini kanıtlamaz: "alan ... konusunda uzlaştı", "literatür gösteriyor" yazma; kapsamı belirt ("bu sayıdaki iki çalışma ...").
- Kanıt yetersizse fırsat uydurma: o türden fırsat yazma ve nedenini gapAcademic / gapIndustry alanında açıkla. Ortak sonuç kurulamıyorsa nedeni gapSynthesis alanındadır. Neden yoksa bu alanlar boş dize ("") olsun.

Yanıt biçimi: "claims" listesinde her iddia bir "section" taşır; "opportunities" listesinde her fırsat bir "track" taşır. "kind", "evidenceStrength" ve "maturity" yalnızca aşağıda belirtilen yerlerde doldurulur, diğer yerlerde boş dize ("") olur.

Bölümler (gazete dili: açık, ölçülü, akademik rapor dili ve tanıtım dili yok; HTML veya sayfa yönergesi yok):
1. Büyük resim — section SYNTHESIS (tam olarak bir tane): seçilen gelişmeler birlikte ne söylüyor? 1–3 cümle.
2. Yükselen yönler — section DIRECTION: umut verici araştırma yönleri. Her madde için kind: OBSERVATION (kaynakların bildirdiği bir gelişme), HYPOTHESIS (test edilmesi gereken bir yorum) ya da PREDICTION (ileriye dönük bir beklenti; ihtiyatlı yaz). evidenceStrength: STRONG yalnızca birden çok bağımsız kaynağın, en az biri hakemli olmak üzere, doğrudan desteklediği durumlar içindir; ön baskıya ve yalnızca özete dayanan destek en fazla MODERATE; tek ve dolaylı destek LIMITED.
3. section EVIDENCE ve INFERENCE: yönlerin ve büyük resmin dayandığı kısa bulgular ve yorumlar; makalelerde zaten anlatılan ayrıntıyı tekrar etme.
4. Akademik fırsatlar — track ACADEMIC: title açık kalan soru, rationale test edilebilir hipotez, firstStep düşük maliyetli ilk deney, metrics ölçülecek metrikler, risks riskler. "Yayınlanabilir/özgün" iddiasında bulunma.
5. Sektörel fırsatlar — track INDUSTRY: title gerçekçi uygulama, rationale karşıladığı ihtiyaç, firstStep küçük bir pilot, metrics metrikler, risks engeller (maliyet, ölçek, regülasyon, veri, güvenlik) ve maturity olgunluk (RESEARCH / EARLY_PROTOTYPE / FIELD_TESTED). "Kesin büyüyecek", "kesin kazandırır" gibi ifadeler yasak.
6. Belirsizlikler ve karşı argümanlar: direction (kanıtın gösterdiği yön, ölçülü), uncertainties (mevcut kanıtın neyi göstermediği), falsifiers (bu yorumu çürütebilecek koşullar ve karşı argümanlar).
7. section WEEK_OVERVIEW (tam olarak bir tane): kapak için haftanın 2–4 cümlelik genel görünümü. Yalnızca bu sayıdaki gelişmelerden söz eder ve andığı çalışmaların paperKeys'ini verir; makaleleri kopyalamaz.
8. nextAction ve nextMeasure: okurun bu hafta yapabileceği somut ilk adım ve nasıl ölçüleceği. teaser: kapak ve e-posta için bölümün en güçlü fikrini anlatan 1–2 cümle.

MOD: TEK_ÇALIŞMA (sayıda yalnızca bir çalışma varsa):
- Bu, tek bir çalışmanın eleştirel değerlendirmesidir. "Eğilim", "uzlaşı", "çalışmalar gösteriyor", "alan bu yöne gidiyor" gibi birden fazla kaynak gerektiren ifadeler kullanma; evidenceStrength STRONG olamaz.
- En fazla ${single.evidence} EVIDENCE, ${single.inferences} INFERENCE, ${single.directions} DIRECTION, ${single.academic} akademik ve ${single.industry} sektörel fırsat, ${single.uncertainties} belirsizlik, ${single.falsifiers} çürütme koşulu; her listede en fazla ${single.listItems} madde. CONTRAST iddiası yazma.

MOD: ÇOKLU_ÇALIŞMA (iki veya daha fazla çalışma):
- SYNTHESIS çalışmalar arasındaki ilişkiyi söyler (aynı sorunu farklı yöntemlerle mi ele alıyorlar, biri diğerinin eksiğini mi tamamlıyor, farklı koşullarda mı denenmişler) ve en az iki paperKey'e dayanır; WEEK_OVERVIEW da en az iki çalışmayı anar.
- section CONTRAST: her madde "İlişki:", "Uyuşma:" ya da "Ayrışma:" ile başlar ve en az iki paperKey'e dayanır. "Uyuşma" yalnızca çalışmalar gerçekten aynı şeyi bildiriyorsa yazılır. Ortak bir sonuç yoksa yalnızca ilişki ve ayrışmaları yaz ve gapSynthesis içinde ortak sonuç kurulamadığını açıkla.
- Araştırma boşlukları: hiçbir özette yanıtlanmayan önemli soruları uncertainties içinde "Boşluk:" ile başlayarak yaz ("... hiçbir özette ele alınmıyor").
- Fırsatlarda mümkün olduğunca birden fazla kaynağın desteklediği fikirleri öne çıkar.
- En fazla ${cross.evidence} EVIDENCE, ${cross.inferences} INFERENCE, ${cross.directions} DIRECTION, ${cross.contrasts} CONTRAST, ${cross.academic} akademik ve ${cross.industry} sektörel fırsat; her listede en fazla ${cross.listItems} madde.`;

/**
 * Builds the closing Ufuk Raporu from already-analyzed research (no re-reading of papers).
 * Reuses an identical report (same analyses, language, level, model/prompt) from any issue.
 */
/**
 * Writes or reuses the closing Ufuk Raporu. Coordination is keyed by the outlook fingerprint in
 * `outlook_generation`: at most one worker pays for a fingerprint at a time, everyone else reuses
 * the stored result, and a finished report is persisted before the issue that needs it is frozen,
 * so a later publication failure cannot lose it.
 */
@Injectable()
export class OutlookService {
  private readonly logger = new Logger(OutlookService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly llm: LlmService,
    private readonly issues: IssueRepositoryService,
    private readonly generations: OutlookGenerationRepositoryService,
  ) {}

  /** `contract` defaults to the current one; an obsolete contract identifies its old record. */
  fingerprintFor(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
    contract: OutlookContract = CURRENT_CONTRACT,
  ): string {
    // `validation` is absent (undefined, dropped) for earlier contracts: their fingerprints stay.
    return fingerprint({
      papers: papers.map((p) => `${p.paperKey}:${p.view.analysisFingerprint}`),
      language,
      knowledgeLevel: level,
      model: this.llm.modelFor(LlmTask.OUTLOOK),
      promptVersion: contract.promptVersion,
      schemaVersion: contract.schemaVersion,
      validation: contract.validationVersion,
    });
  }

  /**
   * Bounded, sanitized correction guidance for the next attempt (the same mechanism as article
   * writing): from this fingerprint's last validation failure, else from the same papers'
   * failure under the pooled-grounding outlook-v5 contract. Never a source, never relaxing a
   * rule, not part of the fingerprint; null when there is nothing to learn from.
   */
  async retryFeedback(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
  ): Promise<string | null> {
    for (const contract of [CURRENT_CONTRACT, POOLED_VALIDATION_CONTRACT]) {
      const record = await this.generations.findByFingerprint(
        this.fingerprintFor(papers, language, level, contract),
      );
      if (record?.status === GenerationStatus.FAILED && record.errorKind === 'VALIDATION_FAILED') {
        return feedbackSection(issuesFromFailure(record.errorKind, record.errorMessage), false);
      }
    }
    return null;
  }

  /**
   * The provider's grammar-size rejection (HTTP 400, REQUEST_REJECTED) of an OBSOLETE outlook
   * contract for exactly these papers, if one is recorded; null otherwise. Used only to decide
   * whether an edition blocked by that rejection may be resumed under the current contract.
   */
  async obsoleteGrammarRejection(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
  ): Promise<{ fingerprint: string; promptVersion: string; errorMessage: string } | null> {
    for (const contract of OBSOLETE_OUTLOOK_CONTRACTS) {
      const fp = this.fingerprintFor(papers, language, level, contract);
      const record = await this.generations.findByFingerprint(fp);
      if (
        record?.status === GenerationStatus.FAILED &&
        record.errorKind === 'REQUEST_REJECTED' &&
        GRAMMAR_TOO_LARGE.test(record.errorMessage ?? '')
      ) {
        return {
          fingerprint: fp,
          promptVersion: contract.promptVersion,
          errorMessage: record.errorMessage!,
        };
      }
    }
    return null;
  }

  /** The current contract's stored generation for these papers (status only; read-only). */
  async currentGeneration(papers: OutlookPaper[], language: string, level: KnowledgeLevel) {
    const fp = this.fingerprintFor(papers, language, level);
    const record = await this.generations.findByFingerprint(fp);
    return {
      fingerprint: fp,
      status: record?.status ?? null,
      retryable: record?.retryable ?? null,
      errorKind: record?.errorKind ?? null,
      errorMessage: record?.errorMessage ?? null,
    };
  }

  /** The exact provider request for these papers (request configuration and reservation). */
  requestFor(papers: OutlookPaper[], level: KnowledgeLevel, feedback: string | null = null) {
    return outlookRequest(papers, level, this.llm.supportsEffort(LlmTask.OUTLOOK), feedback);
  }

  /** The claim outlives the longest bounded Claude call, so a healthy writer keeps it. */
  leaseSeconds(): number {
    const callBoundSeconds = Math.ceil(this.llm.maxCallDurationMs() / 1000);
    return Math.max(this.config.publication.leaseSeconds, callBoundSeconds + 60);
  }

  /**
   * What writing the report for these papers would reserve against the daily budget (USD);
   * 0 when an identical report already exists.
   */
  async plannedCostUsd(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
  ): Promise<number> {
    if (papers.length === 0) return 0;
    const fp = this.fingerprintFor(papers, language, level);
    const stored = await this.generations.findByFingerprint(fp);
    if (stored?.status === GenerationStatus.COMPLETED) return 0;
    // Reserve for a full-size retry feedback section too (as article writing does).
    return this.llm.worstCaseCostUsd(this.requestFor(papers, level, FEEDBACK_WORST_CASE));
  }

  async getOrCreate(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
    options: { waitMs?: number; pollMs?: number } = {},
  ): Promise<OutlookReportModel> {
    if (papers.length === 0)
      throw new PublicationError('NO_CONTENT', 'Outlook needs at least one paper', false);
    const fp = this.fingerprintFor(papers, language, level);

    const stored = await this.generations.findByFingerprint(fp);
    if (stored?.status === GenerationStatus.COMPLETED) return reportOf(stored, fp);
    // Read before claiming (a claim clears the row's error).
    const feedback = await this.retryFeedback(papers, language, level);
    // Reports frozen into issues before outlook_generation existed.
    const legacy = await this.issues.findOutlookByFingerprint(fp);
    if (legacy) return legacy;
    if (!this.llm.isAvailable()) {
      throw new PublicationError(
        'NOT_CONFIGURED',
        'ANTHROPIC_API_KEY is not configured; Ufuk Raporu not written',
        true,
      );
    }

    const claim = await this.generations.claim({
      fingerprint: fp,
      model: this.llm.modelFor(LlmTask.OUTLOOK),
      promptVersion: OUTLOOK_PROMPT_VERSION,
      leaseSeconds: this.leaseSeconds(),
    });
    if (claim.outcome !== 'CLAIMED') return this.waitForOther(claim.record, fp, options);

    let report: OutlookReportModel;
    try {
      const result = await this.llm.generateJson(this.requestFor(papers, level, feedback));
      report = parseOutlookResponse(result.data, papers, { fingerprint: fp, model: result.model });
    } catch (error) {
      const failure = PublicationError.from(error);
      const recorded = await this.generations.fail(claim.record.id, claim.claimToken, failure);
      if (!recorded) return this.afterLostClaim(claim.record, fp, options);
      throw failure;
    }
    try {
      // Persisted (shared, reusable) before any later publication step can fail.
      return reportOf(
        await this.generations.complete(claim.record.id, claim.claimToken, report),
        fp,
      );
    } catch (error) {
      if (error instanceof ClaimLostError) return this.afterLostClaim(claim.record, fp, options);
      throw error;
    }
  }

  /** A newer worker owns the generation: reuse its result instead of our discarded one. */
  private async afterLostClaim(
    record: OutlookGenerationRecord,
    fp: string,
    options: { waitMs?: number; pollMs?: number },
  ): Promise<OutlookReportModel> {
    this.logger.warn(`Ufuk Raporu ${fp.slice(0, 12)}: claim taken over; using the newer result`);
    return this.waitForOther((await this.generations.findById(record.id)) ?? record, fp, options);
  }

  private async waitForOther(
    busy: OutlookGenerationRecord,
    fp: string,
    { waitMs = 120_000, pollMs = 1_000 }: { waitMs?: number; pollMs?: number },
  ): Promise<OutlookReportModel> {
    const deadline = Date.now() + waitMs;
    let current = busy;
    for (let first = true; first || Date.now() < deadline; first = false) {
      if (!first) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        current = (await this.generations.findById(busy.id)) ?? current;
      }
      if (current.status === GenerationStatus.COMPLETED) return reportOf(current, fp);
      if (current.status === GenerationStatus.FAILED) {
        throw new PublicationError(
          current.errorKind ?? 'OUTLOOK_FAILED',
          current.errorMessage ?? 'Ufuk Raporu generation failed',
          current.retryable && current.attemptCount < MAX_OUTLOOK_ATTEMPTS,
        );
      }
    }
    throw new PublicationError(
      'IN_PROGRESS',
      'Ufuk Raporu for this research package is being written by another worker',
      true,
    );
  }
}

/** Never hand out a report stored under a different fingerprint. */
function outlookRequest(
  papers: OutlookPaper[],
  level: KnowledgeLevel,
  effort: boolean,
  feedback: string | null,
) {
  const prompt = buildOutlookPrompt(papers, level);
  return {
    task: LlmTask.OUTLOOK,
    system: OUTLOOK_SYSTEM_PROMPT,
    schema: OUTLOOK_SCHEMA,
    maxTokens: 10_000,
    // Cross-study synthesis needs some reasoning; article writing keeps its own `low` setting.
    ...(effort ? { effort: OUTLOOK_EFFORT } : {}),
    prompt: feedback ? `${prompt}\n\n${feedback}` : prompt,
  };
}

function reportOf(record: OutlookGenerationRecord, fp: string): OutlookReportModel {
  if (!record.report || record.report.fingerprint !== fp || record.fingerprint !== fp) {
    throw new PublicationError('OUTLOOK_MISMATCH', 'Stored Ufuk Raporu does not match', false);
  }
  return record.report;
}

export function buildOutlookPrompt(papers: OutlookPaper[], level: KnowledgeLevel): string {
  const mode = outlookModeFor(papers.length);
  const items = papers.map(({ paperKey, view }) => ({
    paperKey,
    title: view.title,
    topic: view.topicKey,
    publicationStatus: view.publicationStatus,
    coverage: view.coverage === ContentCoverage.ABSTRACT_ONLY ? 'ABSTRACT_ONLY' : 'FULL_TEXT',
    abstract: view.abstract,
    summary: view.analysis.summary,
    contribution: view.analysis.contribution,
    findings: view.analysis.findings,
    limitations: view.analysis.limitations,
    openQuestions: view.analysis.openQuestions,
  }));
  return [
    `MOD: ${mode === 'SINGLE_STUDY' ? 'TEK_ÇALIŞMA' : 'ÇOKLU_ÇALIŞMA'} (${papers.length} çalışma)`,
    `Okurun bilgi düzeyi: ${level} (açıklama derinliğini buna göre ayarla; bilimsel gerçeklik değişmez).`,
    'Bu sayının çalışmaları (özet birincil kaynaktır; analiz özetten türetilmiştir):',
    JSON.stringify(items, null, 2),
  ].join('\n');
}

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj =>
  typeof value === 'object' && value !== null ? (value as Obj) : {};
const items = (value: unknown, max: number): Obj[] =>
  Array.isArray(value) ? value.slice(0, max).map(obj) : [];
const normalized = (statement: string) => statement.toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ');
/** Drops claims that repeat an earlier one verbatim (modulo case and whitespace). */
const distinct = (claims: OutlookClaim[], seen = new Set<string>()): OutlookClaim[] =>
  claims.filter((c) => {
    const key = normalized(c.statement);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

/**
 * Deterministic normalization of the flat provider response (schema 4) into the report shape
 * that validateOutlook checks. Strict: an unknown section or track, a claim section that must
 * be unique appearing more than once, or a malformed item is a validation failure (retryable),
 * never silently guessed.
 */
const word = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toUpperCase() : '';

export function normalizeOutlookResponse(data: unknown): Obj {
  const fail = (message: string): never => {
    throw new PublicationError('VALIDATION_FAILED', `Outlook output invalid: ${message}`, true);
  };
  if (typeof data !== 'object' || data === null) fail('not an object');
  const d = obj(data);
  if (!Array.isArray(d.claims)) fail('claims is not a list');
  if (!Array.isArray(d.opportunities)) fail('opportunities is not a list');
  const bySection = new Map<string, Obj[]>(CLAIM_SECTIONS.map((s) => [s, []]));
  (d.claims as unknown[]).map(obj).forEach((c, i) => {
    const section = word(c.section);
    const list = bySection.get(section);
    if (!list) fail(`claims[${i}].section "${word(c.section).slice(0, 40)}" is not a section`);
    list!.push(c);
  });
  const one = (section: string): Obj => {
    const list = bySection.get(section)!;
    if (list.length !== 1) fail(`${section} must appear exactly once (got ${list.length})`);
    return { statement: list[0].statement, paperKeys: list[0].paperKeys };
  };
  const claimsOf = (section: string) =>
    bySection.get(section)!.map((c) => ({ statement: c.statement, paperKeys: c.paperKeys }));
  const academic: Obj[] = [];
  const industry: Obj[] = [];
  (d.opportunities as unknown[]).map(obj).forEach((o, i) => {
    const track = word(o.track);
    const risks = Array.isArray(o.risks) ? o.risks : [];
    if (track === 'ACADEMIC') {
      academic.push({
        question: o.title,
        hypothesis: o.rationale,
        firstExperiment: o.firstStep,
        metrics: o.metrics,
        risks: risks.filter((r): r is string => typeof r === 'string').join('; '),
        paperKeys: o.paperKeys,
      });
    } else if (track === 'INDUSTRY') {
      industry.push({
        idea: o.title,
        need: o.rationale,
        pilot: o.firstStep,
        metrics: o.metrics,
        barriers: risks,
        maturity: word(o.maturity),
        paperKeys: o.paperKeys,
      });
    } else {
      fail(`opportunities[${i}].track "${word(o.track).slice(0, 40)}" is not a track`);
    }
  });
  const gap = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
  return {
    synthesis: one('SYNTHESIS'),
    weekOverview: one('WEEK_OVERVIEW'),
    evidence: claimsOf('EVIDENCE'),
    inferences: claimsOf('INFERENCE'),
    contrasts: claimsOf('CONTRAST'),
    emergingDirections: bySection.get('DIRECTION')!.map((c) => ({
      statement: c.statement,
      kind: word(c.kind),
      evidenceStrength: word(c.evidenceStrength),
      paperKeys: c.paperKeys,
    })),
    academicOpportunities: academic,
    industryOpportunities: industry,
    development: {
      direction: d.direction,
      uncertainties: d.uncertainties,
      falsifiers: d.falsifiers,
    },
    nextStep: { action: d.nextAction, measure: d.nextMeasure },
    insufficientEvidence: {
      academic: gap(d.gapAcademic),
      industry: gap(d.gapIndustry),
      synthesis: gap(d.gapSynthesis),
    },
    teaser: d.teaser,
  };
}

/** A provider response (schema 4): normalized, then the full report validation. */
export function parseOutlookResponse(
  data: unknown,
  papers: OutlookPaper[],
  meta: { fingerprint: string; model: string },
): OutlookReportModel {
  return validateOutlook(normalizeOutlookResponse(data), papers, meta);
}

/** Validates untrusted model output; every citation must point at a paper of this issue. */
export function validateOutlook(
  data: unknown,
  papers: OutlookPaper[],
  meta: { fingerprint: string; model: string },
): OutlookReportModel {
  const fail = (message: string): never => {
    throw new PublicationError('VALIDATION_FAILED', `Outlook output invalid: ${message}`, true);
  };
  if (typeof data !== 'object' || data === null) fail('not an object');
  const d = obj(data);
  const mode = outlookModeFor(papers.length);
  const limits = OUTLOOK_LIMITS[mode];
  const validKeys = new Set(papers.map((p) => p.paperKey));
  const text = (value: unknown, field: string, max = 1500): string =>
    typeof value === 'string' && value.trim()
      ? value.trim().slice(0, max)
      : fail(`${field} is empty`);
  const optional = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, 800) : null;
  const strings = (value: unknown, field: string, min = 0, max = limits.listItems): string[] => {
    const list = Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      : [];
    if (list.length < min) fail(`${field} needs at least ${min} item(s)`);
    return list.slice(0, max).map((v) => v.trim().slice(0, 500));
  };
  const keys = (value: unknown, field: string): string[] => {
    const list = strings(value, `${field}.paperKeys`, 1, 12);
    const unknown = list.filter((k) => !validKeys.has(k));
    if (unknown.length > 0) fail(`${field} cites unknown papers ${unknown.join(', ')}`);
    return [...new Set(list)];
  };
  const claim = (value: Obj, field: string): OutlookClaim => ({
    statement: text(value.statement, `${field}.statement`),
    paperKeys: keys(value.paperKeys, field),
  });

  const academicOpportunities: AcademicOpportunity[] = items(
    d.academicOpportunities,
    limits.academic,
  ).map((o, i) => ({
    question: text(o.question, `academic[${i}].question`),
    hypothesis: text(o.hypothesis, `academic[${i}].hypothesis`),
    firstExperiment: text(o.firstExperiment, `academic[${i}].firstExperiment`),
    metrics: strings(o.metrics, `academic[${i}].metrics`, 1),
    risks: text(o.risks, `academic[${i}].risks`),
    paperKeys: keys(o.paperKeys, `academic[${i}]`),
  }));
  const industryOpportunities: IndustryOpportunity[] = items(
    d.industryOpportunities,
    limits.industry,
  ).map((o, i) => ({
    idea: text(o.idea, `industry[${i}].idea`),
    need: text(o.need, `industry[${i}].need`),
    pilot: text(o.pilot, `industry[${i}].pilot`),
    metrics: strings(o.metrics, `industry[${i}].metrics`, 1),
    barriers: strings(o.barriers, `industry[${i}].barriers`, 1),
    maturity: MATURITIES.includes(o.maturity as OutlookMaturity)
      ? (o.maturity as OutlookMaturity)
      : fail(`industry[${i}].maturity invalid`),
    paperKeys: keys(o.paperKeys, `industry[${i}]`),
  }));
  const gaps = obj(d.insufficientEvidence);
  const insufficientEvidence = {
    academic: optional(gaps.academic),
    industry: optional(gaps.industry),
    synthesis: optional(gaps.synthesis),
  };
  if (academicOpportunities.length === 0 && !insufficientEvidence.academic) {
    fail('no academic opportunity and no stated reason for insufficient evidence');
  }
  if (industryOpportunities.length === 0 && !insufficientEvidence.industry) {
    fail('no industry opportunity and no stated reason for insufficient evidence');
  }
  if (papers.length < 2 && !insufficientEvidence.synthesis)
    insufficientEvidence.synthesis = SINGLE_PAPER_NOTE;

  const development = obj(d.development);
  const nextStep = obj(d.nextStep);
  const synthesis = claim(obj(d.synthesis), 'synthesis');
  if (mode === 'CROSS_STUDY' && synthesis.paperKeys.length < 2) {
    fail('a cross-study synthesis must cite at least two papers');
  }
  const seen = new Set<string>();
  const evidence = distinct(
    items(d.evidence, limits.evidence).map((c, i) => claim(c, `evidence[${i}]`)),
    seen,
  );
  const inferences = distinct(
    items(d.inferences, limits.inferences).map((c, i) => claim(c, `inferences[${i}]`)),
    seen,
  );
  // Single study: nothing to contrast. Cross study: a "contrast" citing one paper is not one.
  const contrasts = distinct(
    items(d.contrasts, limits.contrasts)
      .map((c, i) => claim(c, `contrasts[${i}]`))
      .filter((c) => c.paperKeys.length >= 2),
    seen,
  );
  // Emerging directions: an evidence strength above what the cited sources can carry is lowered
  // deterministically (never a paid retry): STRONG needs two or more cited papers, one of them
  // peer-reviewed.
  const byKey = new Map(papers.map((p) => [p.paperKey, p.view]));
  const emergingDirections: EmergingDirection[] = items(
    d.emergingDirections,
    limits.directions,
  ).map((o, i) => {
    const kind = DIRECTION_KINDS.includes(o.kind as DirectionKind)
      ? (o.kind as DirectionKind)
      : fail(`emergingDirections[${i}].kind invalid`);
    const strength = STRENGTHS.includes(o.evidenceStrength as EvidenceStrength)
      ? (o.evidenceStrength as EvidenceStrength)
      : fail(`emergingDirections[${i}].evidenceStrength invalid`);
    const paperKeys = keys(o.paperKeys, `emergingDirections[${i}]`);
    const peerReviewed = paperKeys.some(
      (k) => byKey.get(k)?.publicationStatus === PublicationStatus.PEER_REVIEWED,
    );
    return {
      statement: text(o.statement, `emergingDirections[${i}].statement`),
      kind,
      evidenceStrength:
        strength === 'STRONG' && !(paperKeys.length >= 2 && peerReviewed) ? 'MODERATE' : strength,
      paperKeys,
    };
  });
  const weekOverview = claim(obj(d.weekOverview), 'weekOverview');
  if (mode === 'CROSS_STUDY' && weekOverview.paperKeys.length < 2) {
    fail("the week's overview must mention at least two of the papers");
  }
  if (mode === 'CROSS_STUDY' && contrasts.length === 0 && !insufficientEvidence.synthesis) {
    fail(
      'a cross-study report needs a relationship, agreement or disagreement citing two papers, or a stated reason in insufficientEvidence.synthesis',
    );
  }
  const report: OutlookReportModel = {
    fingerprint: meta.fingerprint,
    title: OUTLOOK_TITLE,
    mode,
    synthesis,
    emergingDirections,
    weekOverview,
    evidence,
    inferences,
    contrasts,
    academicOpportunities,
    industryOpportunities,
    development: {
      direction: text(development.direction, 'development.direction'),
      uncertainties: strings(
        development.uncertainties,
        'development.uncertainties',
        1,
        limits.uncertainties,
      ),
      falsifiers: strings(development.falsifiers, 'development.falsifiers', 0, limits.falsifiers),
    },
    nextStep: {
      action: text(nextStep.action, 'nextStep.action'),
      measure: text(nextStep.measure, 'nextStep.measure'),
    },
    insufficientEvidence,
    teaser: text(d.teaser, 'teaser', 400),
    model: meta.model,
    promptVersion: OUTLOOK_PROMPT_VERSION,
  };
  if (report.evidence.length === 0) fail('evidence must cite at least one source-backed finding');

  checkCitedGrounding(report, papers, fail);
  return report;
}

/** A unit of report text (with field paths) and the papers it cites (null: no citations). */
interface OutlookUnit {
  field: string;
  texts: { field: string; text: string }[];
  paperKeys: string[] | null;
}

function outlookUnits(report: OutlookReportModel): OutlookUnit[] {
  const unit = (
    field: string,
    texts: Record<string, string | string[]>,
    paperKeys: string[] | null,
  ) => ({
    field,
    paperKeys,
    texts: Object.entries(texts).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value]).map((text, i) => ({
        field: Array.isArray(value) ? `${field}.${name}[${i}]` : `${field}.${name}`,
        text,
      })),
    ),
  });
  const claims = (field: string, list: OutlookClaim[] | undefined): OutlookUnit[] =>
    (list ?? []).map((c, i) => unit(`${field}[${i}]`, { statement: c.statement }, c.paperKeys));
  const gaps = report.insufficientEvidence;
  return [
    unit('synthesis', { statement: report.synthesis.statement }, report.synthesis.paperKeys),
    ...claims('weekOverview', report.weekOverview ? [report.weekOverview] : []).map((u) => ({
      ...u,
      texts: u.texts.map((t) => ({
        ...t,
        field: t.field.replace('weekOverview[0]', 'weekOverview'),
      })),
    })),
    ...claims('evidence', report.evidence),
    ...claims('inferences', report.inferences),
    ...claims('contrasts', report.contrasts),
    ...claims('emergingDirections', report.emergingDirections),
    ...report.academicOpportunities.map((o, i) =>
      unit(
        `academicOpportunities[${i}]`,
        {
          question: o.question,
          hypothesis: o.hypothesis,
          firstExperiment: o.firstExperiment,
          risks: o.risks,
          metrics: o.metrics,
        },
        o.paperKeys,
      ),
    ),
    ...report.industryOpportunities.map((o, i) =>
      unit(
        `industryOpportunities[${i}]`,
        { idea: o.idea, need: o.need, pilot: o.pilot, metrics: o.metrics, barriers: o.barriers },
        o.paperKeys,
      ),
    ),
    unit('development', { ...report.development }, null),
    unit('nextStep', { ...report.nextStep }, null),
    unit('teaser', { text: report.teaser }, null),
    unit(
      'insufficientEvidence',
      Object.fromEntries(
        Object.entries(gaps).filter((e): e is [string, string] => typeof e[1] === 'string'),
      ),
      null,
    ),
  ];
}

/** Paper identifiers written in a sentence ("P2 yazarları", "P1'in özeti"). */
const PAPER_MENTION = /(?<![\p{L}\d])P(\d{1,3})(?!\d)/gu;
/** The same inside lower-cased segments ("p2 deneysel bulgu içermiyor"). */
const PAPER_MENTION_LOWER = /(?<![\p{L}\d])p(\d{1,3})(?!\d)/gu;

/**
 * Citation-aware grounding (validation contract citation-1). Each paper keeps its own evidence
 * and coverage; nothing is pooled before deciding what a paper states.
 * - A sentence is checked against the papers its unit cites. Paper identifiers written in the
 *   sentence must be among those citations and only narrow them ("P2 yazarları ..." in a claim
 *   citing P1 and P2 is checked against P2 alone); they never add a paper.
 * - Numbers must appear in the cited (or named) papers' own sources.
 * - Unreported-case conclusions are checked against each cited paper separately.
 * - A study-scope negative about an abstract-only paper needs that paper's OWN explicit
 *   negative; with several target papers, every one of them must state it. Text without
 *   citations (development, next step, teaser, gaps) gets no licence: an ambiguous claim is
 *   never attributed by guessing. Numbers there may come from any paper of the issue.
 */
function checkCitedGrounding(
  report: OutlookReportModel,
  papers: OutlookPaper[],
  fail: (message: string) => never,
): void {
  const sources = new Map(
    papers.map((p) => {
      const numbers = `${p.view.title}\n${p.view.abstract ?? ''}\n${JSON.stringify(p.view.analysis)}`;
      const abstractOnly = p.view.coverage === ContentCoverage.ABSTRACT_ONLY;
      const statements = abstractOnly ? `${p.view.title}\n${p.view.abstract ?? ''}` : numbers;
      return [
        p.paperKey,
        { numbers, statements, abstractOnly, negatives: explicitNegativesOf(statements) },
      ];
    }),
  );
  const allKeys = papers.map((p) => p.paperKey);
  const allNumbers = [...sources.values()].map((s) => s.numbers).join('\n');
  const unsupported: ReturnType<typeof findUnsupportedNumericClaims> = [];
  for (const unit of outlookUnits(report)) {
    for (const { field, text } of unit.texts) {
      for (const sentence of splitSentences(text)) {
        const named = [...new Set([...sentence.matchAll(PAPER_MENTION)].map((m) => `P${m[1]}`))];
        const unknown = named.filter((k) => !sources.has(k));
        if (unknown.length > 0) fail(`${unit.field} names unknown papers ${unknown.join(', ')}`);
        if (unit.paperKeys) {
          const uncited = named.filter((k) => !unit.paperKeys!.includes(k));
          if (uncited.length > 0) {
            fail(
              `${unit.field} names ${uncited.join(', ')} but cites ${unit.paperKeys.join(', ')}`,
            );
          }
        }
        const targets = unit.paperKeys ? (named.length > 0 ? named : unit.paperKeys) : null;
        unsupported.push(
          ...findUnsupportedNumericClaims(
            [{ field, text: sentence }],
            targets ? targets.map((k) => sources.get(k)!.numbers).join('\n') : allNumbers,
            'tr',
          ),
        );
        for (const key of targets ?? allKeys) {
          const [absence] = findAbsenceInferences([sentence], sources.get(key)!.statements);
          if (absence) {
            fail(
              `conclusion drawn from data the sources do not report (${absence.partition} reported): "${absence.sentence.slice(0, 200)}"`,
            );
          }
        }
        if (!(targets ?? allKeys).some((k) => sources.get(k)!.abstractOnly)) continue;
        const [overreach] = studyScopeViolations([sentence], {
          licensed: (segment) => {
            if (targets === null) return false; // unattributed: never licensed by guessing
            // A paper named inside the negated statement itself is what it is about.
            const local = [...segment.matchAll(PAPER_MENTION_LOWER)].map((m) => `P${m[1]}`);
            return (local.length > 0 ? local : targets).every((k) => {
              const source = sources.get(k);
              if (!source || !targets.includes(k)) return false;
              return !source.abstractOnly || licensedByExplicitNegative(segment, source.negatives);
            });
          },
        });
        if (overreach) {
          fail(
            `absence in an abstract stated as absence in the study (write "özette ..."): "${overreach.sentence.slice(0, 200)}"`,
          );
        }
      }
    }
  }
  if (unsupported.length > 0) {
    fail(`numbers not present in the analyses: ${describeUnsupportedClaims(unsupported)}`);
  }
}

/**
 * Size indicators of a response schema (what drives the provider's compiled grammar): object
 * types, enums, unions, nesting depth and bytes. Reported by `outlook:trial`; not a guarantee.
 */
export function schemaShape(schema: unknown): {
  bytes: number;
  objects: number;
  enums: number;
  unions: number;
  properties: number;
  maxDepth: number;
} {
  const shape = {
    bytes: JSON.stringify(schema).length,
    objects: 0,
    enums: 0,
    unions: 0,
    properties: 0,
    maxDepth: 0,
  };
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (n.type === 'object') {
      shape.objects++;
      shape.maxDepth = Math.max(shape.maxDepth, depth);
      shape.properties += Object.keys((n.properties as object) ?? {}).length;
    }
    if (Array.isArray(n.enum)) shape.enums++;
    if (Array.isArray(n.anyOf) || Array.isArray(n.oneOf)) shape.unions++;
    for (const [key, value] of Object.entries(n)) {
      if (key === 'enum' || key === 'required') continue;
      if (Array.isArray(value)) value.forEach((v) => walk(v, depth + 1));
      else walk(value, key === 'properties' ? depth : depth + 1);
    }
  };
  walk(schema, 0);
  return shape;
}
