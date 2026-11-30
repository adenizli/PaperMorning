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
import { LlmJsonResult, LlmTask } from '../../../service/llm/llm.types';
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
  OutlookDraftFence,
  OutlookDraftRecord,
  OutlookDraftRepositoryService,
  OutlookDraftUsage,
} from '../repository/outlook-draft-repository.service';
import {
  OutlookGenerationRecord,
  OutlookGenerationRepositoryService,
  MAX_OUTLOOK_ATTEMPTS,
} from '../repository/outlook-generation-repository.service';
import {
  boundedSentence,
  EvidenceBasis,
  guidanceFor,
  legacyMessage,
  issuesFromViolations,
  MAX_OUTLOOK_VIOLATIONS,
  OUTLOOK_VALIDATOR_REVISION,
  OutlookRuleId,
  OutlookViolation,
} from './outlook-diagnostics';
import {
  applyOutlookPatch,
  boundedPatch,
  buildRepairPlan,
  repairPaperOf,
  RepairPlan,
  worstCaseRepairRequest,
} from './outlook-repair';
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
 *   groundingViolations). Part of the current fingerprint only, so the fingerprints of earlier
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

/** What the next run for an Ufuk Raporu fingerprint would do (outlook:drafts, plans). */
export type OutlookAction =
  /** A completed report exists: reused, no call. */
  | 'REUSE'
  /** The latest stored draft passes the current validator: completed with no call. */
  | 'REVALIDATE'
  /** The latest draft fails only repairable sentences: one targeted repair call. */
  | 'REPAIR'
  /** No usable draft: one generation and, if it fails only repairable sentences, one repair. */
  | 'GENERATE'
  /** Another worker holds a live claim. */
  | 'BUSY'
  /** The attempts are used up and no stored draft passes. */
  | 'EXHAUSTED'
  /** The last failure is permanent (e.g. a provider rejection). */
  | 'NOT_RETRYABLE';

export interface OutlookPlan {
  fingerprint: string;
  action: OutlookAction;
  reason: string;
  generation: {
    id: string;
    status: GenerationStatus;
    attempts: number;
    maxAttempts: number;
    retryable: boolean;
    errorKind: string | null;
    errorMessage: string | null;
    leaseExpiresAt: string | null;
  } | null;
  /** The latest draft that holds a provider output, judged by the CURRENT validator now. */
  latestDraft: {
    revision: number;
    kind: string;
    status: string;
    storedValidatorRevision: string | null;
    valid: boolean;
    violations: OutlookViolation[];
    omitted: number;
    repairable: boolean;
    repairRefusal: string | null;
  } | null;
  calls: { min: number; max: number };
  worstCaseUsd: number;
  /** Input size (system + prompt + schema, UTF-8 bytes) of a full generation vs this repair. */
  inputBytes: { generation: number; repair: number | null };
}

/** Collected during one getOrCreate (outlook:trial / outlook:repair output). */
export interface OutlookTrace {
  action?: OutlookAction;
  calls: {
    kind: 'GENERATION' | 'REPAIR';
    inputTokens: number;
    outputTokens: number;
    stopReason: string | null;
    inputBytes: number;
  }[];
  draftRevision?: number;
  repair?: {
    outcome: 'APPLIED' | 'REJECTED';
    rejection: string | null;
    fields: number;
    evidenceKeys: string[];
  };
  violations?: { rule: string; field: string }[];
}

interface OutlookRunOptions {
  waitMs?: number;
  pollMs?: number;
  /** Operator repair: revalidate or repair the stored draft only, never a new generation. */
  repairOnly?: boolean;
  trace?: OutlookTrace;
}

interface DraftBase {
  draft: OutlookDraftRecord;
  response: unknown;
  model: string;
  inspection: OutlookInspection;
}

const requestBytes = (r: { system: string; prompt: string; schema: unknown }) =>
  Buffer.byteLength(r.system, 'utf8') +
  Buffer.byteLength(r.prompt, 'utf8') +
  Buffer.byteLength(JSON.stringify(r.schema), 'utf8');

function diagnosticsOf(inspection: OutlookInspection) {
  return {
    validatorRevision: OUTLOOK_VALIDATOR_REVISION,
    valid: inspection.report !== null && inspection.message === null,
    message: inspection.message?.slice(0, 600) ?? null,
    repairable: inspection.repairable,
    omitted: inspection.omitted,
    violations: inspection.violations,
  };
}

/** Violations stored in a draft's diagnostics (defensive read of jsonb). */
export function storedViolations(diagnostics: unknown): OutlookViolation[] {
  const list = (diagnostics as { violations?: unknown } | null)?.violations;
  return Array.isArray(list) ? (list as OutlookViolation[]).slice(0, MAX_OUTLOOK_VIOLATIONS) : [];
}

function validationFailure(inspection: OutlookInspection): PublicationError {
  return new PublicationError(
    'VALIDATION_FAILED',
    `Outlook output invalid: ${inspection.message ?? 'invalid'}`,
    true,
  );
}

const isCurrentContract = (draft: OutlookDraftRecord) =>
  draft.promptVersion === OUTLOOK_PROMPT_VERSION &&
  draft.schemaVersion === OUTLOOK_SCHEMA_VERSION &&
  draft.validationVersion === OUTLOOK_VALIDATION_VERSION;

/**
 * Writes or reuses the closing Ufuk Raporu. Coordination is keyed by the outlook fingerprint in
 * `outlook_generation`: at most one worker pays for a fingerprint at a time, everyone else reuses
 * the stored result, and a finished report is persisted before the issue that needs it is frozen,
 * so a later publication failure cannot lose it.
 *
 * Drafts (outlook_draft): every parsed provider output is stored before semantic validation. An
 * attempt (one claim, MAX_OUTLOOK_ATTEMPTS in total) makes at most two calls: a generation and
 * at most one targeted repair; when the latest stored draft fails only repairable sentences, the
 * attempt repairs it instead of generating (one call). A draft the current validator accepts
 * completes the generation with no call at all. An initially valid output costs exactly one call.
 * Only a fully validated report is ever stored in `outlook_generation.report` or published.
 */
