/**
 * Deterministic tripwire for one well-defined grounding error: drawing a conclusion about the
 * complement of a reported subset.
 *
 * When a source reports that k of n cases share an outcome ("a 15–60% RMSE reduction in nine out
 * of ten combinations"), it says nothing about the remaining n−k cases: they may have improved
 * less, not at all, or got worse. Generated text may mention those remaining cases only while
 * explicitly framing them as unreported ("the result of the remaining combination is not stated
 * in the abstract"), unless the source itself describes them.
 *
 * Scope is deliberately narrow so it cannot act as general keyword censorship: it only activates
 * when the source contains an explicit "k of n" partition, only looks at sentences that refer to
 * that partition's remainder, and only asks for explicit uncertainty framing. Everything else is
 * governed by the generation prompts.
 */

export interface AbsenceInference {
  /** "k/n" partition from the source that the sentence draws a conclusion about. */
  partition: string;
  sentence: string;
}

interface Partition {
  k: number;
  n: number;
}

const EN_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};
const EN_ORDINALS = [
  '',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
  'thirteenth',
  'fourteenth',
  'fifteenth',
  'sixteenth',
  'seventeenth',
  'eighteenth',
  'nineteenth',
  'twentieth',
];
const TR_NUMBERS: Record<string, number> = {
  bir: 1,
  iki: 2,
  üç: 3,
  dört: 4,
  beş: 5,
  altı: 6,
  yedi: 7,
  sekiz: 8,
  dokuz: 9,
  on: 10,
  yirmi: 20,
};
const TR_ORDINALS = [
  '',
  'birinci',
  'ikinci',
  'üçüncü',
  'dördüncü',
  'beşinci',
  'altıncı',
  'yedinci',
  'sekizinci',
  'dokuzuncu',
  'onuncu',
];

const EN_WORD = Object.keys(EN_NUMBERS).join('|');
// Longest first so "on" (10) never shadows a longer Turkish number word.
const TR_WORD = Object.keys(TR_NUMBERS)
  .sort((a, b) => b.length - a.length)
  .join('|');
const L = '\\p{L}';

/** "nine out of ten", "9 of the 10", "in two of three settings". */
const EN_PARTITION = new RegExp(
  `(?<![\\p{L}\\d.,])(\\d{1,3}|${EN_WORD})\\s+(?:out\\s+)?of\\s+(?:the\\s+|all\\s+|its\\s+|their\\s+)?(\\d{1,3}|${EN_WORD})(?![\\p{L}\\d])`,
  'giu',
);
/** "on kombinasyonun dokuzunda", "10 kombinasyondan 9'unda". */
const TR_PARTITION = new RegExp(
  `(?<![\\p{L}\\d.,])(\\d{1,3}|${TR_WORD})\\s+${L}+?(?:nın|nin|nun|nün|ın|in|un|ün|dan|den|tan|ten)\\s+(\\d{1,3}|${TR_WORD})(?:['’]?${L}*)`,
  'giu',
);

/** Explicit "this is not reported / unknown" framing (Turkish and English). */
const UNCERTAINTY = new RegExp(
  [
    'belirtil',
    'belirtm',
    'bildirilm',
    'bildirm(?:iyor|emiş|emekte)',
    'raporlanm',
    'açıklanm',
    'açıklam(?:ıyor|amış|amakta)',
    'bilinm(?:iyor|emekte|emektedir)',
    'belirsiz',
    'net değil',
    'yer alm(?:ıyor|amakta|amış)',
    'yer verilm',
    'söylenm',
    'söylem(?:iyor|emiş)',
    'değinilm',
    'paylaşılm',
    'sunulm(?:uyor|amış|amakta)',
    '(?:bilgi|veri|ayrıntı|sonuç)\\s+(?:yok|verilm)',
    'not\\s+(?:reported|stated|specified|described|given|disclosed|provided)',
    'unreported',
    'unspecified',
    'unknown',
    'unclear',
    '(?:does|do|did)\\s+not\\s+(?:report|state|specify|say|describe|give|disclose)',
    'no\\s+(?:information|details?|data|results?)\\s+(?:is|are|was|were)\\s+(?:given|provided|reported)',
  ].join('|'),
  'iu',
);

