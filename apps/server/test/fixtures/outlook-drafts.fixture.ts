import { ContentCoverage } from '../../src/common/enum/research.enum';
import type { OutlookPaper } from '../../src/domain/publication/service/outlook.service';
import { cannedOutlook, outlookResponse } from '../support/publication-fixtures';
import { citationPapers, EMPIRICAL_ABSTRACT, P2_ABSTRACT } from './outlook-citation.fixture';
import { productionView } from './production-2026-11-29.fixture';

/**
 * The 2026-11-29 production Outlook (citation-1) rejections, as reported: the second real
 * generation failed on the conditional sentence, the third on the P2 sentence. The provider
 * outputs were not stored, so the field of the P2 sentence is not recorded; the fixtures place
 * both sentences in every field kind to show where each is rejected and why.
 */
export const CONDITIONAL_SENTENCE =
  'Okyanus koşullarının gerçekçiliği doğrulanmadıkça saha güveni sınırlı.';
export const P2_FREE_SENTENCE = 'P2 ise deneysel bulgu içermiyor.';
/** The same negative without any attribution: must stay rejected in a free field. */
export const UNNAMED_NEGATIVE = 'Çalışma deneysel bulgu içermiyor.';

export const GRASP_ABSTRACT =
  'We measure grasp success on 40 objects and results show a 9% gain over the baseline.';
export const OCEAN_ABSTRACT =
  'We evaluate an autonomous underwater glider in a wave tank and report that results show stable depth control under simulated ocean conditions.';

/** Production shape: four written articles (P1..P4), P2 the non-empirical proposal. */
export function productionEdition(): OutlookPaper[] {
  return citationPapers({
    P1: EMPIRICAL_ABSTRACT,
    P2: P2_ABSTRACT,
    P3: GRASP_ABSTRACT,
    P4: OCEAN_ABSTRACT,
  });
}

/** The same edition with production-length source text for P2 (size measurements). */
export function productionLengthEdition(): OutlookPaper[] {
  const papers = productionEdition();
  papers[1] = {
    paperKey: 'P2',
    view: productionView({ coverage: ContentCoverage.ABSTRACT_ONLY }),
  };
  return papers;
}

export type FlatResponse = Record<string, unknown> & {
  claims: { section: string; statement: string; paperKeys: string[] }[];
  opportunities: { track: string; title: string; risks: string[]; paperKeys: string[] }[];
  uncertainties: string[];
  falsifiers: string[];
  teaser: string;
  direction: string;
  gapSynthesis: string;
};

/** A valid provider response (schema 4) for the production edition, optionally changed. */
export function draftResponse(mutate: (r: FlatResponse) => void = () => undefined): FlatResponse {
  const response = structuredClone(
    outlookResponse(cannedOutlook(['P1', 'P2', 'P3', 'P4'])),
  ) as FlatResponse;
  mutate(response);
  return response;
}

/** Index of the first claim of a section in a response. */
export function claimIndex(response: FlatResponse, section: string): number {
  const i = response.claims.findIndex((c) => c.section === section);
  if (i < 0) throw new Error(`no ${section} claim`);
  return i;
}
