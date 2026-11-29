import { studyScopeViolations } from '../../../src/common/text/evidence-grounding';
import { KnowledgeLevel } from '../../../src/domain/account';
import {
  MAX_OUTLOOK_VIOLATIONS,
  OUTLOOK_VALIDATOR_REVISION,
} from '../../../src/domain/publication/service/outlook-diagnostics';
import {
  applyOutlookPatch,
  buildRepairPlan,
  MAX_REPAIR_PROMPT_BYTES,
  repairPaperOf,
  RepairField,
} from '../../../src/domain/publication/service/outlook-repair';
import {
  inspectOutlookResponse,
  OutlookPaper,
  OutlookService,
  parseOutlookResponse,
} from '../../../src/domain/publication/service/outlook.service';
import { LlmService } from '../../../src/service/llm/llm.service';
import { EMPIRICAL_ABSTRACT, P2_ABSTRACT } from '../../fixtures/outlook-citation.fixture';
import {
  claimIndex,
  CONDITIONAL_SENTENCE,
  draftResponse,
  FlatResponse,
  GRASP_ABSTRACT,
  P2_FREE_SENTENCE,
  productionEdition,
  productionLengthEdition,
  UNNAMED_NEGATIVE,
} from '../../fixtures/outlook-drafts.fixture';
import { testConfig } from '../../support/test-config';

const meta = { fingerprint: 'fp', model: 'claude-sonnet-5-5' };
const inspect = (r: unknown, papers: OutlookPaper[] = productionEdition()) =>
  inspectOutlookResponse(r, papers, meta);
const SCOPE = 'outlook.grounding.study-scope';

describe('diagnosis: the conditional rejection (2026-11-29, citation-1 attempt 1)', () => {
  it('before r2 the negated stem inside "-madıkça" was read as a factual negative', () => {
    // The segment the r1 check flagged was "okyanus koşullarının gerçekçiliği doğrulanmadı":
    // "doğrulan" + "madı", a prefix of the conditional "doğrulanmadıkça" (unless verified).
    expect(studyScopeViolations([CONDITIONAL_SENTENCE], { licensed: () => false })).toEqual([]);
  });

  it.each([
    [
      'EVIDENCE claim (P1)',
      (r: FlatResponse) => (r.claims[claimIndex(r, 'EVIDENCE')].statement = CONDITIONAL_SENTENCE),
    ],
    [
      'DIRECTION claim (all)',
      (r: FlatResponse) => (r.claims[claimIndex(r, 'DIRECTION')].statement = CONDITIONAL_SENTENCE),
    ],
    ['uncertainties (free)', (r: FlatResponse) => (r.uncertainties = [CONDITIONAL_SENTENCE])],
    ['academic risks', (r: FlatResponse) => (r.opportunities[0].risks = [CONDITIONAL_SENTENCE])],
    ['teaser (free)', (r: FlatResponse) => (r.teaser = CONDITIONAL_SENTENCE)],
  ])('is accepted in a %s', (_, mutate) => {
    expect(inspect(draftResponse(mutate)).violations).toEqual([]);
  });
});

