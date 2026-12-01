import { KnowledgeLevel, ReaderProfileModel, TopicPriority } from '../../../src/domain/account';
import type { EvidenceDecision } from '../../../src/domain/publication/model/publication-run.model';
import {
  EditorialService,
  metadataFlags,
  significanceOf,
} from '../../../src/domain/publication/service/editorial.service';
import { describeEvidence } from '../../../src/domain/publication/service/publication.service';
import { evidencePack, evidenceView, SYNTHETIC_EXCERPTS } from '../../fixtures/evidence.fixture';
import { productionView } from '../../fixtures/production-2026-11-29.fixture';

const reader: ReaderProfileModel = {
  reader: { userId: 'u', language: 'tr', timezone: 'Europe/Istanbul', dailyEmailEnabled: false },
  topics: [
    {
      userId: 'u',
      topicKey: 'medicine',
      priority: TopicPriority.HIGH,
      knowledgeLevel: KnowledgeLevel.BEGINNER,
    },
  ],
};
const options = {
  maxArticles: 8,
  minRelevance: 0.3,
  minScore: 0.35,
  issueDate: '2026-11-29',
  coverageDays: 7,
};
const finding = (statement: string, evidence = 'Reported in the abstract.') => ({
  statement,
  evidence,
});

/** A substantive empirical paper (quantified, compared). */
const substantive = productionView({
  analysisId: 'substantive',
  paperId: 'p-substantive',
  title: 'Hydrogel scaffolds accelerate axon regrowth in organotypic slices',
  abstract:
    'We report that a conductive hydrogel scaffold increases axon regrowth by 38% compared with an uncoated control across 24 organotypic slices.',
  analysis: {
    ...productionView().analysis,
    findings: [finding('Axon regrowth increases by 38% compared with an uncoated control.')],
  },
});
/** Theoretical work with derived results: not a proposal, not penalised for having no data. */
const theoretical = evidenceView({
  analysisId: 'theory',
  topicKey: 'medicine',
  topicKeys: ['medicine'],
  title: 'A tight lower bound for regenerative diffusion models',
  findings: ['The authors prove a lower bound on recovery time that is tight up to a constant.'],
});

describe('editorial selection prefers substantive contributions (2026-11-29 review)', () => {
  it('the production record: malformed metadata, no demonstrated findings, significance 0', () => {
    const view = productionView();
    expect(metadataFlags(view)).toEqual(['OVERLONG_TITLE', 'TITLE_DUPLICATES_ABSTRACT']);
    expect(significanceOf(view)).toBe(0); // was 0.9: "F191" digits, "rather than", "prototype"
  });

  it('ranks a substantive paper above the proposal; the proposal is lowered, not banned', () => {
    const plan = new EditorialService().plan(reader, [productionView(), substantive], options);
    expect(plan.selection[0].analysisId).toBe('substantive');
    const proposal = new EditorialService().plan(reader, [productionView()], {
      ...options,
      minScore: 0,
    });
    expect(proposal.selection[0].scores).toMatchObject({
      significance: 0,
      flags: ['OVERLONG_TITLE', 'TITLE_DUPLICATES_ABSTRACT', 'NO_DEMONSTRATED_FINDINGS'],
    });
    const substantiveScore = plan.selection[0].scores!.total;
    expect(proposal.selection[0].scores!.total).toBeLessThan(substantiveScore);
  });

  it('theoretical results and ordinary preprints are not flagged', () => {
    expect(metadataFlags(theoretical)).toEqual([]);
    expect(significanceOf(theoretical)).toBeGreaterThan(0);
    const plan = new EditorialService().plan(reader, [theoretical], { ...options, minScore: 0 });
    expect(plan.selection[0].scores!.flags).toBeUndefined();
  });

  it('identifiers are not quantities: "F191" is not a measured result, "38%" is', () => {
    const ids = evidenceView({ findings: ['Study F191 specifies an endpoint for v1.0.'] });
    const measured = evidenceView({ findings: ['Regrowth increases by 38% over control.'] });
    expect(significanceOf(ids)).toBeLessThan(significanceOf(measured));
  });
});

describe('evidence log: attempts, attachments and failures apart', () => {
  it('counts each outcome separately', () => {
    const pack = evidencePack(SYNTHETIC_EXCERPTS);
    const decisions: Record<string, EvidenceDecision> = {
      a: { status: 'ATTACHED', gaps: ['THIN_METHODS'], attempted: true, pack },
      b: { status: 'NONE', gaps: ['FEW_FINDINGS'], attempted: true, reason: 'FAILED: HTTP 404' },
      c: {
        status: 'NONE',
        gaps: ['FEW_FINDINGS'],
        attempted: true,
        reason: 'Daily budget leaves 0.0010 USD; the excerpts need up to 0.0100 USD more',
      },
      d: { status: 'NONE', gaps: [], reason: 'Abstract evidence sufficient' },
      e: {
        status: 'NONE',
        gaps: ['THIN_METHODS'],
        reason: 'Edition limit of 2 retrieved paper(s) reached',
      },
    };
    expect(describeEvidence(decisions)).toBe(
      `3 retrieval attempt(s): 1 attached (~${pack.tokens} tokens), 1 failed or unavailable, 1 not attached for budget; 1 without a gap, 1 with a gap not tried (priority or limits)`,
    );
  });
});