function toNumber(token: string, words: Record<string, number>): number | null {
  const lower = token.toLocaleLowerCase('tr-TR');
  const digits = /^\d+/.exec(lower);
  if (digits) return Number(digits[0]);
  if (words[lower] !== undefined) return words[lower];
  // Suffixed Turkish forms ("dokuzunda"): longest matching number word wins.
  const prefix = Object.keys(words)
    .sort((a, b) => b.length - a.length)
    .find((word) => lower.startsWith(word));
  return prefix ? words[prefix] : null;
}

/** Every explicit "k of n" partition (0 < k < n ≤ 1000) stated in the text. */
export function extractPartitions(text: string): Partition[] {
  const found = new Map<string, Partition>();
  const add = (k: number | null, n: number | null) => {
    if (k === null || n === null || !(k > 0 && k < n && n <= 1000)) return;
    found.set(`${k}/${n}`, { k, n });
  };
  for (const m of text.matchAll(EN_PARTITION)) {
    add(toNumber(m[1], EN_NUMBERS), toNumber(m[2], EN_NUMBERS));
  }
  for (const m of text.matchAll(TR_PARTITION)) {
    // Turkish puts the whole first: "<n> <noun-GEN> <k>-LOC".
    const kToken = m[0].slice(m[0].lastIndexOf(m[2]));
    add(toNumber(kToken, TR_NUMBERS), toNumber(m[1], TR_NUMBERS));
  }
  return [...found.values()];
}

/** Patterns that refer to the n−k cases a partition leaves out. */
function remainderPatterns({ k, n }: Partition): RegExp[] {
  const r = n - k;
  const trR = Object.entries(TR_NUMBERS).find(([, v]) => v === r)?.[0];
  const enR = Object.entries(EN_NUMBERS).find(([, v]) => v === r)?.[0];
  const rTr = trR ? `${r}|${trR}|tek` : `${r}|tek`;
  const rEn = enR ? `${r}|${enR}` : `${r}`;
  const patterns = [
    'geri\\s+kalan',
    `(?<!(?:açık|belirsiz|yanıtsız|cevapsız)\\s)(?<![\\p{L}])kalan\\s+${L}+(?:da|de|ta|te)(?![\\p{L}])`,
    `(?:kalan|diğer)\\s+(?:${rTr})(?![\\p{L}\\d])(?!\\s+deyişle)`,
    `(?<![\\p{L}\\d])(?:${rTr})['’]?(?:inde|ında|unda|ünde|sinde|sında|sunda|sünde)\\s+(?:ise|da|de|ta|te)(?![\\p{L}])`,
    '(?<![\\p{L}])remaining(?![\\p{L}])',
    `(?<![\\p{L}])the\\s+other\\s+(?:one|${rEn})(?![\\p{L}\\d])`,
  ];
  if (r === 1) {
    const trOrdinal = TR_ORDINALS[n];
    const enOrdinal = EN_ORDINALS[n];
    patterns.push(
      `(?<![\\p{L}\\d%])${n}(?:\\.|['’]?(?:uncu|üncü|ıncı|inci|ncı|nci|ncu|ncü|th))(?=\\s|$)`,
    );
    if (trOrdinal) patterns.push(`(?<![\\p{L}])${trOrdinal}(?![\\p{L}])`);
    if (enOrdinal) patterns.push(`(?<![\\p{L}])${enOrdinal}(?![\\p{L}])`);
  }
  return patterns.map((p) => new RegExp(p, 'iu'));
}

function variants(text: string): string[] {
  return [text.toLocaleLowerCase('tr-TR'), text.toLowerCase()];
}

/** Sentences, without splitting after ordinals such as "10." or decimals. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[^\d\s][.!?…])\s+|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Sentences in `generated` that state something about the unreported remainder of a "k of n"
 * partition found in `source`, without framing it as unknown. Partitions whose remainder the
 * source itself describes are skipped.
 */