describe('diagnosis: "P2 ise deneysel bulgu içermiyor." (citation-1 attempt 2)', () => {
  // P2's own abstract: "Prospective, nonclinical research proposals ... not experimental findings."
  it('is accepted where P2 is cited (no pooling involved)', () => {
    for (const keys of [['P2'], ['P1', 'P2'], ['P1', 'P2', 'P3', 'P4']]) {
      const r = draftResponse((x) =>
        x.claims.push({
          section: 'EVIDENCE',
          statement: P2_FREE_SENTENCE,
          paperKeys: keys,
          kind: '',
          evidenceStrength: '',
        } as never),
      );
      expect(inspect(r).violations).toEqual([]);
    }
  });

  it('a claim that does not cite P2 is a citation error, not a grounding error', () => {
    const r = draftResponse(
      (x) => (x.claims[claimIndex(x, 'EVIDENCE')].statement = P2_FREE_SENTENCE),
    );
    expect(inspect(r).violations).toEqual([
      expect.objectContaining({
        rule: 'outlook.citation.uncited-paper',
        field: 'evidence[0].statement',
        path: 'claims[2].statement',
        paperKeys: ['P1'],
        named: ['P2'],
        segment: 'P2',
      }),
    ]);
    expect(inspect(r).message).toBe('evidence[0] names P2 but cites P1');
  });

  it.each([
    ['teaser', 'teaser', 'teaser.text', (r: FlatResponse) => (r.teaser = P2_FREE_SENTENCE)],
    [
      'direction',
      'direction',
      'development.direction',
      (r: FlatResponse) => (r.direction = P2_FREE_SENTENCE),
    ],
    [
      'uncertainties[1]',
      'uncertainties[1]',
      'development.uncertainties[1]',
      (r: FlatResponse) => r.uncertainties.push(P2_FREE_SENTENCE),
    ],
    [
      'gapSynthesis',
      'gapSynthesis',
      'insufficientEvidence.synthesis',
      (r: FlatResponse) => (r.gapSynthesis = P2_FREE_SENTENCE),
    ],
    [
      'nextAction',
      'nextAction',
      'nextStep.action',
      (r: FlatResponse) => (r.nextAction = P2_FREE_SENTENCE),
    ],
  ])(
    'in the free field %s: rejected by r1 (unattributed, never licensed), accepted by r2 (P2 is named and states it)',
    (_, path, field, mutate) => {
      const named = inspect(draftResponse(mutate));
      expect(named.violations).toEqual([]);
      // The same negative WITHOUT the explicit attribution keeps failing, with exact paths.
      const unnamed = inspect(
        draftResponse((r) => {
          mutate(r);
          const text = JSON.stringify(r).replace(P2_FREE_SENTENCE, UNNAMED_NEGATIVE);
          Object.assign(r, JSON.parse(text));
        }),
      );
      expect(unnamed.violations).toEqual([
        expect.objectContaining({
          rule: SCOPE,
          field,
          path,
          paperKeys: [],
          named: [],
          evidence: { basis: 'UNATTRIBUTED', papers: [] },
          repairable: true,
        }),
      ]);
      expect(unnamed.message).toBe(
        `absence in an abstract stated as absence in the study (write "özette ..."): "${UNNAMED_NEGATIVE}"`,
      );
    },
  );
});

describe('counterexamples that stay rejected', () => {
  const free = (teaser: string) => inspect(draftResponse((r) => (r.teaser = teaser)));
  it.each([
    'P1 deneysel bulgu içermiyor.', // P1 is empirical: its abstract does not state this
    'P1 ve P2 deneysel bulgu içermiyor.', // coordinated subjects: every one must state it
    "P1, P2'nin aksine deneysel bulgu içermiyor.",
    'Hiçbir çalışma deneysel bulgu içermiyor.',
    'P3 sahada test edilmedi.', // factual negative, not stated by P3
  ])('free field: %s', (teaser) => {
    expect(free(teaser).violations.map((v) => v.rule)).toContain(SCOPE);
  });

  it('cited claim: "P1 ve P2 ..." citing both is judged against both (was accepted by r1)', () => {
    const r = draftResponse(
      (x) =>
        (x.claims[claimIndex(x, 'CONTRAST')].statement =
          'Ayrışma: P1 ve P2 deneysel bulgu içermiyor.'),
    );
    expect(inspect(r).violations).toEqual([
      expect.objectContaining({
        rule: SCOPE,
        evidence: expect.objectContaining({
          papers: [
            { paperKey: 'P2', coverage: 'ABSTRACT_ONLY' },
            { paperKey: 'P1', coverage: 'ABSTRACT_ONLY' },
          ],
        }),
      }),
    ]);
  });
});

