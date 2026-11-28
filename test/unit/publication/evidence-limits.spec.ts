import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import type {
  EvidenceDecision,
  PublicationCheckpoint,
  SelectedArticle,
} from '../../../src/domain/publication/model/publication-run.model';
import { PublicationService } from '../../../src/domain/publication/service/publication.service';
import type { EvidencePack, EvidenceResult, ResearchPaperView } from '../../../src/domain/research';
import { evidencePack, evidenceView, SYNTHETIC_EXCERPTS } from '../../fixtures/evidence.fixture';
import { testConfig } from '../../support/test-config';

/**
 * PublicationService's evidence planning with fakes for everything around it (no database, no
 * network, no Claude): the retrieval-paper limit and the budget slack.
 */
const item = (analysisId: string, role: SelectedArticle['role'] = 'FEATURE'): SelectedArticle => ({
  analysisId,
  paperId: `p-${analysisId}`,
  topicKey: 'robotics',
  role,
  priority: TopicPriority.HIGH,
  knowledgeLevel: KnowledgeLevel.BEGINNER,
  format: 'FULL_PAGE',
});

interface Internals {
  attachEvidence(
    edition: SelectedArticle[],
    pending: SelectedArticle[],
    views: Map<string, ResearchPaperView>,
    language: string,
    profile: unknown,
    lease: unknown,
    checkpoint: PublicationCheckpoint,
  ): Promise<Record<string, EvidenceDecision>>;
  neededUsd(
    edition: SelectedArticle[],
    toWrite: SelectedArticle[],
    views: Map<string, ResearchPaperView>,
    language: string,
    level: KnowledgeLevel,
    evidence?: Record<string, EvidenceDecision>,
  ): Promise<number>;
}

function setup(options: {
  env?: Record<string, string>;
  remainingUsd?: number;
  result?: (analysisId: string) => EvidenceResult;
}) {
  const fallback = (): EvidenceResult => ({ status: 'FAILED', reason: 'HTTP 404' });
  const getEvidence = jest.fn((view: ResearchPaperView) =>
    Promise.resolve((options.result ?? fallback)(view.analysisId)),
  );
  // Article: 1 USD, 2 USD with passages; Ufuk Raporu: 10 USD per paper of the edition.
  const writer = {
    isCached: jest.fn().mockResolvedValue(false),
    worstCaseCostUsd: jest.fn(
      (_v: unknown, _l: unknown, _f: unknown, pack?: EvidencePack | null) => (pack ? 2 : 1),
    ),
    priorIssues: jest.fn().mockResolvedValue([]),
  };
  const outlook = {
    plannedCostUsd: jest.fn((papers: unknown[]) => Promise.resolve(papers.length * 10)),
  };
  const llm = {
    budgetStatus: () => Promise.resolve({ remainingUsd: options.remainingUsd ?? 1_000 }),
  };
  const service = new PublicationService(
    testConfig({ EVIDENCE_RETRIEVAL_ENABLED: 'true', ...options.env }),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    writer as never,
    outlook as never,
    {} as never,
    {} as never,
    llm as never,
    { getEvidence, isEnabled: () => true } as never,
  ) as unknown as Internals;
  const checkpoints: PublicationCheckpoint[] = [];
  const lease = {
    assertHeld: () => Promise.resolve(),
    checkpoint: jest.fn((_stage: unknown, c: PublicationCheckpoint) => {
      checkpoints.push(structuredClone(c));
      return Promise.resolve({});
    }),
  };
  const profile = {
    reader: { userId: 'u', language: 'tr' },
    topics: [
      {
        topicKey: 'robotics',
        priority: TopicPriority.HIGH,
        knowledgeLevel: KnowledgeLevel.BEGINNER,
      },
    ],
  };
  return { service, getEvidence, writer, outlook, lease, profile, checkpoints };
}

// Thin abstract-level analyses: every paper has an evidence gap.
const ids = ['a', 'b', 'c'];
const views = new Map(ids.map((id) => [id, evidenceView({ analysisId: id })]));
const edition = [item('a', 'COVER'), item('b'), item('c')];

