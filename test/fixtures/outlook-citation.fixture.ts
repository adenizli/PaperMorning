import { ContentCoverage } from '../../src/common/enum/research.enum';
import type { OutlookPaper } from '../../src/domain/publication/service/outlook.service';
import { evidenceView } from './evidence.fixture';

/**
 * The 2026-11-29 outlook-v5 trial (production, real provider: 15,678 input / 6,195 output tokens,
 * end_turn) was rejected locally for this sentence about P2, whose abstract states exactly that.
 */
export const P2_SENTENCE =
  'P2 yazarları çalışmanın öneri niteliğinde olduğunu, deneysel bulgu içermediğini ve terapötik etkinlik, işlevsel iyileşme veya kuantum avantajı kanıtlamadığını belirtiyor.';

/** Verbatim sentences of the P2 abstract (analysis 642b9a6c-4634-42a8-832e-278c740d9042). */
export const P2_ABSTRACT =
  'Neural regenerative microenvironments and autonomous regeneration: a research working edition. Prospective, nonclinical research proposals. No therapeutic efficacy, functional recovery or quantum advantage is established. These are prospective extensions of the master blueprint, not experimental findings.';

/** An unrelated empirical paper in the same edition (its abstract makes empirical claims). */
export const EMPIRICAL_ABSTRACT =
  'We evaluate a shared transformer policy on 12 manipulation tasks; results show that training compute drops by 35% compared with per-task baselines.';

/** An unrelated paper that explicitly says something remains untested. */
export const UNTESTED_ELSEWHERE =
  'We describe candidate neuroregeneration scaffolds. Their applicability to neuroregeneration remains to be tested in vivo.';

export function citationPapers(
  abstracts: Record<string, string>,
  coverage: Partial<Record<string, ContentCoverage>> = {},
): OutlookPaper[] {
  return Object.entries(abstracts).map(([paperKey, abstract], i) => ({
    paperKey,
    view: evidenceView({
      analysisId: `cite-${paperKey}`,
      analysisFingerprint: `cite-fp-${i}`,
      title: `Study ${paperKey}`,
      abstract,
      coverage: coverage[paperKey] ?? ContentCoverage.ABSTRACT_ONLY,
    }),
  }));
}
