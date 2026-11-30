import { ContentCoverage } from '../../../src/common/enum/research.enum';
import { validateOutlook } from '../../../src/domain/publication/service/outlook.service';
import { issuesFromFailure } from '../../../src/domain/publication/service/validation-feedback';
import {
  citationPapers,
  EMPIRICAL_ABSTRACT,
  P2_ABSTRACT,
  P2_SENTENCE,
} from '../../fixtures/outlook-citation.fixture';
import { cannedOutlook } from '../../support/publication-fixtures';

const meta = { fingerprint: 'fp', model: 'claude-sonnet-5-5' };
/** A canned cross-study report whose first EVIDENCE claim is `statement`, citing `keys`. */
function withEvidence(statement: string, keys: string[], all: string[]) {
  const report = cannedOutlook(all) as { evidence: { statement: string; paperKeys: string[] }[] };
  report.evidence = [{ statement, paperKeys: keys }, ...report.evidence];
  return report;
}

describe('ROOT CAUSE (2026-11-29): Outlook study-scope evidence is pooled across papers', () => {
  it('accepts the production P2 sentence when P2 is the only paper', () => {
    const papers = citationPapers({ P1: P2_ABSTRACT }).map((p) => ({ ...p, paperKey: 'P2' }));
    expect(() =>
      validateOutlook(withEvidence(P2_SENTENCE, ['P2'], ['P2']), papers, meta),
    ).not.toThrow();
  });

  it('accepts it next to an unrelated empirical paper (production edition shape)', () => {
    const papers = citationPapers({ P1: EMPIRICAL_ABSTRACT, P2: P2_ABSTRACT });
    expect(() =>
      validateOutlook(withEvidence(P2_SENTENCE, ['P2'], ['P1', 'P2']), papers, meta),
    ).not.toThrow();
  });
});

describe('ROOT CAUSE, converse: evidence of one paper licenses claims cited to another', () => {
  const UNTESTED_CLAIM = 'Aday iskelelerin nörorejenerasyona uygulanabilirliği sınanmamış.';

  it('an explicit negative stated only by an uncited paper does not license the claim', () => {
    const papers = citationPapers({
      P1: 'We derive candidate scaffolds for nerve repair from published measurements.',
      P2: 'Their applicability to neuroregeneration remains to be tested in vivo.',
    });
    expect(() =>
      validateOutlook(withEvidence(UNTESTED_CLAIM, ['P1'], ['P1', 'P2']), papers, meta),
    ).toThrow(/stated as absence in the study/);
  });

  it('a number stated only by an uncited paper does not ground a claim cited to another', () => {
    const papers = citationPapers({
      P1: 'We describe a shared policy for robotic manipulation.',
      P2: EMPIRICAL_ABSTRACT, // "12 manipulation tasks", "35%"
    });
    expect(() =>
      validateOutlook(
        withEvidence('Yazarlar hesaplamanın %35 azaldığını bildiriyor.', ['P1'], ['P1', 'P2']),
        papers,
        meta,
      ),
    ).toThrow(/numbers not present/);
  });
});