export function findAbsenceInferences(generated: string[], source: string): AbsenceInference[] {
  const partitions = extractPartitions(source).filter(
    (p) => !remainderPatterns(p).some((re) => variants(source).some((v) => re.test(v))),
  );
  if (partitions.length === 0) return [];
  const findings: AbsenceInference[] = [];
  for (const text of generated) {
    for (const sentence of splitSentences(text)) {
      const forms = variants(sentence);
      if (forms.some((v) => UNCERTAINTY.test(v))) continue;
      const hit = partitions.find((p) =>
        remainderPatterns(p).some((re) => forms.some((v) => re.test(v))),
      );
      if (hit) findings.push({ partition: `${hit.k}/${hit.n}`, sentence });
    }
  }
  return findings;
}

/**
 * Absence in the abstract is not absence in the paper. When only the abstract (or a few selected
 * passages) was read, a sentence must not say that the STUDY does not do something ("Simülasyondan
 * gerçek robota aktarım bu çalışmada ele alınmıyor"); it may only say the ABSTRACT does not mention
 * it ("... özette ele alınmıyor").
 *
 * Deliberately narrow (Turkish output, lower-cased with Turkish rules):
 * - flagged: a negated research activity ("ele alınmıyor", "test edilmemiş", "incelenmiyor",
 *   "karşılaştırmıyor", "yer almıyor", ...), a negated reporting / method verb ("bildirmiyor",
 *   "içermiyor", "ölçmüyor", ...) in a sentence whose subject is the study itself ("bu çalışmada",
 *   "makale", "yazarlar"), or the study characterised as non-empirical ("çalışma deneysel değil");
 *   "Sistem insan müdahalesi içermiyor" describes the method and is allowed;
 * - allowed: a clause scoped to the abstract ("özet…") or, when excerpts were given, to the
 *   inspected passages ("incelenen bölümlerde"), about what PaperMorning read ("tam metin ...
 *   incelenmedi"), or explicitly uncertain ("bilinmiyor", "belirsiz"). Attribution to the
 *   authors ("yazarlar ... belirtiyor") is not an exemption: the attributed negative must itself
 *   be stated in the evidence.
 * - allowed: an EXPLICITLY REPORTED negative. When the evidence the writer was given states the
 *   negative itself, it is a reported result, not missing evidence: a work that presents itself
 *   as non-empirical ("In this perspective ...", "no experimental data") licenses only claims
 *   about the work's empirical basis ("ampirik bulgu yok", "çalışma deneysel değil");
 *   "their applicability to neuroregeneration remains to be tested" licenses only a testing claim
 *   about the same subject ("nörorejenerasyona uygulanabilirliği sınanmamış"), linked by a
 *   specific shared term (never a number or a generic scientific word). Silence never licenses
 *   anything.
 * Exemptions apply per clause: "Özette bildirilmiyor; çalışma deneysel olarak sınanmamış" is still
 * flagged for its second clause. Epistemic verbs about evidence ("göstermiyor", "doğrulamıyor")
 * are not flagged.
 */
const TR_LETTER = 'a-zçğıöşüâîû';
const NEGATED =
  '(?:m(?:ıyor|iyor|uyor|üyor|amış|emiş|amıştır|emiştir|adığı|ediği|adı|edi|amakta|emekte))';
const ACTIVITY_STEMS = [
  'ele alın',
  'ele al',
  'yer al',
  'incelen',
  'incele',
  'irdelen',
  'irdele',
  'test edil',
  'test et',
  'sınan',
  'sına',
  'denen',
  'dene',
  'değerlendiril',
  'değerlendir',
  'karşılaştırıl',
  'karşılaştır',
  'tartışıl',
  'tartış',
  'araştırıl',
  'araştır',
  'doğrulan',
  'analiz edil',
  'analiz et',
  'simüle edil',
  'simüle et',
  'yapıl',
  'gerçekleştiril',
];
/**
 * Verbs that also describe the METHOD ("Sistem insan müdahalesi içermiyor", "Model kuvveti
 * ölçmüyor") or reporting: flagged only when the study itself is the subject.
 */
