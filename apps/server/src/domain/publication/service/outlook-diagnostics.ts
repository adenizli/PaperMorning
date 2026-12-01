import { collapseUntrusted } from '../../../common/text/untrusted-text';
import type { ValidationIssue, ValidationRule } from './validation-feedback';
import { sanitizeQuote } from './validation-feedback';

/**
 * Structured diagnostics of an Ufuk Raporu draft (validator revision below). Structural failures
 * (malformed provider output, missing or invalid fields, invalid structured citations) are not
 * repairable by a text patch and stop validation at the first one. Grounding and in-text citation
 * violations are collected per sentence, bounded, so one bad sentence no longer hides the rest
 * and can be repaired without regenerating the report.
 */
export type OutlookRuleId =
  | 'outlook.structure'
  | 'outlook.citation.unknown-paper'
  | 'outlook.citation.uncited-paper'
  | 'outlook.grounding.numeric'
  | 'outlook.grounding.absence-inference'
  | 'outlook.grounding.study-scope';

/** What the check judged the sentence against. */
export type EvidenceBasis =
  /** The papers the unit cites (paperKeys). */
  | 'CITED'
  /** Paper keys written in the sentence (narrowing the citations, or attributing a free field). */
  | 'NAMED'
  /** No citations and no paper named: every paper of the issue (numbers) or none (licences). */
  | 'UNATTRIBUTED';

export interface OutlookViolation {
  rule: OutlookRuleId;
  /** Report path of the unit the text belongs to ("evidence[0]", "development", "teaser"). */
  unit: string;
  /** Report path of the text ("development.uncertainties[1]", "evidence[0].statement"). */
  field: string;
  /** Provider-response path a repair may edit ("uncertainties[1]"); null: not patchable. */
  path: string | null;
  /** The offending sentence (model output; sanitised, bounded). */
  sentence: string;
  /**
   * What failed, when narrower than the sentence: the negated statement (scope), the numbers
   * (numeric), the "k/n" partition (absence inference) or the offending paper keys (citation).
   */
  segment: string | null;
  /** Structured citations of the unit; [] for fields without citations. */
  paperKeys: string[];
  /** Paper keys written in the sentence. */
  named: string[];
  evidence: { basis: EvidenceBasis; papers: { paperKey: string; coverage: string }[] };
  guidance: string;
  repairable: boolean;
}

/**
 * Revision of the deterministic Outlook checks. Not part of the fingerprint: revisions only
 * remove demonstrated false positives, so a report accepted earlier stays acceptable and the
 * attempt history of a fingerprint is never reset by a validator fix.
 * - r1 (citation-1, 2026-11-29): citation-aware grounding, fail-fast.
 * - r2: bounded violation collection; conditional negations ("doğrulanmadıkça") are not
 *   study-scope negatives; a free field (development, next step, teaser, gaps) sentence that
 *   NAMES a paper is judged against that paper's own explicit negatives.
 */
export const OUTLOOK_VALIDATOR_REVISION = 'citation-1.r2';
export const MAX_OUTLOOK_VIOLATIONS = 20;
const MAX_SENTENCE = 300;

const GUIDANCE: Record<OutlookRuleId, string> = {
  'outlook.structure':
    'Yanıt biçimi geçersiz (zorunlu alan, bölüm, atıf listesi ya da sınıf değeri); bu bir metin düzeltmesiyle onarılamaz.',
  'outlook.citation.unknown-paper':
    'Cümle bu sayıda olmayan bir çalışma anahtarı anıyor. O anahtarı kaldır; yalnızca verilen anahtarları kullan.',
  'outlook.citation.uncited-paper':
    'Cümle, alanın atıf listesinde olmayan bir çalışmayı anıyor. Atıf listesi değiştirilemez: o çalışmanın anahtarını ve ona ait iddiayı cümleden çıkar.',
  'outlook.grounding.numeric':
    'Bu sayı, cümlenin dayandığı çalışmaların metninde geçmiyor. Sayıyı kaldır ya da yalnızca o kaynakta aynen geçen sayıyı yaz; hesaplanmış veya yuvarlanmış sayı yazma.',
  'outlook.grounding.absence-inference':
    'Kaynak yalnızca bir alt kümenin sonucunu bildiriyor; kalan durumlar hakkında sonuç çıkarma, "kalan durumun sonucu belirtilmiyor" de.',
  'outlook.grounding.study-scope':
    'Cümle, okunan metinde bulunmayan bir şeyi çalışmanın kendisinde yokmuş gibi yazıyor. Kaynak bunu açıkça söylüyorsa çalışmanın anahtarını (ör. P2) cümlede anarak ona atfet; söylemiyorsa kapsamı yaz ("özette belirtilmiyor") ya da cümleyi kaldır.',
};
const UNATTRIBUTED_SCOPE =
  ' Bu alanın atıf listesi yok: olumsuz bir ifade ancak cümlede adı geçen ve bunu kendi metninde açıkça belirten çalışmaya dayanabilir.';

export function guidanceFor(rule: OutlookRuleId, basis: EvidenceBasis): string {
  return (
    GUIDANCE[rule] +
    (rule === 'outlook.grounding.study-scope' && basis === 'UNATTRIBUTED' ? UNATTRIBUTED_SCOPE : '')
  );
}

export function boundedSentence(text: string): string {
  return collapseUntrusted(text).slice(0, MAX_SENTENCE);
}

/**
 * The single-line message validateOutlook has always thrown (unchanged wording): the first
 * non-numeric violation, else every unsupported number together.
 */
export function legacyMessage(
  violations: OutlookViolation[],
  numericMessage: string | null,
): string | null {
  const first = violations.find((v) => v.rule !== 'outlook.grounding.numeric');
  if (!first) return numericMessage;
  switch (first.rule) {
    case 'outlook.structure':
      return first.sentence;
    case 'outlook.citation.unknown-paper':
      return `${first.unit} names unknown papers ${first.segment ?? ''}`;
    case 'outlook.citation.uncited-paper':
      return `${first.unit} names ${first.segment ?? ''} but cites ${first.paperKeys.join(', ')}`;
    case 'outlook.grounding.absence-inference':
      return `conclusion drawn from data the sources do not report (${first.segment ?? '?'} reported): "${first.sentence.slice(0, 200)}"`;
    default:
      return `absence in an abstract stated as absence in the study (write "özette ..."): "${first.sentence.slice(0, 200)}"`;
  }
}

const FEEDBACK_RULE: Record<OutlookRuleId, ValidationRule> = {
  'outlook.structure': 'STRUCTURE',
  'outlook.citation.unknown-paper': 'STRUCTURE',
  'outlook.citation.uncited-paper': 'STRUCTURE',
  'outlook.grounding.numeric': 'NUMERIC',
  'outlook.grounding.absence-inference': 'ABSENCE_INFERENCE',
  'outlook.grounding.study-scope': 'STUDY_SCOPE',
};

/** Retry feedback issues from stored diagnostics (first of each kind, bounded downstream). */
export function issuesFromViolations(violations: OutlookViolation[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const v of violations) {
    const rule = FEEDBACK_RULE[v.rule];
    const quote = sanitizeQuote(v.sentence);
    if (!issues.some((i) => i.rule === rule && i.quote === quote)) issues.push({ rule, quote });
  }
  return issues;
}