describe('Turkish morphology: conditions, hypotheses and proposals are not study negatives', () => {
  const flagged = (s: string) => studyScopeViolations([s], { licensed: () => false }).length > 0;
  it.each([
    'Model sahada doğrulanmadıkça sonuçlar genellenemez.',
    'Yöntem gerçek hastalarda test edilmedikçe klinik iddia kurulamaz.',
    'Sonuç bağımsız olarak sınanmadıysa temkinli olunmalı.',
    'Veri seti incelenmemişse karşılaştırma eksik kalır.',
    'Hata payı değerlendirilmiyorsa güven aralığı anlamsızdır.',
    'Sistem doğrulanmadığında operatör devreye girmeli.',
    'Ölçüm doğrulanmadığı sürece sonuçlar ön bulgudur.',
    'Kalibrasyon yapılmadığı takdirde sapma büyüyebilir.',
    'Modeller sınanmadıkları sürece öneri olarak kalır.',
    'Bu hipotez sahada sınanmalı.',
    'Yaklaşımın gerçek robotlarda test edilmesi gerekir.',
    'Önerilen deney: önce simülasyonda doğrulanması, sonra sahada denenmesi.',
  ])('allowed: %s', (sentence) => {
    expect(flagged(sentence)).toBe(false);
  });

  it.each([
    'Model sahada doğrulanmadı.',
    'Yöntem gerçek hastalarda test edilmemiş.',
    'Sistem sahada doğrulanmadığı için güven sınırlı.', // because: factual
    'Model doğrulanmadığı halde yayımlandı.', // although: factual
    'Yazarlar modelin sahada doğrulanmadığını belirtiyor.',
    'Bu çalışmada transfer incelenmiyor.',
    'Sahada denenmedikleri görülüyor.',
    // Compound sentence: the condition is fine, the factual clause is not.
    'Saha koşulları doğrulanmadıkça güven sınırlı; model gerçek robotta test edilmedi.',
  ])('flagged: %s', (sentence) => {
    expect(flagged(sentence)).toBe(true);
  });
});