describe('citation-aware Outlook grounding (citation-1)', () => {
  const run = (report: unknown, papers: ReturnType<typeof citationPapers>) => () =>
    validateOutlook(report, papers, meta);
  const SCOPE = /stated as absence in the study/;
  const edition = () => citationPapers({ P1: EMPIRICAL_ABSTRACT, P2: P2_ABSTRACT });

  it('the production P2 sentence, next to two unrelated empirical papers', () => {
    const papers = citationPapers({
      P1: EMPIRICAL_ABSTRACT,
      P2: P2_ABSTRACT,
      P3: 'We measure grasp success on 40 objects and results show a 9% gain over the baseline.',
    });
    expect(run(withEvidence(P2_SENTENCE, ['P2'], ['P1', 'P2', 'P3']), papers)).not.toThrow();
  });

  it('a genuine unsupported negative about the cited paper is still rejected', () => {
    // P2 is non-empirical, but it never says this specific thing was not tested.
    const claim = 'P2 yazarları yöntemin hastalarda sınanmadığını belirtiyor.';
    expect(run(withEvidence(claim, ['P2'], ['P1', 'P2']), edition())).toThrow(SCOPE);
    // The empirical paper cannot be called non-empirical.
    expect(
      run(
        withEvidence('P1 yazarları deneysel bulgu içermediğini belirtiyor.', ['P1'], ['P1', 'P2']),
        edition(),
      ),
    ).toThrow(SCOPE);
  });

  it('a claim attributed to the wrong paper: the named paper decides, and must be cited', () => {
    // Names P1 (empirical) while also citing P2: P2's statement cannot license it.
    const wrong = 'P1 yazarları çalışmanın deneysel bulgu içermediğini belirtiyor.';
    expect(run(withEvidence(wrong, ['P1', 'P2'], ['P1', 'P2']), edition())).toThrow(SCOPE);
    // Names P2 but cites only P1: a written identifier never adds a citation.
    expect(run(withEvidence(P2_SENTENCE, ['P1'], ['P1', 'P2']), edition())).toThrow(
      /names P2 but cites P1/,
    );
    expect(
      run(withEvidence('P9 yazarları bir öneri sunuyor.', ['P1'], ['P1', 'P2']), edition()),
    ).toThrow(/names unknown papers P9/);
  });

  it('compound claims: a supported empirical status does not license an unsupported negative', () => {
    const compound =
      'P2 yazarları çalışmanın deneysel bulgu içermediğini ve yöntemin hastalarda sınanmadığını belirtiyor.';
    expect(run(withEvidence(compound, ['P2'], ['P1', 'P2']), edition())).toThrow(SCOPE);
  });

  it('ambiguous multi-paper and unattributed negatives are never attributed by guessing', () => {
    const both = 'Çalışmalar deneysel bulgu içermiyor.';
    expect(run(withEvidence(both, ['P1', 'P2'], ['P1', 'P2']), edition())).toThrow(SCOPE);
    const report = withEvidence(
      'Yazarlar daha düşük hesaplama maliyeti bildiriyor.',
      ['P1'],
      ['P1', 'P2'],
    ) as Record<string, unknown>;
    // A free field (no structured citation) is never attributed by guessing: unnamed negatives,
    // and named papers that do not state the negative themselves, stay rejected.
    for (const teaser of [
      'Çalışma deneysel bulgu içermiyor.',
      'P1 deneysel bulgu içermiyor.', // P1 is empirical
      'P1 ve P2 deneysel bulgu içermiyor.', // every named paper must state it
    ]) {
      expect(run({ ...report, teaser }, edition())).toThrow(SCOPE);
    }
  });

  it('validator r2: a free-field sentence that NAMES the paper is judged by that paper', () => {
    // Production 2026-11-29, third rejection: an explicit, reader-visible attribution (P-keys
    // are printed in every article kicker) to a paper whose own abstract states the negative.
    const report = withEvidence(
      'Yazarlar daha düşük hesaplama maliyeti bildiriyor.',
      ['P1'],
      ['P1', 'P2'],
    ) as Record<string, unknown>;
    expect(run({ ...report, teaser: 'P2 deneysel bulgu içermiyor.' }, edition())).not.toThrow();
  });

  it('legitimate multi-paper synthesis: per-paper attribution and scoped absence pass', () => {
    const report = withEvidence(P2_SENTENCE, ['P2'], ['P1', 'P2']) as Record<string, unknown>;
    report.contrasts = [
      {
        statement:
          'Ayrışma: P1 deneysel sonuç bildirirken P2 bir öneri çalışması; P2 deneysel bulgu içermiyor.',
        paperKeys: ['P1', 'P2'],
      },
      {
        statement: 'İlişki: İki çalışmada da gerçek hasta verisi özette ele alınmıyor.',
        paperKeys: ['P1', 'P2'],
      },
    ];
    expect(run(report, edition())).not.toThrow();
  });

  it('mixed coverage: a full-text paper is not held to the abstract-only scope rule', () => {
    const papers = citationPapers(
      { P1: EMPIRICAL_ABSTRACT, P2: P2_ABSTRACT },
      { P1: ContentCoverage.FULL_TEXT },
    );
    const claim = 'Yöntem gerçek hastalarda sınanmamış.';
    expect(run(withEvidence(claim, ['P1'], ['P1', 'P2']), papers)).not.toThrow();
    expect(run(withEvidence(claim, ['P2'], ['P1', 'P2']), papers)).toThrow(SCOPE);
    expect(run(withEvidence(claim, ['P1', 'P2'], ['P1', 'P2']), papers)).toThrow(SCOPE);
  });

  it('numbers: from the cited (or named) paper only; unattributed text may use any paper', () => {
    const ok = withEvidence(
      'Yazarlar hesaplamanın %35 azaldığını bildiriyor.',
      ['P1'],
      ['P1', 'P2'],
    );
    expect(run(ok, edition())).not.toThrow();
    const named = withEvidence(
      'P2 yazarları hesaplamanın %35 azaldığını bildiriyor.',
      ['P1', 'P2'],
      ['P1', 'P2'],
    );
    expect(run(named, edition())).toThrow(/numbers not present in the analyses: 35/);
    const teaser = cannedOutlook(['P1', 'P2']);
    teaser.teaser = 'Hesaplamada %35 tasarruf öne çıkıyor.';
    expect(run(teaser, edition())).not.toThrow();
  });

  it('unreported-case conclusions are checked against each cited paper', () => {
    const papers = citationPapers({
      P1: 'The method reduced localisation error by 15-60% in nine of ten combinations.',
      P2: P2_ABSTRACT,
    });
    const claim = withEvidence('Onuncu kombinasyonda iyileşme olmadı.', ['P1'], ['P1', 'P2']);
    expect(run(claim, papers)).toThrow(/9\/10 reported/);
  });

  it('a rejected report feeds bounded retry feedback, like article writing', () => {
    const papers = citationPapers({ P1: EMPIRICAL_ABSTRACT, P2: P2_ABSTRACT });
    let message = '';
    try {
      validateOutlook(
        withEvidence('Yöntem hastalarda sınanmamış.', ['P2'], ['P1', 'P2']),
        papers,
        meta,
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(issuesFromFailure('VALIDATION_FAILED', message)).toEqual([
      { rule: 'STUDY_SCOPE', quote: 'Yöntem hastalarda sınanmamış.' },
    ]);
  });
});