describe('retrieval-paper limit counts attempts, not successes', () => {
  it('failed retrievals use up the limit; the third paper is never tried', async () => {
    const { service, getEvidence, lease, profile, checkpoints } = setup({});
    const checkpoint: PublicationCheckpoint = {};
    const decisions = await service.attachEvidence(
      edition,
      edition,
      views,
      'tr',
      profile,
      lease,
      checkpoint,
    );
    expect(getEvidence).toHaveBeenCalledTimes(2); // EVIDENCE_MAX_PAPERS default 2
    expect(Object.values(decisions).filter((d) => d.attempted)).toHaveLength(2);
    expect(decisions.c).toMatchObject({
      status: 'NONE',
      reason: expect.stringMatching(/limit of 2/),
    });
    // Each attempt is checkpointed as it happens (a crash cannot hide an attempt).
    expect(
      checkpoints.map((c) => Object.values(c.evidence!).filter((d) => d.attempted).length),
    ).toEqual([1, 2]);
  });

  it('a retry of the run never repeats or exceeds earlier attempts', async () => {
    const { service, getEvidence, writer, lease, profile } = setup({
      env: { EVIDENCE_MAX_PAPERS: '1' },
    });
    // Attempt 1 tried the lead (failed). Then paper b failed a grounding check.
    const checkpoint: PublicationCheckpoint = {
      evidence: {
        a: { status: 'NONE', gaps: ['THIN_METHODS'], attempted: true, reason: 'FAILED: HTTP 404' },
        b: { status: 'NONE', gaps: [], reason: 'Not prioritised for full text' },
      },
    };
    writer.priorIssues.mockImplementation((view: ResearchPaperView) =>
      Promise.resolve(view.analysisId === 'b' ? [{ rule: 'STUDY_SCOPE', quote: 'x' }] : []),
    );
    const pending = [item('b'), item('c')];
    const decisions = await service.attachEvidence(
      edition,
      pending,
      views,
      'tr',
      profile,
      lease,
      checkpoint,
    );
    expect(getEvidence).not.toHaveBeenCalled();
    expect(decisions.a).toEqual(checkpoint.evidence!.a); // kept exactly
    expect(decisions.b).toMatchObject({
      status: 'NONE',
      gaps: expect.arrayContaining(['GROUNDING_FAILURE']),
      reason: expect.stringMatching(/limit of 1/),
    });
  });
});

describe('budget slack covers the whole edition', () => {
  const pack = evidencePack(SYNTHETIC_EXCERPTS);

  it('counts passages already attached and the Ufuk Raporu over every paper', async () => {
    const { service, outlook } = setup({});
    const attached = {
      b: { status: 'ATTACHED', gaps: [], attempted: true, pack } as EvidenceDecision,
    };
    // b with passages (2) + c (1) + Ufuk Raporu over a, b, c (30); a is already written.
    await expect(
      service.neededUsd(
        edition,
        [item('b'), item('c')],
        views,
        'tr',
        KnowledgeLevel.BEGINNER,
        attached,
      ),
    ).resolves.toBe(33);
    expect(outlook.plannedCostUsd.mock.calls[0][0]).toHaveLength(3);
  });

  it('does not attach passages the remaining budget cannot reserve', async () => {
    // Remaining 33.5: b (2, attached) + c (1) + outlook (30) leaves 0.5 < the 1 USD c's passages add.
    // Counting only the pending papers' outlook (20) and b without passages would have allowed it.
    const { service, getEvidence, lease, profile } = setup({
      remainingUsd: 33.5,
      result: () => ({ status: 'ATTACHED', pack }),
    });
    const checkpoint: PublicationCheckpoint = {
      evidence: { b: { status: 'ATTACHED', gaps: ['THIN_METHODS'], attempted: true, pack } },
    };
    const decisions = await service.attachEvidence(
      edition,
      [item('b'), item('c')],
      views,
      'tr',
      profile,
      lease,
      checkpoint,
    );
    expect(getEvidence).toHaveBeenCalledTimes(1);
    expect(decisions.b.status).toBe('ATTACHED');
    expect(decisions.c).toMatchObject({
      status: 'NONE',
      attempted: true,
      reason: expect.stringMatching(/^Daily budget leaves 0\.5000 USD/),
    });
  });
});