describe('structured diagnostics', () => {
  it('collects every independent violation with rule, paths, citations and evidence scope', () => {
    const r = draftResponse((x) => {
      x.claims[claimIndex(x, 'EVIDENCE')].statement =
        'Yazarlar hesaplamanın %47 azaldığını bildiriyor.';
      x.teaser = UNNAMED_NEGATIVE;
      x.uncertainties = ['Ölçek belirsiz.', 'P3 sahada test edilmedi.'];
      x.claims[claimIndex(x, 'WEEK_OVERVIEW')].statement = 'Bu hafta P9 öne çıktı.';
    });
    const result = inspect(r);
    expect(result.repairable).toBe(true);
    expect(result.violations.map((v) => [v.rule, v.field, v.path, v.evidence.basis])).toEqual([
      ['outlook.citation.unknown-paper', 'weekOverview.statement', 'claims[1].statement', 'NAMED'],
      ['outlook.grounding.numeric', 'evidence[0].statement', 'claims[2].statement', 'CITED'],
      [SCOPE, 'development.uncertainties[1]', 'uncertainties[1]', 'NAMED'],
      [SCOPE, 'teaser.text', 'teaser', 'UNATTRIBUTED'],
    ]);
    const numeric = result.violations[1];
    expect(numeric).toMatchObject({ segment: '47', paperKeys: ['P1'], named: [] });
    expect(numeric.evidence.papers).toEqual([{ paperKey: 'P1', coverage: 'ABSTRACT_ONLY' }]);
    for (const v of result.violations) {
      expect(v.guidance.length).toBeGreaterThan(20);
      expect(v.guidance.length).toBeLessThan(500);
    }
    // validateOutlook's single message is unchanged (the first non-numeric violation).
    expect(result.message).toBe('weekOverview names unknown papers P9');
    expect(() => parseOutlookResponse(r, productionEdition(), meta)).toThrow(
      'Outlook output invalid: weekOverview names unknown papers P9',
    );
  });

  it('the numbers message keeps its exact format when numbers are the only problem', () => {
    const r = draftResponse(
      (x) =>
        (x.claims[claimIndex(x, 'EVIDENCE')].statement =
          'Yazarlar hesaplamanın %47 azaldığını bildiriyor.'),
    );
    expect(inspect(r).message).toMatch(
      /^numbers not present in the analyses: 47 \[evidence\[0\]\.statement: "Yazarlar hesaplamanın %47/,
    );
  });

  it('is bounded: violations beyond the limit are counted, and then not repaired', () => {
    // 25 unsupported numbers in one free field: one violation per sentence.
    const sentences = Array.from(
      { length: MAX_OUTLOOK_VIOLATIONS + 5 },
      (_, i) => `Kazanç ${101 + i} birim.`,
    );
    const r = draftResponse((x) => (x.direction = sentences.join(' ')));
    const result = inspect(r);
    expect(result.violations).toHaveLength(MAX_OUTLOOK_VIOLATIONS);
    expect(result.omitted).toBe(5);
    const plan = buildRepairPlan({
      response: r,
      violations: result.violations,
      omitted: result.omitted,
      papers: productionEdition().map(repairPaperOf),
      effort: true,
    });
    expect(plan).toEqual({
      repairable: false,
      reason: `more than ${MAX_OUTLOOK_VIOLATIONS} violations`,
    });
  });

  it('structural failures stop at the first one and are not repairable', () => {
    const r = draftResponse((x) => (x.claims[0].paperKeys = ['P7', 'P8']));
    const result = inspect(r);
    expect(result).toMatchObject({
      report: null,
      repairable: false,
      message: 'synthesis cites unknown papers P7, P8',
    });
    expect(result.violations).toEqual([
      expect.objectContaining({ rule: 'outlook.structure', repairable: false, path: null }),
    ]);
    const notAnObject = inspect('text');
    expect(notAnObject.violations[0]).toMatchObject({
      rule: 'outlook.structure',
      sentence: 'not an object',
    });
  });

  it('names the validator revision that judged a draft', () => {
    expect(OUTLOOK_VALIDATOR_REVISION).toBe('citation-1.r2');
  });
});

describe('targeted repair', () => {
  const papers = productionEdition();
  const planFor = (r: FlatResponse, editionPapers: OutlookPaper[] = papers) => {
    const result = inspect(r, editionPapers);
    return buildRepairPlan({
      response: r,
      violations: result.violations,
      omitted: result.omitted,
      papers: editionPapers.map(repairPaperOf),
      effort: true,
    });
  };
  const invalid = () =>
    draftResponse((x) => {
      x.uncertainties = ['Ölçek belirsiz.', UNNAMED_NEGATIVE];
      x.claims.push({
        section: 'EVIDENCE',
        statement: 'P2 sahada test edilmedi.',
        paperKeys: ['P2'],
        kind: '',
        evidenceStrength: '',
      } as never);
    });

  it('asks only for the failing fields, with only the evidence they were judged against', () => {
    const plan = planFor(invalid());
    if (!plan.repairable) throw new Error(plan.reason);
    expect(plan.allowlist).toEqual<RepairField[]>([
      { path: 'claims[6].statement', type: 'text', paperKeys: ['P2'], maxChars: 1500, maxItems: 4 },
      { path: 'uncertainties[1]', type: 'text', paperKeys: null, maxChars: 500, maxItems: 4 },
    ]);
    expect(plan.evidenceKeys).toEqual(['P2']);
    const prompt = plan.request.prompt;
    expect(prompt).toContain('Prospective, nonclinical research proposals');
    // No leakage: the other papers' sources and the validated fields are not sent.
    expect(prompt).not.toContain(EMPIRICAL_ABSTRACT.slice(0, 40));
    expect(prompt).not.toContain(GRASP_ABSTRACT.slice(0, 40));
    expect(prompt).not.toContain('Çalışmalar daha verimli öğrenmeye işaret ediyor'); // synthesis
    expect(prompt).not.toContain('Depo robotlarında'); // industry opportunity
    expect(plan.request).toMatchObject({ task: 'OUTLOOK_REPAIR', maxTokens: 4000, effort: 'low' });
    expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(MAX_REPAIR_PROMPT_BYTES);
  });

  it('applies a valid patch deterministically; validated fields stay byte-identical', () => {
    const r = invalid();
    const plan = planFor(r);
    if (!plan.repairable) throw new Error(plan.reason);
    const patch = {
      edits: [
        {
          path: 'claims[6].statement',
          text: 'P2 yazarları çalışmanın deneysel bulgu içermediğini belirtiyor.',
          items: [],
        },
        {
          path: 'uncertainties[1]',
          text: 'Sahadaki deneysel doğrulama özette belirtilmiyor.',
          items: [],
        },
      ],
    };
    const applied = applyOutlookPatch(r, patch, plan.allowlist, ['P1', 'P2', 'P3', 'P4']);
    if (!applied.ok) throw new Error(applied.reason);
    const after = applied.response as FlatResponse;
    expect(inspect(after).violations).toEqual([]);
    expect(r.uncertainties[1]).toBe(UNNAMED_NEGATIVE); // the draft itself is not mutated
    const strip = (x: FlatResponse) => {
      const copy = structuredClone(x);
      copy.claims[6].statement = '';
      copy.uncertainties[1] = '';
      return copy;
    };
    expect(strip(after)).toEqual(strip(r));
    expect(applyOutlookPatch(r, patch, plan.allowlist, ['P1', 'P2', 'P3', 'P4'])).toEqual(applied);
  });

  it('a patch that applies but is still wrong is not valid: the whole report is revalidated', () => {
    const r = invalid();
    const plan = planFor(r);
    if (!plan.repairable) throw new Error(plan.reason);
    const applied = applyOutlookPatch(
      r,
      {
        edits: [
          { path: 'uncertainties[1]', text: 'Hiçbir çalışma sahada test edilmedi.', items: [] },
        ],
      },
      plan.allowlist,
      ['P1', 'P2', 'P3', 'P4'],
    );
    expect(applied.ok).toBe(true);
    const result = inspect((applied as { response: unknown }).response);
    expect(result.violations.map((v) => v.path)).toEqual([
      'claims[6].statement',
      'uncertainties[1]',
    ]);
  });

  const allow: RepairField[] = [
    { path: 'uncertainties[1]', type: 'text', paperKeys: null, maxChars: 500, maxItems: 4 },
    { path: 'claims[2].statement', type: 'text', paperKeys: ['P1'], maxChars: 1500, maxItems: 4 },
    { path: 'opportunities[0].risks', type: 'list', paperKeys: ['P1'], maxChars: 500, maxItems: 4 },
  ];
  const base = () =>
    draftResponse((x) => (x.uncertainties = ['Ölçek belirsiz.', UNNAMED_NEGATIVE]));
  const edit = (path: string, text = 'Özette belirtilmiyor.', items: unknown[] = []) => ({
    path,
    text,
    items,
  });
  it.each([
    ['not a patch', 'nope', 'NOT_A_PATCH'],
    ['no edits', { edits: [] }, 'NO_EDITS'],
    [
      'more edits than fields',
      {
        edits: [
          edit('uncertainties[1]'),
          edit('claims[2].statement'),
          edit('teaser'),
          edit('direction'),
        ],
      },
      'TOO_MANY_EDITS',
    ],
    ['a validated field', { edits: [edit('teaser')] }, 'PATH_NOT_ALLOWED'],
    ['the citations', { edits: [edit('claims[2].paperKeys')] }, 'PATH_NOT_ALLOWED'],
    ['the section', { edits: [edit('claims[2].section')] }, 'PATH_NOT_ALLOWED'],
    ['the maturity', { edits: [edit('opportunities[1].maturity')] }, 'PATH_NOT_ALLOWED'],
    ['a prototype path', { edits: [edit('__proto__.polluted')] }, 'PATH_NOT_ALLOWED'],
    ['a new list item', { edits: [edit('uncertainties[7]')] }, 'PATH_NOT_ALLOWED'],
    [
      'the same path twice',
      { edits: [edit('uncertainties[1]'), edit('uncertainties[1]')] },
      'DUPLICATE_PATH',
    ],
    ['a list for a text field', { edits: [edit('uncertainties[1]', '', ['a'])] }, 'WRONG_TYPE'],
    ['text for a list field', { edits: [edit('opportunities[0].risks', 'a')] }, 'WRONG_TYPE'],
    ['over-long text', { edits: [edit('uncertainties[1]', 'a'.repeat(501))] }, 'TOO_LONG'],
    [
      'control characters',
      { edits: [edit('uncertainties[1]', 'özette\u0000yok')] },
      'CONTROL_CHARACTERS',
    ],
    [
      'an unknown paper',
      { edits: [edit('uncertainties[1]', 'P9 özette belirtilmiyor.')] },
      'UNKNOWN_PAPER',
    ],
    [
      'an uncited paper',
      { edits: [edit('claims[2].statement', 'P2 yazarları bildiriyor.')] },
      'UNCITED_PAPER',
    ],
  ])('rejects the whole patch: %s', (_, patch, reason) => {
    const r = base();
    const before = JSON.stringify(r);
    const outcome = applyOutlookPatch(r, patch, allow, ['P1', 'P2', 'P3', 'P4']);
    expect(outcome).toMatchObject({ ok: false, reason });
    expect(JSON.stringify(r)).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('an allowlisted path missing from the draft is refused, never created', () => {
    const outcome = applyOutlookPatch(
      draftResponse(),
      { edits: [edit('uncertainties[1]')] },
      allow,
      ['P1', 'P2', 'P3', 'P4'],
    );
    expect(outcome).toMatchObject({ ok: false, reason: 'TARGET_MISSING' });
  });

  it('structural failures are never sent to repair (regeneration instead)', () => {
    const r = draftResponse((x) => (x.claims[0].paperKeys = ['P1']));
    expect(planFor(r)).toMatchObject({ repairable: false });
  });

  it('input size: a repair sends a fraction of a full regeneration (deterministic fixtures)', () => {
    const config = testConfig();
    const outlook = new OutlookService(
      config,
      new LlmService(config, null, {} as never),
      {} as never,
      {} as never,
      {} as never,
    );
    const bytes = (x: { system: string; prompt: string; schema: unknown }) =>
      Buffer.byteLength(x.system) +
      Buffer.byteLength(x.prompt) +
      Buffer.byteLength(JSON.stringify(x.schema));
    const llm = new LlmService(config, null, {} as never);
    const rows: Record<string, number | string>[] = [];
    for (const [name, edition] of [
      ['short abstracts', productionEdition()],
      ['production-length P2', productionLengthEdition()],
    ] as const) {
      const full = bytes(outlook.requestFor(edition, KnowledgeLevel.BEGINNER));
      // Production-like failure: one unattributed sentence and one claim citing P2.
      const plan = planFor(invalid(), edition);
      if (!plan.repairable) throw new Error(plan.reason);
      const repair = bytes(plan.request);
      // Output: the whole report again vs. a patch of the two failing fields.
      const fullOutput = Buffer.byteLength(JSON.stringify(invalid()));
      const patchOutput = Buffer.byteLength(
        JSON.stringify({
          edits: [
            {
              path: 'claims[6].statement',
              text: 'P2 yazarları çalışmanın deneysel bulgu içermediğini belirtiyor.',
              items: [],
            },
            {
              path: 'uncertainties[1]',
              text: 'Sahadaki deneysel doğrulama özette belirtilmiyor.',
              items: [],
            },
          ],
        }),
      );
      rows.push({
        edition: name,
        inputBytesFull: full,
        inputBytesRepair: repair,
        inputPercent: Math.round((100 * repair) / full),
        outputBytesFull: fullOutput,
        outputBytesRepair: patchOutput,
        outputPercent: Math.round((100 * patchOutput) / fullOutput),
        reservedUsdFull: Number(
          llm.worstCaseCostUsd(outlook.requestFor(edition, KnowledgeLevel.BEGINNER)).toFixed(4),
        ),
        reservedUsdRepair: Number(llm.worstCaseCostUsd(plan.request).toFixed(4)),
      });
      expect(repair).toBeLessThan(full * 0.5);
      expect(patchOutput).toBeLessThan(fullOutput * 0.2);
    }
    // Printed for the PR report (input bytes; tokens scale with bytes for the same text).
    console.log(JSON.stringify(rows));
  });

  it('the P2 evidence a repair carries is the source that licenses the negative', () => {
    expect(P2_ABSTRACT).toMatch(/not experimental findings/);
  });
});