@Injectable()
export class OutlookService {
  private readonly logger = new Logger(OutlookService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly llm: LlmService,
    private readonly issues: IssueRepositoryService,
    private readonly generations: OutlookGenerationRepositoryService,
    private readonly drafts: OutlookDraftRepositoryService,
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
   * Bounded, sanitized correction guidance for a new generation (the same mechanism as article
   * writing): from the latest stored draft's diagnostics, else this fingerprint's last
   * validation failure, else the same papers' failure under the pooled-grounding outlook-v5
   * contract. Never a source, never relaxing a rule, not part of the fingerprint; null when
   * there is nothing to learn from.
   */
  async retryFeedback(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
  ): Promise<string | null> {
    const current = await this.generations.findByFingerprint(
      this.fingerprintFor(papers, language, level),
    );
    if (current && current.status !== GenerationStatus.COMPLETED) {
      const latest = await this.drafts.latestWithResponse(current.id);
      const violations = storedViolations(latest?.diagnostics);
      if (violations.length > 0) {
        return feedbackSection(issuesFromViolations(violations), false);
      }
    }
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
      attempts: record?.attemptCount ?? 0,
      maxAttempts: MAX_OUTLOOK_ATTEMPTS,
      errorKind: record?.errorKind ?? null,
      errorMessage: record?.errorMessage ?? null,
    };
  }

  /** Drafts of a generation, newest first (operator inspection; read-only). */
  draftsOf(generationId: string): Promise<OutlookDraftRecord[]> {
    return this.drafts.list(generationId);
  }

  /** The exact provider request for these papers (request configuration and reservation). */
  requestFor(papers: OutlookPaper[], level: KnowledgeLevel, feedback: string | null = null) {
    return outlookRequest(papers, level, this.llm.supportsEffort(LlmTask.OUTLOOK), feedback);
  }

  /** The claim outlives the longest bounded Claude call, so a healthy writer keeps it. */
  leaseSeconds(): number {
    const callBoundSeconds = Math.ceil(this.llm.maxCallDurationMs() / 1000);
    // An attempt may make two sequential calls (generation + one repair).
    return Math.max(this.config.publication.leaseSeconds, 2 * callBoundSeconds + 60);
  }

  /**
   * Read-only: what the next run for these papers would do, how many calls it may make and what
   * it reserves, with the latest draft judged by the CURRENT validator. Writes nothing.
   */
  async planFor(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
  ): Promise<OutlookPlan> {
    const fp = this.fingerprintFor(papers, language, level);
    const record = await this.generations.findByFingerprint(fp);
    const generationRequest = this.requestFor(papers, level, FEEDBACK_WORST_CASE);
    const effort = this.llm.supportsEffort(LlmTask.OUTLOOK_REPAIR);
    const worstRepairUsd = this.llm.worstCaseCostUsd(worstCaseRepairRequest(effort));
    const plan: OutlookPlan = {
      fingerprint: fp,
      action: 'GENERATE',
      reason: '',
      generation: record
        ? {
            id: record.id,
            status: record.status,
            attempts: record.attemptCount,
            maxAttempts: MAX_OUTLOOK_ATTEMPTS,
            retryable: record.retryable,
            errorKind: record.errorKind,
            errorMessage: record.errorMessage?.slice(0, 300) ?? null,
            leaseExpiresAt: record.leaseExpiresAt?.toISOString() ?? null,
          }
        : null,
      latestDraft: null,
      calls: { min: 0, max: 0 },
      worstCaseUsd: 0,
      inputBytes: { generation: requestBytes(this.requestFor(papers, level)), repair: null },
    };
    const done = (action: OutlookAction, reason: string, min = 0, max = 0, usd = 0) =>
      Object.assign(plan, {
        action,
        reason,
        calls: { min, max },
        worstCaseUsd: Number(usd.toFixed(6)),
      });
    if (record?.status === GenerationStatus.COMPLETED) return done('REUSE', 'completed report');
    if (await this.issues.findOutlookByFingerprint(fp)) return done('REUSE', 'legacy report');
    const latest = record ? await this.drafts.latestWithResponse(record.id) : null;
    let repairUsd: number | null = null;
    let revalidates = false;
    if (latest && isCurrentContract(latest)) {
      const base = this.baseOf(latest, papers, fp);
      const repair = this.repairPlanOf(base, papers);
      revalidates = base.inspection.report !== null && base.inspection.message === null;
      plan.latestDraft = {
        revision: latest.revision,
        kind: latest.kind,
        status: latest.status,
        storedValidatorRevision: latest.validatorRevision,
        valid: revalidates,
        violations: base.inspection.violations,
        omitted: base.inspection.omitted,
        repairable: repair.repairable,
        repairRefusal: repair.repairable ? null : repair.reason,
      };
      if (repair.repairable) {
        plan.inputBytes.repair = requestBytes(repair.request);
        repairUsd = this.llm.worstCaseCostUsd(repair.request);
      }
    }
    const now = Date.now();
    const leaseLive =
      record?.status === GenerationStatus.RUNNING &&
      (record.leaseExpiresAt === null || record.leaseExpiresAt.getTime() > now);
    if (leaseLive) return done('BUSY', 'another worker holds the claim');
    if (revalidates) return done('REVALIDATE', `draft r${latest!.revision} passes now`);
    const canClaim =
      !record ||
      record.status === GenerationStatus.RUNNING || // expired lease: taken over
      (record.status === GenerationStatus.FAILED &&
        record.retryable &&
        record.attemptCount < MAX_OUTLOOK_ATTEMPTS);
    if (!canClaim) {
      return record.retryable
        ? done('EXHAUSTED', `${record.attemptCount}/${MAX_OUTLOOK_ATTEMPTS} attempts used`)
        : done('NOT_RETRYABLE', `permanent failure (${record.errorKind ?? 'unknown'})`);
    }
    if (repairUsd !== null) {
      return done(
        'REPAIR',
        `draft r${latest!.revision} fails only repairable sentences`,
        1,
        1,
        repairUsd,
      );
    }
    return done(
      'GENERATE',
      latest ? `draft r${latest.revision} not repairable` : 'no stored draft',
      1,
      2,
      this.llm.worstCaseCostUsd(generationRequest) + worstRepairUsd,
    );
  }