const SUBJECT_STEMS = [
  'bildiril',
  'bildir',
  'belirtil',
  'belirt',
  'raporlan',
  'raporla',
  'açıklan',
  'içer',
  'kapsan',
  'kapsa',
  'sunul',
  'sun',
  'uygulan',
  'uygula',
  'ölçül',
  'ölç',
];
const stems = (list: string[]) => list.map((s) => s.replace(/ /g, '\\s+')).join('|');
const STUDY_ACTIVITY_NEGATED = new RegExp(
  `(?<![${TR_LETTER}])(?:${stems(ACTIVITY_STEMS)})${NEGATED}`,
);
const SUBJECT_NEGATED = new RegExp(`(?<![${TR_LETTER}])(?:${stems(SUBJECT_STEMS)})${NEGATED}`);
/**
 * A negated verb in a CONDITION, not a statement about the study: "doğrulanmadıkça" (unless /
 * as long as not), "test edilmediyse", "sınanmamışsa", "incelenmiyorsa" (if not),
 * "doğrulanmadığında" (when not), "doğrulanmadığı sürece / takdirde / durumda" (provided not).
 * "Okyanus koşullarının gerçekçiliği doğrulanmadıkça saha güveni sınırlı" makes no claim about
 * what the study did. Factual forms are NOT conditions and stay checked: "doğrulanmadı",
 * "doğrulanmamış", "doğrulanmadığı için" (because), "doğrulanmadığı halde" (although),
 * "doğrulanmadığını belirtiyor", "doğrulanmadıkları". Tested from the negation's start.
 */
const CONDITIONAL_NEGATION = new RegExp(
  `^(?:${stems(ACTIVITY_STEMS)}|${stems(SUBJECT_STEMS)})(?:` +
    [
      'm[ae]d[ıi]k[çc][ae]',
      'm[ae]d[ıi]ys[ae]',
      'm[ae]m[ıi]şs[ae]',
      'm[ıiuü]yors[ae]',
      'm[ae]d[ıi](?:ğ[ıi]|kl[ae]r[ıi])nd[ae]',
      `m[ae]d[ıi](?:ğ[ıi]|kl[ae]r[ıi]|ğ[ıi]m[ıi]z)\\s+(?:sürece|müddetçe|takdirde|durumda|durumlarda|koşuluyla|şartıyla)`,
    ].join('|') +
    `)(?![${TR_LETTER}])`,
);
/** The study as subject: "çalışma", "makale", "yazarlar", or a paper key ("P2") in a report. */
const STUDY_SUBJECT = new RegExp(
  `(?<![${TR_LETTER}])(?:çalışma|makale|araştırma|yazar)|(?<![${TR_LETTER}\\d])p\\d{1,3}(?!\\d)`,
);
/** "Çalışma deneysel değil", "makale ampirik bir çalışma değil": the study's nature, negated. */
const NON_EMPIRICAL_NATURE = new RegExp(
  `(?<![${TR_LETTER}])(?:deneysel|ampirik|empirik)\\s+(?:bir\\s+)?(?:(?:çalışma|araştırma|makale)\\s+)?değil`,
);
const ABSTRACT_SCOPE = /özet|abstract/;
/** "Özetle, ..." means "in short" and scopes nothing. */
const SUMMARY_ADVERB = new RegExp(`(?<![${TR_LETTER}])özetle(?:\\s*,|\\s+söylemek)`, 'g');
/** About what PaperMorning read ("Tam metin ve tablolar incelenmedi"), not about the study. */
const READING_SCOPE = /tam\s+metin|tam\s+metn|papermorning/;
/** Only with excerpts: "incelenen bölümlerde", "seçilen pasajlarda", "verilen alıntılarda". */
const EXCERPT_SCOPE = new RegExp(
  `(?<![${TR_LETTER}])(?:incelenen|seçilen|seçilmiş|verilen|alıntılanan)\\s+(?:${'[' + TR_LETTER + ']+\\s+'}){0,2}?(?:bölüm|kısım|pasaj|alıntı)`,
);
const EXPLICIT_UNCERTAINTY =
  /bilinmiyor|bilinmemektedir|belirsiz|net değil|açık değil|anlaşılmıyor/;

