import {
  cognateKey,
  findStudyScopeAbsenceClaims,
  splitClauses,
} from '../../../src/common/text/evidence-grounding';
import { checkArticleText } from '../../../src/domain/publication/service/article-writing.service';
import {
  EMPIRICAL_ABSTRACT,
  evidencePack,
  evidenceView,
  excerpt,
  PERSPECTIVE_ABSTRACT,
  REJECTED_EMPIRICAL,
  REJECTED_UNTESTED,
  SILENT_ABSTRACT,
  UNTESTED_ABSTRACT,
} from '../../fixtures/evidence.fixture';

const scope = (sentences: string[], evidence?: string, excerpts = false) =>
  findStudyScopeAbsenceClaims(sentences, { evidence, excerpts });

describe('2026-11-29 failures: explicitly reported negatives vs missing evidence', () => {
  it('both production sentences stay rejected when the source is silent', () => {
    expect(scope([REJECTED_EMPIRICAL, REJECTED_UNTESTED], SILENT_ABSTRACT)).toEqual([
      REJECTED_EMPIRICAL,
      REJECTED_UNTESTED,
    ]);
    expect(scope([REJECTED_EMPIRICAL, REJECTED_UNTESTED])).toHaveLength(2); // no evidence given
  });

  it('a work that explicitly presents itself as non-empirical licenses both', () => {
    expect(scope([REJECTED_EMPIRICAL, REJECTED_UNTESTED], PERSPECTIVE_ABSTRACT)).toEqual([]);
  });

  it('"remains to be tested" licenses only the claim about the same subject', () => {
    // Anchor: nörorejenerasyon ~ neuroregeneration (cognate), same kind of negative (testing).
    expect(scope([REJECTED_UNTESTED], UNTESTED_ABSTRACT)).toEqual([]);
    // Not a licence for a different claim, nor for calling the whole work non-empirical.
    const other = 'Yöntem gerçek hastalarda sınanmamış.';
    expect(scope([other, REJECTED_EMPIRICAL], UNTESTED_ABSTRACT)).toEqual([
      other,
      REJECTED_EMPIRICAL,
    ]);
  });

  it('a non-empirical marker contradicted by empirical claims licenses nothing', () => {
    expect(scope([REJECTED_EMPIRICAL, REJECTED_UNTESTED], EMPIRICAL_ABSTRACT)).toHaveLength(2);
  });

  it('runs on the real article checks (article:check), with the same verdicts', () => {
    const silent = evidenceView({ abstract: SILENT_ABSTRACT });
    const perspective = evidenceView({ abstract: PERSPECTIVE_ABSTRACT });
    expect(checkArticleText(silent, [REJECTED_UNTESTED]).map((p) => p.rule)).toEqual([
      'STUDY_SCOPE',
    ]);
    expect(checkArticleText(perspective, [REJECTED_EMPIRICAL, REJECTED_UNTESTED])).toEqual([]);
  });

  it('the corrected forms pass whatever the source says', () => {
    for (const evidence of [SILENT_ABSTRACT, PERSPECTIVE_ABSTRACT, undefined]) {
      expect(
        scope(
          [
            'Özette ampirik bulgu belirtilmiyor.',
            'Aday denklemlerin nörorejenerasyona uygulanabilirliğinin sınanıp sınanmadığı özette belirtilmiyor.',
            'Yazarlar, denklemlerin nörorejenerasyona uygulanabilirliğinin henüz sınanmadığını belirtiyor.',
          ],
          evidence,
        ),
      ).toEqual([]);
    }
  });
});

describe('study-scope check: stricter per clause, never weakened', () => {
  it('a scope word in one clause does not cover a claim in another', () => {
    const s = 'Özette ampirik bulgu bildirilmiyor; çalışma deneysel olarak sınanmamış.';
    expect(scope([s])).toEqual([s]);
  });

  it('"Özetle," (in short) is not the abstract', () => {
    const s = 'Özetle, yöntem gerçek robotlarda test edilmemiş.';
    expect(scope([s])).toEqual([s]);
  });

  it('calling the study non-empirical is a study-scope claim', () => {
    const s = 'Çalışma deneysel değil.';
    expect(scope([s])).toEqual([s]);
    expect(scope([s], PERSPECTIVE_ABSTRACT)).toEqual([]);
  });

  it('with excerpts, "incelenen bölümlerde" is a valid scope; "makalede" is not', () => {
    const scoped = 'Gerçek robot denemeleri incelenen bölümlerde yer almıyor.';
    const overreach = 'Gerçek robot denemeleri makalede yer almıyor.';
    expect(scope([scoped, overreach], 'excerpt text', true)).toEqual([overreach]);
    // Without excerpts the passage scope means nothing: still flagged.
    expect(scope([scoped])).toEqual([scoped]);
  });

  it('absence from the selected passages is not absence from the paper', () => {
    const view = evidenceView();
    const pack = evidencePack([excerpt('E1', 'The policy is trained in simulation only.')]);
    const problems = checkArticleText(
      view,
      ['Yöntem gerçek robotlarda test edilmemiş.'],
      'tr',
      pack,
    );
    expect(problems.map((p) => p.rule)).toEqual(['STUDY_SCOPE']);
    // An explicit negative IN the given passage licenses the attributed fact.
    const explicit = evidencePack([
      excerpt('E1', 'Transfer to physical robots was not tested and remains future work.'),
    ]);
    expect(
      checkArticleText(view, ['Fiziksel robotlara transfer sınanmamış.'], 'tr', explicit),
    ).toEqual([]);
  });

  it('splits clauses on semicolons, dashes and contrastive conjunctions only', () => {
    expect(splitClauses('A; B — C, ancak D, E')).toEqual(['A', 'B', 'C', 'ancak D, E']);
  });

  it('cognate keys match Turkish and English loanwords, not unrelated words', () => {
    expect(cognateKey('nörorejenerasyona').startsWith(cognateKey('neuroregeneration'))).toBe(true);
    expect(cognateKey('denklemlerin').slice(0, 7)).not.toBe(cognateKey('equations').slice(0, 7));
  });
});