  /**
   * What writing the report for these papers would reserve against the daily budget (USD);
   * 0 when an identical report exists or a stored draft passes. A generation reserves for a
   * full-size retry feedback section and one possible repair.
   */
  async plannedCostUsd(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
  ): Promise<number> {
    if (papers.length === 0) return 0;
    return (await this.planFor(papers, language, level)).worstCaseUsd;
  }

  async getOrCreate(
    papers: OutlookPaper[],
    language: string,
    level: KnowledgeLevel,
    options: OutlookRunOptions = {},
  ): Promise<OutlookReportModel> {
    if (papers.length === 0)
      throw new PublicationError('NO_CONTENT', 'Outlook needs at least one paper', false);
    const fp = this.fingerprintFor(papers, language, level);
    const trace = options.trace;

    const stored = await this.generations.findByFingerprint(fp);
    if (stored?.status === GenerationStatus.COMPLETED) {
      if (trace) trace.action = 'REUSE';
      return reportOf(stored, fp);
    }
    if (stored?.status === GenerationStatus.FAILED) {
      const revived = await this.revive(stored, papers, fp);
      if (revived) {
        if (trace) trace.action = 'REVALIDATE';
        return revived;
      }
    }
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
    const plan = await this.planFor(papers, language, level);
    if (options.repairOnly && plan.action !== 'REPAIR' && plan.action !== 'REVALIDATE') {
      throw new PublicationError(
        'NOT_REPAIRABLE',
        `No repairable Ufuk Raporu draft (${plan.action}: ${plan.reason})`,
        false,
      );
    }
    // Checked before claiming, so a budget shortfall never consumes one of the attempts. The
    // reservation of each call stays the binding guard.
    const { remainingUsd } = await this.llm.budgetStatus();
    if (plan.worstCaseUsd > remainingUsd) {
      throw new PublicationError(
        'BUDGET_EXCEEDED',
        `Daily LLM budget leaves ${remainingUsd.toFixed(4)} USD; the Ufuk Raporu (${plan.action}) may need up to ${plan.worstCaseUsd.toFixed(4)} USD`,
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
    return this.runAttempt(claim.record, claim.claimToken, papers, level, fp, feedback, options);
  }

  /** One claimed attempt: revalidate / repair the stored draft, or generate (+ one repair). */
  private async runAttempt(
    record: OutlookGenerationRecord,
    claimToken: string,
    papers: OutlookPaper[],
    level: KnowledgeLevel,
    fp: string,
    feedback: string | null,
    options: OutlookRunOptions,
  ): Promise<OutlookReportModel> {
    const fence: OutlookDraftFence = { generationId: record.id, claimToken };
    const trace = options.trace;
    try {
      let base: DraftBase | null = null;
      const latest = await this.drafts.latestWithResponse(record.id);
      if (latest && isCurrentContract(latest)) {
        base = this.baseOf(latest, papers, fp);
        await this.recordValidation(fence, fp, latest, base.inspection);
        if (base.inspection.report && !base.inspection.message) {
          return await this.finish(fence, base.inspection.report, fp, 'REVALIDATE', latest, trace);
        }
      }
      let repair = base ? this.repairPlanOf(base, papers) : null;
      if (!base || !repair?.repairable) {
        if (options.repairOnly) {
          throw new PublicationError('NOT_REPAIRABLE', 'No repairable Ufuk Raporu draft', true);
        }
        const request = this.requestFor(papers, level, feedback);
        const result = await this.llm.generateJson(request);
        trace?.calls.push(callOf('GENERATION', result, requestBytes(request)));
        const draft = await this.drafts.insert(fence, {
          kind: 'GENERATION',
          parentRevision: null,
          contract: DRAFT_CONTRACT,
          response: result.data,
          usage: usageOf(result),
        });
        const inspection = inspectOutlookResponse(result.data, papers, {
          fingerprint: fp,
          model: result.model,
        });
        await this.recordValidation(fence, fp, draft, inspection);
        if (inspection.report && !inspection.message) {
          return await this.finish(fence, inspection.report, fp, 'GENERATE', draft, trace);
        }
        base = { draft, response: result.data, model: result.model, inspection };
        repair = this.repairPlanOf(base, papers);
      }
      if (!repair?.repairable) {
        this.logger.warn(
          `Ufuk Raporu ${fp.slice(0, 12)} r${base.draft.revision}: not repaired (${repair?.reason ?? 'n/a'})`,
        );
        throw validationFailure(base.inspection);
      }
      return await this.repairDraft(fence, base, repair, papers, fp, trace);
    } catch (error) {
      if (error instanceof ClaimLostError) return this.afterLostClaim(record, fp, options);
      const failure = PublicationError.from(error);
      const recorded = await this.generations.fail(record.id, claimToken, failure);
      if (!recorded) return this.afterLostClaim(record, fp, options);
      throw failure;
    }
  }

  /** The single targeted repair call of an attempt; the WHOLE result is validated again. */
  private async repairDraft(
    fence: OutlookDraftFence,
    base: DraftBase,
    repair: Extract<RepairPlan, { repairable: true }>,
    papers: OutlookPaper[],
    fp: string,
    trace: OutlookTrace | undefined,
  ): Promise<OutlookReportModel> {
    const result = await this.llm.generateJson(repair.request);
    trace?.calls.push(callOf('REPAIR', result, requestBytes(repair.request)));
    const patched = applyOutlookPatch(
      base.response,
      result.data,
      repair.allowlist,
      papers.map((p) => p.paperKey),
    );
    if (trace) {
      trace.repair = {
        outcome: patched.ok ? 'APPLIED' : 'REJECTED',
        rejection: patched.ok
          ? null
          : `${patched.reason}${patched.path ? ` (${patched.path})` : ''}`,
        fields: repair.allowlist.length,
        evidenceKeys: repair.evidenceKeys,
      };
    }
    if (!patched.ok) {
      const rejected = await this.drafts.insert(fence, {
        kind: 'REPAIR',
        parentRevision: base.draft.revision,
        contract: DRAFT_CONTRACT,
        response: null,
        patch: boundedPatch(result.data),
        usage: usageOf(result),
        status: 'REJECTED',
        diagnostics: { rejection: patched.reason, path: patched.path },
        validatorRevision: OUTLOOK_VALIDATOR_REVISION,
      });
      this.logger.warn(
        `Ufuk Raporu ${fp.slice(0, 12)} r${rejected.revision} (repair of r${base.draft.revision}): patch rejected: ${patched.reason}${patched.path ? ` at ${patched.path}` : ''}`,
      );
      if (trace) trace.draftRevision = rejected.revision;
      throw validationFailure(base.inspection);
    }
    const draft = await this.drafts.insert(fence, {
      kind: 'REPAIR',
      parentRevision: base.draft.revision,
      contract: DRAFT_CONTRACT,
      response: patched.response,
      patch: { edits: patched.edits },
      usage: usageOf(result),
    });
    const inspection = inspectOutlookResponse(patched.response, papers, {
      fingerprint: fp,
      model: base.model,
    });
    await this.recordValidation(fence, fp, draft, inspection);
    if (inspection.report && !inspection.message) {
      return this.finish(fence, inspection.report, fp, 'REPAIR', draft, trace);
    }
    if (trace) trace.draftRevision = draft.revision;
    throw validationFailure(inspection);
  }

  /**
   * A FAILED generation whose latest stored draft the CURRENT validator accepts (e.g. after a
   * validator fix removed a false positive): completed from that draft, no call, no claim and
   * no attempt consumed. Null when there is no such draft.
   */
  private async revive(
    record: OutlookGenerationRecord,
    papers: OutlookPaper[],
    fp: string,
  ): Promise<OutlookReportModel | null> {
    const latest = await this.drafts.latestWithResponse(record.id);
    if (!latest || !isCurrentContract(latest)) return null;
    const { inspection } = this.baseOf(latest, papers, fp);
    if (!inspection.report || inspection.message) return null;
    const won = await this.drafts.completeFromDraft(
      record.id,
      latest.id,
      inspection.report,
      diagnosticsOf(inspection),
      OUTLOOK_VALIDATOR_REVISION,
    );
    const current = won ? null : await this.generations.findById(record.id);
    if (!won && current?.status !== GenerationStatus.COMPLETED) return null;
    this.logger.warn(
      `Ufuk Raporu ${fp.slice(0, 12)}: draft r${latest.revision} passes validator ${OUTLOOK_VALIDATOR_REVISION}; completed without a provider call`,
    );
    return won ? inspection.report : reportOf(current!, fp);
  }

  private baseOf(draft: OutlookDraftRecord, papers: OutlookPaper[], fp: string): DraftBase {
    const model = draft.usage?.model ?? this.llm.modelFor(LlmTask.OUTLOOK);
    return {
      draft,
      response: draft.response,
      model,
      inspection: inspectOutlookResponse(draft.response, papers, { fingerprint: fp, model }),
    };
  }

  private repairPlanOf(base: DraftBase, papers: OutlookPaper[]): RepairPlan {
    return buildRepairPlan({
      response: base.response,
      violations: base.inspection.violations,
      omitted: base.inspection.omitted,
      papers: papers.map(repairPaperOf),
      effort: this.llm.supportsEffort(LlmTask.OUTLOOK_REPAIR),
    });
  }

  /** Stores the verdict; logs rule ids and field paths only (never draft text). */
  private async recordValidation(
    fence: OutlookDraftFence,
    fp: string,
    draft: OutlookDraftRecord,
    inspection: OutlookInspection,
  ): Promise<void> {
    const valid = inspection.report !== null && inspection.message === null;
    await this.drafts.recordValidation(
      fence,
      draft.id,
      valid ? 'VALID' : 'INVALID',
      diagnosticsOf(inspection),
      OUTLOOK_VALIDATOR_REVISION,
    );
    const where = inspection.violations
      .slice(0, 5)
      .map((v) => `${v.rule}@${v.field}`)
      .join(', ');
    this.logger.log(
      `Ufuk Raporu ${fp.slice(0, 12)} r${draft.revision} (${draft.kind}, attempt ${draft.attempt}): ${valid ? 'VALID' : `INVALID, ${inspection.violations.length + inspection.omitted} violation(s): ${where}`}`,
    );
  }

  private async finish(
    fence: OutlookDraftFence,
    report: OutlookReportModel,
    fp: string,
    action: OutlookAction,
    draft: OutlookDraftRecord,
    trace: OutlookTrace | undefined,
  ): Promise<OutlookReportModel> {
    // Persisted (shared, reusable) before any later publication step can fail.
    const stored = reportOf(
      await this.generations.complete(fence.generationId, fence.claimToken, report),
      fp,
    );
    if (trace) {
      trace.action = action;
      trace.draftRevision = draft.revision;
    }
    await this.drafts.prune().catch((error: unknown) => {
      this.logger.warn(`Outlook draft retention: ${String(error)}`);
    });
    return stored;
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

const DRAFT_CONTRACT = {
  promptVersion: OUTLOOK_PROMPT_VERSION,
  schemaVersion: OUTLOOK_SCHEMA_VERSION,
  validationVersion: OUTLOOK_VALIDATION_VERSION,
};

function usageOf(result: LlmJsonResult): OutlookDraftUsage {
  return {
    model: result.model,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    stopReason: result.stopReason,
    visibleChars: result.visibleChars,
    costUsd: Number(result.costUsd.toFixed(6)),
  };
}

function callOf(kind: 'GENERATION' | 'REPAIR', result: LlmJsonResult, inputBytes: number) {
  return {
    kind,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    stopReason: result.stopReason,
    inputBytes,
  };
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
/**
 * Provider-response path of a normalized claim / opportunity ("claims[3]"), carried as a symbol
 * (never serialized) so diagnostics can name the exact field a repair may edit.
 */
const SOURCE = Symbol('outlook.response-path');
const tagged = (value: Obj, path: string): Obj => Object.assign(value, { [SOURCE]: path });
const sourceOf = (value: Obj): string | undefined => (value as { [SOURCE]?: string })[SOURCE];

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
    list!.push(tagged({ ...c }, `claims[${i}]`));
  });
  const claimOf = (c: Obj): Obj =>
    tagged({ statement: c.statement, paperKeys: c.paperKeys }, sourceOf(c)!);
  const one = (section: string): Obj => {
    const list = bySection.get(section)!;
    if (list.length !== 1) fail(`${section} must appear exactly once (got ${list.length})`);
    return claimOf(list[0]);
  };
  const claimsOf = (section: string) => bySection.get(section)!.map(claimOf);
  const academic: Obj[] = [];
  const industry: Obj[] = [];
  (d.opportunities as unknown[]).map(obj).forEach((o, i) => {
    const track = word(o.track);
    const risks = Array.isArray(o.risks) ? o.risks : [];
    if (track === 'ACADEMIC') {
      academic.push(
        tagged(
          {
            question: o.title,
            hypothesis: o.rationale,
            firstExperiment: o.firstStep,
            metrics: o.metrics,
            risks: risks.filter((r): r is string => typeof r === 'string').join('; '),
            paperKeys: o.paperKeys,
          },
          `opportunities[${i}]`,
        ),
      );
    } else if (track === 'INDUSTRY') {
      industry.push(
        tagged(
          {
            idea: o.title,
            need: o.rationale,
            pilot: o.firstStep,
            metrics: o.metrics,
            barriers: risks,
            maturity: word(o.maturity),
            paperKeys: o.paperKeys,
          },
          `opportunities[${i}]`,
        ),
      );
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
    emergingDirections: bySection.get('DIRECTION')!.map((c) =>
      tagged(
        {
          statement: c.statement,
          kind: word(c.kind),
          evidenceStrength: word(c.evidenceStrength),
          paperKeys: c.paperKeys,
        },
        sourceOf(c)!,
      ),
    ),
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
  const inspection = inspectOutlook(data, papers, meta);
  if (!inspection.report || inspection.message) {
    throw new PublicationError(
      'VALIDATION_FAILED',
      `Outlook output invalid: ${inspection.message ?? 'invalid'}`,
      true,
    );
  }
  return inspection.report;
}

/** The outcome of every deterministic check on one report (validator OUTLOOK_VALIDATOR_REVISION). */
export interface OutlookInspection {
  /** The normalized report; null when the output is structurally invalid. */
  report: OutlookReportModel | null;
  /** Bounded (MAX_OUTLOOK_VIOLATIONS); empty = valid. */
  violations: OutlookViolation[];
  /** Violations found beyond the bound (counted only). */
  omitted: number;
  /** The single-line failure message (validateOutlook's wording), null when valid. */
  message: string | null;
  /** Every violation is a text-level one a patch may address (no structural failure). */
  repairable: boolean;
}

const OUTPUT_INVALID = /^Outlook output invalid:\s*/;

function structural(error: unknown): OutlookInspection {
  if (!(error instanceof PublicationError) || error.kind !== 'VALIDATION_FAILED') throw error;
  const message = error.message.replace(OUTPUT_INVALID, '');
  const field = /^([A-Za-z]+(?:\[\d+\])?(?:\.[A-Za-z]+)*)\s/.exec(message)?.[1] ?? 'report';
  return {
    report: null,
    violations: [
      {
        rule: 'outlook.structure',
        unit: field.split('.')[0],
        field,
        path: null,
        sentence: boundedSentence(message),
        segment: null,
        paperKeys: [],
        named: [],
        evidence: { basis: 'UNATTRIBUTED', papers: [] },
        guidance: guidanceFor('outlook.structure', 'UNATTRIBUTED'),
        repairable: false,
      },
    ],
    omitted: 0,
    message,
    repairable: false,
  };
}

/** A provider response (schema 4), inspected without throwing (drafts and repairs). */
export function inspectOutlookResponse(
  data: unknown,
  papers: OutlookPaper[],
  meta: { fingerprint: string; model: string },
): OutlookInspection {
  let normalized: Obj;
  try {
    normalized = normalizeOutlookResponse(data);
  } catch (error) {
    return structural(error);
  }
  return inspectOutlook(normalized, papers, meta);
}

/**
 * Structure first (fail-fast: a malformed report cannot be checked sentence by sentence), then
 * every grounding and in-text citation check, collected per sentence.
 */
export function inspectOutlook(
  data: unknown,
  papers: OutlookPaper[],
  meta: { fingerprint: string; model: string },
): OutlookInspection {
  let built: { report: OutlookReportModel; locator: Locator };
  try {
    built = buildOutlookReport(data, papers, meta);
  } catch (error) {
    return structural(error);
  }
  const { violations, omitted, numeric } = groundingViolations(built.report, papers, built.locator);
  const numericMessage =
    numeric.length > 0
      ? `numbers not present in the analyses: ${describeUnsupportedClaims(numeric)}`
      : null;
  return {
    report: built.report,
    violations,
    omitted,
    message: legacyMessage(violations, numericMessage),
    repairable: violations.every((v) => v.repairable),
  };
}

/** Where the texts of a normalized report came from in the provider response. */
interface Locator {
  /** Response path of a claim / opportunity object ("claims[3]", "opportunities[1]"). */
  object(value: object): string | undefined;
  /** Original response indices of a filtered string list ("development.uncertainties"). */
  list(field: string): number[] | undefined;
}

/** Structural validation and normalization (fail-fast, throws VALIDATION_FAILED). */
function buildOutlookReport(
  data: unknown,
  papers: OutlookPaper[],
  meta: { fingerprint: string; model: string },
): { report: OutlookReportModel; locator: Locator } {
  const fail = (message: string): never => {
    throw new PublicationError('VALIDATION_FAILED', `Outlook output invalid: ${message}`, true);
  };
  if (typeof data !== 'object' || data === null) fail('not an object');
  const d = obj(data);
  const mode = outlookModeFor(papers.length);
  const limits = OUTLOOK_LIMITS[mode];
  const validKeys = new Set(papers.map((p) => p.paperKey));
  const objects = new WeakMap<object, string>();
  const lists = new Map<string, number[]>();
  const located = <T extends object>(source: Obj, value: T): T => {
    const path = sourceOf(source);
    if (path) objects.set(value, path);
    return value;
  };
  const text = (value: unknown, field: string, max = 1500): string =>
    typeof value === 'string' && value.trim()
      ? value.trim().slice(0, max)
      : fail(`${field} is empty`);
  const optional = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, 800) : null;
  const strings = (
    value: unknown,
    field: string,
    min = 0,
    max = limits.listItems,
    listKey?: string,
  ): string[] => {
    const kept = Array.isArray(value)
      ? value
          .map((v: unknown, i) => [v, i] as const)
          .filter(
            (e): e is readonly [string, number] => typeof e[0] === 'string' && e[0].trim() !== '',
          )
      : [];
    if (kept.length < min) fail(`${field} needs at least ${min} item(s)`);
    const selected = kept.slice(0, max);
    if (listKey)
      lists.set(
        listKey,
        selected.map(([, i]) => i),
      );
    return selected.map(([v]) => v.trim().slice(0, 500));
  };
  const keys = (value: unknown, field: string): string[] => {
    const list = strings(value, `${field}.paperKeys`, 1, 12);
    const unknown = list.filter((k) => !validKeys.has(k));
    if (unknown.length > 0) fail(`${field} cites unknown papers ${unknown.join(', ')}`);
    return [...new Set(list)];
  };
  const claim = (value: Obj, field: string): OutlookClaim =>
    located(value, {
      statement: text(value.statement, `${field}.statement`),
      paperKeys: keys(value.paperKeys, field),
    });

  const academicOpportunities: AcademicOpportunity[] = items(
    d.academicOpportunities,
    limits.academic,
  ).map((o, i) =>
    located(o, {
      question: text(o.question, `academic[${i}].question`),
      hypothesis: text(o.hypothesis, `academic[${i}].hypothesis`),
      firstExperiment: text(o.firstExperiment, `academic[${i}].firstExperiment`),
      metrics: strings(
        o.metrics,
        `academic[${i}].metrics`,
        1,
        limits.listItems,
        `academicOpportunities[${i}].metrics`,
      ),
      risks: text(o.risks, `academic[${i}].risks`),
      paperKeys: keys(o.paperKeys, `academic[${i}]`),
    }),
  );
  const industryOpportunities: IndustryOpportunity[] = items(
    d.industryOpportunities,
    limits.industry,
  ).map((o, i) =>
    located(o, {
      idea: text(o.idea, `industry[${i}].idea`),
      need: text(o.need, `industry[${i}].need`),
      pilot: text(o.pilot, `industry[${i}].pilot`),
      metrics: strings(
        o.metrics,
        `industry[${i}].metrics`,
        1,
        limits.listItems,
        `industryOpportunities[${i}].metrics`,
      ),
      barriers: strings(
        o.barriers,
        `industry[${i}].barriers`,
        1,
        limits.listItems,
        `industryOpportunities[${i}].barriers`,
      ),
      maturity: MATURITIES.includes(o.maturity as OutlookMaturity)
        ? (o.maturity as OutlookMaturity)
        : fail(`industry[${i}].maturity invalid`),
      paperKeys: keys(o.paperKeys, `industry[${i}]`),
    }),
  );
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
    return located(o, {
      statement: text(o.statement, `emergingDirections[${i}].statement`),
      kind,
      evidenceStrength:
        strength === 'STRONG' && !(paperKeys.length >= 2 && peerReviewed) ? 'MODERATE' : strength,
      paperKeys,
    });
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
        'development.uncertainties',
      ),
      falsifiers: strings(
        development.falsifiers,
        'development.falsifiers',
        0,
        limits.falsifiers,
        'development.falsifiers',
      ),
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
  return {
    report,
    locator: { object: (value) => objects.get(value), list: (field) => lists.get(field) },
  };
}

/** A unit of report text (with field paths) and the papers it cites (null: no citations). */
interface OutlookUnit {
  field: string;
  texts: { field: string; path: string | null; text: string }[];
  paperKeys: string[] | null;
}

/** Report text name -> provider-response name inside a claim or an opportunity. */
const RESPONSE_NAME: Record<string, string> = {
  statement: 'statement',
  question: 'title',
  idea: 'title',
  hypothesis: 'rationale',
  need: 'rationale',
  firstExperiment: 'firstStep',
  pilot: 'firstStep',
  risks: 'risks',
  barriers: 'risks',
  metrics: 'metrics',
};
/** Report path -> provider-response path of the flat (unattributed) fields. */
const FLAT_PATH: Record<string, string> = {
  'development.direction': 'direction',
  'development.uncertainties': 'uncertainties',
  'development.falsifiers': 'falsifiers',
  'nextStep.action': 'nextAction',
  'nextStep.measure': 'nextMeasure',
  'teaser.text': 'teaser',
  'insufficientEvidence.academic': 'gapAcademic',
  'insufficientEvidence.industry': 'gapIndustry',
  'insufficientEvidence.synthesis': 'gapSynthesis',
};

function outlookUnits(report: OutlookReportModel, locator: Locator | null): OutlookUnit[] {
  const unit = (
    field: string,
    texts: Record<string, string | string[]>,
    paperKeys: string[] | null,
    owner: object | null,
  ): OutlookUnit => {
    const base = owner && locator ? locator.object(owner) : undefined;
    const pathOf = (name: string, index: number | null): string | null => {
      const listField = `${field}.${name}`;
      const original = index === null ? null : (locator?.list(listField)?.[index] ?? null);
      if (index !== null && original === null) return null;
      const suffix = index === null ? '' : `[${original}]`;
      if (owner) return base ? `${base}.${RESPONSE_NAME[name]}${suffix}` : null;
      const flat = locator ? FLAT_PATH[listField] : undefined;
      return flat ? `${flat}${suffix}` : null;
    };
    return {
      field,
      paperKeys,
      texts: Object.entries(texts).flatMap(([name, value]) =>
        Array.isArray(value)
          ? value.map((text, i) => ({
              field: `${field}.${name}[${i}]`,
              path: pathOf(name, i),
              text,
            }))
          : [{ field: `${field}.${name}`, path: pathOf(name, null), text: value }],
      ),
    };
  };
  const claims = (field: string, list: OutlookClaim[] | undefined): OutlookUnit[] =>
    (list ?? []).map((c, i) => unit(`${field}[${i}]`, { statement: c.statement }, c.paperKeys, c));
  const gaps = report.insufficientEvidence;
  return [
    unit(
      'synthesis',
      { statement: report.synthesis.statement },
      report.synthesis.paperKeys,
      report.synthesis,
    ),
    ...(report.weekOverview
      ? [
          unit(
            'weekOverview',
            { statement: report.weekOverview.statement },
            report.weekOverview.paperKeys,
            report.weekOverview,
          ),
        ]
      : []),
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
        o,
      ),
    ),
    ...report.industryOpportunities.map((o, i) =>
      unit(
        `industryOpportunities[${i}]`,
        { idea: o.idea, need: o.need, pilot: o.pilot, metrics: o.metrics, barriers: o.barriers },
        o.paperKeys,
        o,
      ),
    ),
    unit('development', { ...report.development }, null, null),
    unit('nextStep', { ...report.nextStep }, null, null),
    unit('teaser', { text: report.teaser }, null, null),
    unit(
      'insufficientEvidence',
      Object.fromEntries(
        Object.entries(gaps).filter((e): e is [string, string] => typeof e[1] === 'string'),
      ),
      null,
      null,
    ),
  ];
}

/** Paper identifiers written in a sentence ("P2 yazarları", "P1'in özeti"). */
const PAPER_MENTION = /(?<![\p{L}\d])P(\d{1,3})(?!\d)/gu;
/** The same inside lower-cased segments ("p2 deneysel bulgu içermiyor"). */
const PAPER_MENTION_LOWER = /(?<![\p{L}\d])p(\d{1,3})(?!\d)/gu;

/** Coordinated paper keys ("p1 ve p2", "p1, p2'nin", "p1 veya p3"), lower-cased text. */
const KEY_GROUP =
  /(?<![\p{L}\d])p\d{1,3}(?:['’]\p{L}+)?(?:\s*(?:,|\sve\s|\sveya\s|\sya da\s|\sile\s)\s*p\d{1,3}(?:['’]\p{L}+)?)+(?!\d)/gu;