/** Clauses of one sentence: ";" / dash / contrastive conjunctions start a new claim. */
export function splitClauses(sentence: string): string[] {
  return sentence
    .split(/\s*;\s*|\s+[—–-]\s+|,\s*(?=(?:ancak|ama|fakat|oysa|ne var ki|buna karşın)\s)/u)
    .map((c) => c.trim())
    .filter(Boolean);
}

export interface ScopeCheckOptions {
  /**
   * The text the writer was actually given (abstract, and any full-text excerpts). Only an
   * explicit negative stated here can license a study-scope absence claim.
   */
  evidence?: string;
  /** Selected full-text passages were given: "incelenen bölümlerde ..." is a valid scope too. */
  excerpts?: boolean;
}

/**
 * Sentences that turn "not in what was read" into "not in the study" (abstract-only sources or
 * abstract plus selected excerpts), unless the given evidence explicitly reports that negative.
 */
export function findStudyScopeAbsenceClaims(
  generated: string[],
  options: ScopeCheckOptions = {},
): string[] {
  const negatives = options.evidence ? explicitNegativesOf(options.evidence) : null;
  const violations = studyScopeViolations(generated, {
    excerpts: options.excerpts,
    licensed: (segment) => negatives !== null && licensedByExplicitNegative(segment, negatives),
  });
  return [...new Set(violations.map((v) => v.sentence))];
}

/** List separators that end one negated statement and start the next within a clause. */
const SEGMENT_SEPARATOR = /,|;|\s(?:ve|veya|ya da)\s/g;

/**
 * Each study-scope negation of a clause with the words that belong to it: from the previous list
 * separator to the end of the negated verb ("..., deneysel bulgu içermediğini ve ..." yields
 * "deneysel bulgu içermediği"). A compound sentence is judged negation by negation, so a
 * supported statement never licenses its unsupported neighbour.
 */
function negationSegments(clause: string, studySubject: boolean): string[] {
  const patterns = [
    STUDY_ACTIVITY_NEGATED,
    ...(studySubject ? [SUBJECT_NEGATED, NON_EMPIRICAL_NATURE] : []),
  ];
  const segments: string[] = [];
  for (const pattern of patterns) {
    for (const match of clause.matchAll(new RegExp(pattern.source, 'g'))) {
      if (pattern !== NON_EMPIRICAL_NATURE && CONDITIONAL_NEGATION.test(clause.slice(match.index)))
        continue; // a condition ("doğrulanmadıkça"), not a negative about the study
      const before = clause.slice(0, match.index);
      let start = 0;
      for (const separator of before.matchAll(SEGMENT_SEPARATOR)) {
        start = separator.index + separator[0].length;
      }
      segments.push(clause.slice(start, match.index + match[0].length).trim());
    }
  }
  return segments;
}

export interface StudyScopeViolation {
  sentence: string;
  /** The negated statement that no evidence licensed. */
  segment: string;
}

/**
 * Study-scope negations (see above) that are neither scoped to what was read nor licensed by the
 * caller. `licensed` decides with the evidence that applies to the text being checked: callers
 * with several sources (the Ufuk Raporu) pass the cited paper's own evidence, never a pool.
 */
export function studyScopeViolations(
  generated: string[],
  options: { excerpts?: boolean; licensed: (segment: string) => boolean },
): StudyScopeViolation[] {
  const violations: StudyScopeViolation[] = [];
  for (const text of generated) {
    for (const sentence of splitSentences(text)) {
      const s = sentence.toLocaleLowerCase('tr');
      const studySubject = STUDY_SUBJECT.test(s);
      for (const clause of splitClauses(s)) {
        if (isScoped(clause, options)) continue;
        for (const segment of negationSegments(clause, studySubject)) {
          if (!options.licensed(segment)) violations.push({ sentence, segment });
        }
      }
    }
  }
  return violations;
}

/**
 * Scoped to what was read, or explicitly uncertain. Attribution ("yazarlar ... belirtiyor") is
 * NOT a scope: an attributed negative is still a claim about the study and needs an explicit
 * negative in the evidence (see licensedByExplicitNegative).
 */
