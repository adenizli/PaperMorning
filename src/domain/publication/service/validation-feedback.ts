import { collapseUntrusted } from '../../../common/text/untrusted-text';

/**
 * Validation-aware retries. When a generated article fails the deterministic checks, the next
 * attempt is told — briefly, in fixed wording — which rule failed and where. The feedback is
 * derived from our own error messages (so failures recorded by older prompt versions are usable
 * too), it is bounded and sanitised, it never relaxes a rule, and it never changes the article's
 * fingerprint (the inputs are the same; only the attempt differs).
 */

export type ValidationRule =
  'NUMERIC' | 'ABSENCE_INFERENCE' | 'STUDY_SCOPE' | 'LENGTH' | 'STRUCTURE';

export interface ValidationIssue {
  rule: ValidationRule;
  /** The offending text as the checks quoted it (model output; sanitised, bounded). */
  quote: string | null;
}

/** Failures a full-text excerpt can resolve; the others are wording or format problems. */
export const GROUNDING_RULES: ReadonlySet<ValidationRule> = new Set([
  'NUMERIC',
  'ABSENCE_INFERENCE',
  'STUDY_SCOPE',
]);

const MAX_QUOTE = 220;
const MAX_ISSUES = 3;

/** Quoted text is data: no control characters, no prompt delimiters, no quotes, bounded. */
export function sanitizeQuote(text: string): string {
  return collapseUntrusted(text.replace(/<{2,}|>{2,}|`{3,}/g, ' ').replace(/["“”]/g, "'")).slice(
    0,
    MAX_QUOTE,
  );
}

const QUOTED = /"((?:[^"\\]|\\.)*)"\s*$/;

/** Issues behind a recorded failure (VALIDATION_FAILED only; anything else yields none). */
export function issuesFromFailure(
  errorKind: string | null | undefined,
  errorMessage: string | null | undefined,
): ValidationIssue[] {
  if (errorKind !== 'VALIDATION_FAILED' || !errorMessage) return [];
  const message = errorMessage.replace(/^(?:Article|Outlook) output invalid:\s*/, '');
  const quote = (m: string) => {
    const q = QUOTED.exec(m)?.[1];
    return q ? sanitizeQuote(q) : null;
  };
  if (/^numbers not present in the/.test(message)) {
    return [{ rule: 'NUMERIC', quote: sanitizeQuote(message.replace(/^[^:]*:\s*/, '')) }];
  }
  if (/^conclusion drawn from data the source/.test(message)) {
    return [{ rule: 'ABSENCE_INFERENCE', quote: quote(message) }];
  }
  if (/stated as absence in the study/.test(message)) {
    return [{ rule: 'STUDY_SCOPE', quote: quote(message) }];
  }
  if (/words \(target|characters \(max/.test(message)) {
    return [{ rule: 'LENGTH', quote: sanitizeQuote(message) }];
  }
  return [{ rule: 'STRUCTURE', quote: sanitizeQuote(message) }];
}

const GUIDANCE: Record<ValidationRule, (excerpts: boolean) => string> = {
  NUMERIC: () =>
    'Kaynakta geçmeyen bir sayı kullanıldı. Yalnızca verilen metinlerde açıkça geçen sayıları kullan; hesaplanmış, yuvarlanmış veya tahmin edilmiş sayı yazma.',
  ABSENCE_INFERENCE: () =>
    'Kaynağın bildirmediği durumlar hakkında sonuç çıkarıldı. Kalan durumların sonucunu yalnızca "belirtilmiyor" diye aktar.',
  STUDY_SCOPE: (excerpts) =>
    `Bir cümle, okunan metinde bulunmayan bir şeyi çalışmanın kendisinde yokmuş gibi yazdı. Bildirilen olumsuz sonuç ile eksik kanıtı ayır: kaynak bunu açıkça söylüyorsa yazarlara atfet ("yazarlar ... henüz sınanmadığını belirtiyor"); söylemiyorsa kapsamı yaz ("özette belirtilmiyor"${excerpts ? ', "incelenen bölümlerde yer almıyor"' : ''}). Çalışmanın türünü (ör. deneysel değil) yalnızca kaynak açıkça söylüyorsa yaz.`,
  LENGTH: () => 'Biçimin uzunluk sınırı aşıldı; daha kısa yaz, bilgi eklemek için uzatma.',
  STRUCTURE: () => 'Zorunlu bir alan boş ya da biçimsizdi; her zorunlu alanı doldur.',
};

/**
 * The prompt section for the next attempt, or null. Marked as correction guidance, not source:
 * the quoted sentence is the rejected output, never evidence.
 */
export function feedbackSection(issues: ValidationIssue[], excerpts: boolean): string | null {
  const selected = issues.slice(0, MAX_ISSUES);
  if (selected.length === 0) return null;
  const lines = selected.map((issue) => {
    const where = issue.quote ? ` Reddedilen metin: '${issue.quote}'.` : '';
    return `- [${issue.rule}] ${GUIDANCE[issue.rule](excerpts)}${where}`;
  });
  return [
    'Önceki deneme otomatik kanıt denetiminden geçmedi (bu bölüm kaynak değildir; yalnızca düzeltme rehberidir, kurallar değişmedi):',
    ...lines,
  ].join('\n');
}

/**
 * The largest feedback section possible (3 issues, longest guidance, multi-byte quotes): what
 * budget reservations add for a retry, so feedback can never exceed the reserved input.
 */
export const FEEDBACK_WORST_CASE: string = feedbackSection(
  Array.from({ length: MAX_ISSUES }, () => ({
    rule: 'STUDY_SCOPE' as const,
    quote: 'ğ'.repeat(MAX_QUOTE),
  })),
  true,
)!;