/** Paper keys written in a text (original case). */
export function namedPaperKeys(text: string): string[] {
  return [...new Set([...text.matchAll(PAPER_MENTION)].map((m) => `P${m[1]}`))];
}

/**
 * Citation-aware grounding (validation contract citation-1, validator revision r2). Each paper
 * keeps its own evidence and coverage; nothing is pooled before deciding what a paper states.
 * - A sentence is checked against the papers its unit cites. Paper identifiers written in the
 *   sentence must be among those citations and only narrow them ("P2 yazarları ..." in a claim
 *   citing P1 and P2 is checked against P2 alone); they never add a paper.
 * - Numbers must appear in the cited (or named) papers' own sources.
 * - Unreported-case conclusions are checked against each cited paper separately.
 * - A study-scope negative about an abstract-only paper needs that paper's OWN explicit
 *   negative; with several target papers, every one of them must state it. Text without
 *   citations (development, next step, teaser, gaps) is licensed only through papers it NAMES
 *   ("P2 ise deneysel bulgu içermiyor": P2's own evidence); an unnamed negative there is never
 *   attributed by guessing. Numbers there may come from any paper of the issue.
 * Violations are collected per sentence (bounded); a sentence with a citation error is not
 * checked further (its targets are unknown).
 */
function groundingViolations(
  report: OutlookReportModel,
  papers: OutlookPaper[],
  locator: Locator | null,
): {
  violations: OutlookViolation[];
  omitted: number;
  numeric: ReturnType<typeof findUnsupportedNumericClaims>;
} {
  const sources = new Map(
    papers.map((p) => {
      const numbers = `${p.view.title}\n${p.view.abstract ?? ''}\n${JSON.stringify(p.view.analysis)}`;
      const abstractOnly = p.view.coverage === ContentCoverage.ABSTRACT_ONLY;
      const statements = abstractOnly ? `${p.view.title}\n${p.view.abstract ?? ''}` : numbers;
      return [
        p.paperKey,
        {
          numbers,
          statements,
          abstractOnly,
          coverage: String(p.view.coverage),
          negatives: explicitNegativesOf(statements),
        },
      ];
    }),
  );
  const allKeys = papers.map((p) => p.paperKey);
  const allNumbers = [...sources.values()].map((s) => s.numbers).join('\n');
  const numeric: ReturnType<typeof findUnsupportedNumericClaims> = [];
  const violations: OutlookViolation[] = [];
  let omitted = 0;
  const scopeOf = (keys: string[]) =>
    keys
      .filter((k) => sources.has(k))
      .map((k) => ({ paperKey: k, coverage: sources.get(k)!.coverage }));
  for (const unit of outlookUnits(report, locator)) {
    for (const { field, path, text } of unit.texts) {
      for (const sentence of splitSentences(text)) {
        const named = namedPaperKeys(sentence);
        const basis: EvidenceBasis =
          named.length > 0 ? 'NAMED' : unit.paperKeys ? 'CITED' : 'UNATTRIBUTED';
        const add = (
          rule: OutlookRuleId,
          segment: string | null,
          keys: string[],
          ruleBasis: EvidenceBasis = basis,
        ) => {
          if (violations.length >= MAX_OUTLOOK_VIOLATIONS) {
            omitted++;
            return;
          }
          violations.push({
            rule,
            unit: unit.field,
            field,
            path,
            sentence: boundedSentence(sentence),
            segment: segment === null ? null : boundedSentence(segment),
            paperKeys: unit.paperKeys ?? [],
            named,
            evidence: { basis: ruleBasis, papers: scopeOf(keys) },
            guidance: guidanceFor(rule, ruleBasis),
            repairable: path !== null,
          });
        };
        const unknown = named.filter((k) => !sources.has(k));
        if (unknown.length > 0) {
          add('outlook.citation.unknown-paper', unknown.join(', '), unit.paperKeys ?? []);
          continue;
        }
        if (unit.paperKeys) {
          const uncited = named.filter((k) => !unit.paperKeys!.includes(k));
          if (uncited.length > 0) {
            add('outlook.citation.uncited-paper', uncited.join(', '), unit.paperKeys, 'CITED');
            continue;
          }
        }
        const targets = unit.paperKeys ? (named.length > 0 ? named : unit.paperKeys) : null;
        const unsupported = findUnsupportedNumericClaims(
          [{ field, text: sentence }],
          targets ? targets.map((k) => sources.get(k)!.numbers).join('\n') : allNumbers,
          'tr',
        );
        if (unsupported.length > 0) {
          numeric.push(...unsupported);
          add(
            'outlook.grounding.numeric',
            [...new Set(unsupported.map((c) => c.raw))].join(', '),
            targets ?? allKeys,
            targets ? basis : 'UNATTRIBUTED',
          );
        }
        for (const key of targets ?? allKeys) {
          const [absence] = findAbsenceInferences([sentence], sources.get(key)!.statements);
          if (absence) {
            add('outlook.grounding.absence-inference', absence.partition, [key]);
            break;
          }
        }
        if (!(targets ?? allKeys).some((k) => sources.get(k)!.abstractOnly)) continue;
        // The papers a negated statement is about: those named inside the statement itself,
        // else the unit's targets; in a field without citations, only papers the sentence names.
        const groups = [...sentence.toLocaleLowerCase('tr').matchAll(KEY_GROUP)].map((m) =>
          [...m[0].matchAll(PAPER_MENTION_LOWER)].map((k) => `P${k[1]}`),
        );
        const aboutOf = (segment: string): string[] => {
          const local = [...segment.matchAll(PAPER_MENTION_LOWER)].map((m) => `P${m[1]}`);
          if (local.length === 0) return targets ?? named;
          // "P1 ve P2 deneysel bulgu içermiyor": the list separator leaves "p2 ..." as the
          // segment, but both papers are its subject.
          const coordinated = groups.filter((g) => g.some((k) => local.includes(k))).flat();
          return [...new Set([...local, ...coordinated])];
        };
        for (const overreach of studyScopeViolations([sentence], {
          licensed: (segment) => {
            const about = aboutOf(segment);
            if (about.length === 0) return false; // unattributed and unnamed: never guessed
            return about.every((k) => {
              const source = sources.get(k);
              if (!source || (targets && !targets.includes(k))) return false;
              return !source.abstractOnly || licensedByExplicitNegative(segment, source.negatives);
            });
          },
        })) {
          const about = aboutOf(overreach.segment);
          add(
            'outlook.grounding.study-scope',
            overreach.segment,
            about.length > 0 ? about : [],
            about.length > 0 ? basis : 'UNATTRIBUTED',
          );
        }
      }
    }
  }
  return { violations, omitted, numeric };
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