function isScoped(clause: string, options: ScopeCheckOptions): boolean {
  return (
    ABSTRACT_SCOPE.test(clause.replace(SUMMARY_ADVERB, ' ')) ||
    READING_SCOPE.test(clause) ||
    (options.excerpts === true && EXCERPT_SCOPE.test(clause)) ||
    EXPLICIT_UNCERTAINTY.test(clause)
  );
}

// ---------------------------------------------------------------------------------------------
// Explicitly reported negatives (source side, English or Turkish; matched lower-cased).

/**
 * A claim about the WORK's empirical basis as a whole: "ampirik bulgu/veri yok", "deney
 * içermiyor", "çalışma deneysel değil". Not "X deneysel olarak sınanmamış" (a specific claim).
 */
const WHOLE_WORK_EMPIRICAL = new RegExp(
  [
    `(?<![${TR_LETTER}])(?:ampirik|empirik|deneysel)\\s+(?:bir\\s+)?(?:bulgu|veri|sonuç|kanıt|değerlendirme|doğrulama|çalışma|deney)`,
    `(?<![${TR_LETTER}])deney(?:ler)?(?:i|e)?\\s+(?:içer|yapıl|sunul|bildiril|raporlan|yer\\s+al)`,
    NON_EMPIRICAL_NATURE.source,
  ].join('|'),
);
const CLAIM_TESTING =
  /sına|test|doğrula|değerlendiril|uygulanabilirli|denen|kanıtlan|valide|deneme/;

/** The work explicitly presents itself as non-empirical (never inferred from silence). */
const SOURCE_NON_EMPIRICAL = new RegExp(
  [
    'position paper',
    'perspective (?:paper|article|piece)',
    '(?:this|our|in this) perspective',
    'viewpoint (?:paper|article)',
    'vision paper',
    'opinion (?:paper|piece|article)',
    'purely (?:theoretical|conceptual)',
    '(?:conceptual|theoretical) (?:paper|essay|proposal)',
    'thought experiment',
    'no (?:new )?(?:empirical|experimental) (?:data|results?|evidence|study|studies|validation|evaluation|work)',
    'without (?:any )?(?:empirical|experimental) (?:data|results?|evidence|validation|evaluation|testing)',
    'not (?:yet )?(?:been )?(?:empirically|experimentally) (?:tested|validated|evaluated|verified)',
    // Self-described research proposals and prospective (not yet conducted) work, as in the
    // 2026-11-29 source: "The working edition is prospective rather than experimental.",
    // "Prospective, nonclinical research proposals."
    '(?:prospective|theoretical|conceptual|speculative) rather than (?:experimental|empirical)',
    '(?:is|are) not (?:an? )?(?:experimental|empirical) (?:study|studies|work|paper|report)',
    '(?:prospective|non-?clinical)(?:,? (?:prospective|non-?clinical))? research proposals?',
    'no experiments (?:are|were) (?:performed|conducted|carried out)',
  ].join('|'),
);
/** Any empirical claim in the evidence contradicts a "non-empirical work" reading. */
const SOURCE_EMPIRICAL_WORK =
  /\b(?:we (?:evaluate|test|measure|validate|benchmark|train|conduct|ran|run|collected?|recruit)|experiments? (?:show|demonstrate|confirm|reveal)|results (?:show|demonstrate|indicate)|outperforms?|state-of-the-art|on (?:the )?\w+ (?:dataset|benchmark))/;
/** A sentence saying something was NOT tested / remains to be tested (the negative itself). */
const SOURCE_UNTESTED = new RegExp(
  [
    '(?:not|never)\\s+(?:yet\\s+)?(?:been\\s+)?(?:empirically\\s+|experimentally\\s+|clinically\\s+)?(?:tested|validated|evaluated|verified|applied|demonstrated|examined|assessed)',
    '\\buntested\\b',
    '\\bunvalidated\\b',
    '(?:yet|remains?|remain) to be (?:tested|validated|evaluated|verified|applied|demonstrated|examined|assessed|seen|determined|established)',
    '(?:left|leave|leaves) .{0,60}(?:for|to) future (?:work|research|studies)',
    'future (?:work|studies|research|experiments) (?:will|should|must|could|may|is needed|are needed)',
    '(?:requires?|needs?|awaits?|awaiting|warrants?) (?:further |experimental |empirical |clinical )?(?:validation|testing|verification|evaluation)',
    'sınanmadı|sınanmamış|test edilmedi|test edilmemiş|doğrulanmadı|doğrulanmamış',
  ].join('|'),
);

export interface ExplicitNegatives {
  nonEmpiricalWork: boolean;
  untested: string[];
}

/** The explicit negatives ONE source states (never pool several sources before calling this). */
export function explicitNegativesOf(evidence: string): ExplicitNegatives {
  const lower = evidence.toLocaleLowerCase('tr');
  return {
    nonEmpiricalWork: SOURCE_NON_EMPIRICAL.test(lower) && !SOURCE_EMPIRICAL_WORK.test(lower),
    untested: splitSentences(lower).filter((s) => SOURCE_UNTESTED.test(s)),
  };
}

export function licensedByExplicitNegative(clause: string, negatives: ExplicitNegatives): boolean {
  // The work itself says it has no empirical part: that licenses only claims about the WORK's
  // empirical basis ("ampirik bulgu yok", "çalışma deneysel değil"), never a claim that some
  // specific thing was not tested.
  if (negatives.nonEmpiricalWork && WHOLE_WORK_EMPIRICAL.test(clause)) return true;
  // A specific "X remains to be tested" licenses only a testing claim about that same X, linked
  // by a specific shared term (not a number, not a generic scientific word).
  return (
    CLAIM_TESTING.test(clause) &&
    negatives.untested.some((sentence) => sharesAnchor(clause, sentence))
  );
}

/**
 * Generic scientific loanwords (either language) that would anchor anything to anything; their
 * 7-character cognate keys never count as a shared subject.
 */
const GENERIC_WORDS = [
  'algorithm algoritma simulation simülasyon technology teknoloji potential potansiyel',
  'performance performans optimization optimizasyon parameter parametre analytical analitik',
  'systematic sistematik methodology metodoloji experiment eksperiment experimental',
  'transfer protocol protokol procedure prosedür strategy strateji control kontrol',
  'application aplikasyon validation validasyon evaluation evaluasyon platform prototype',
  'prototip material materyal mechanism mekanizma standard standart implementation',
  'integration entegrasyon configuration konfigürasyon calibration kalibrasyon',
  'classification klasifikasyon robotic robotik dynamic dinamik statistic istatistik',
  'molecular moleküler quantum kuantum framework benchmark dataset hypothesis hipotez',
  'concept konsept specific spesifik efficient efektif effective practical pratik',
]
  .join(' ')
  .split(' ');
const GENERIC_KEYS = [...new Set(GENERIC_WORDS.map((w) => cognateKey(w).slice(0, 7)))].filter(
  (k) => k.length === 7,
);

/**
 * Turkish/English loanword key: "nörorejenerasyona" and "neuroregeneration" both become
 * "nororegenerasiona…" / "nororegenerasion"; compared by a common prefix of 7+ characters.
 */
export function cognateKey(token: string): string {
  return token
    .toLocaleLowerCase('tr')
    .replace(/eu/g, 'o')
    .replace(/[öô]/g, 'o')
    .replace(/[üû]/g, 'u')
    .replace(/[ıîï]/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/â/g, 'a')
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/tion/g, 'syon')
    .replace(/sion/g, 'syon')
    .replace(/x/g, 'ks')
    .replace(/q|c/g, 'k')
    .replace(/j/g, 'g')
    .replace(/w/g, 'v')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
}

/** Specific terms only: numbers and generic scientific words never anchor a licence. */
function anchorKeys(text: string): string[] {
  return (text.match(/\p{L}{6,}/gu) ?? [])
    .map(cognateKey)
    .filter((k) => k.length >= 7 && !GENERIC_KEYS.some((g) => k.startsWith(g)));
}

function sharesAnchor(claim: string, sourceSentence: string): boolean {
  const a = anchorKeys(claim);
  const b = anchorKeys(sourceSentence);
  return a.some((x) => b.some((y) => commonPrefix(x, y) >= 7));
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}
