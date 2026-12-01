import { ContentCoverage, PublicationStatus } from '../../../src/common/enum/research.enum';
import type { PaperVersionModel } from '../../../src/domain/research/model/paper-version.model';
import type { PaperDocumentModel } from '../../../src/domain/research/model/paper-evidence.model';
import { documentMatchesAbstract } from '../../../src/domain/research/service/evidence-selection';
import { PaperEvidenceService } from '../../../src/domain/research/service/paper-evidence.service';
import { buildSyntheticPdf } from '../../../src/service/document/synthetic-pdf';
import { evidenceView } from '../../fixtures/evidence.fixture';
import { FakeDocumentFetcher } from '../../support/fake-integrations';
import { testConfig } from '../../support/test-config';

const ABSTRACT =
  'We introduce a shared transformer policy for robotic manipulation that reduces training compute compared with per-task policies while matching task success on twelve simulated benchmarks.';
const OTHER_ABSTRACT =
  'We study ocean temperature anomalies using satellite altimetry and buoy measurements collected across three decades in the North Atlantic basin.';

/** A small paper whose first page carries `abstract` under an "Abstract" heading. */
function paperPdf(abstract: string): Buffer {
  const words = abstract.split(' ');
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 10) lines.push(words.slice(i, i + 10).join(' '));
  const h = (text: string) => ({ text, size: 12, bold: true, gap: 8 });
  const body = (topic: string) =>
    Array.from({ length: 5 }, (_, i) => ({
      text: `${topic} detail ${i} is described in prose here.`,
    }));
  return buildSyntheticPdf([
    [h('Abstract'), ...lines.map((text) => ({ text })), h('1 Introduction'), ...body('Context')],
    [h('2 Methods'), ...body('Method'), h('3 Results'), ...body('Result')],
  ]);
}

function version(overrides: Partial<PaperVersionModel>): PaperVersionModel {
  return {
    id: 'version-1',
    paperId: 'paper-1',
    source: 'ARXIV',
    sourceRecordId: '2611.00001v2',
    versionLabel: 'v2',
    publicationStatus: PublicationStatus.PREPRINT,
    publishedAt: '2026-11-20',
    sourceUpdatedAt: null,
    title: 'Shared policies',
    abstract: ABSTRACT,
    contentCoverage: ContentCoverage.ABSTRACT_ONLY,
    venue: null,
    landingUrl: 'https://arxiv.org/abs/2611.00001v2',
    pdfUrl: null,
    categories: [],
    contentFingerprint: 'f',
    createdAt: new Date(),
    ...overrides,
  };
}

/** In-memory stand-ins for the three caches (same contract as the repository). */
function memoryRepo() {
  const docs = new Map<string, PaperDocumentModel>();
  const extractions = new Map<string, unknown>();
  const selections = new Map<string, unknown>();
  return {
    docs,
    findDocument: (id: string) => Promise.resolve(docs.get(id) ?? null),
    recordDocument: (
      id: string,
      outcome: Omit<PaperDocumentModel, 'id' | 'paperVersionId' | 'attemptCount'>,
    ) => {
      const doc = { id: `doc-${id}`, paperVersionId: id, attemptCount: 1, ...outcome };
      docs.set(id, doc);
      return Promise.resolve(doc);
    },
    findExtraction: (sha: string, v: string) =>
      Promise.resolve(extractions.get(`${sha}/${v}`) ?? null),
    saveExtraction: (e: { sha256: string; extractionVersion: string }) => {
      extractions.set(`${e.sha256}/${e.extractionVersion}`, e);
      return Promise.resolve();
    },
    pruneExtractions: () => Promise.resolve(0),
    findSelection: (fp: string) => Promise.resolve(selections.get(fp) ?? null),
    saveSelection: (row: { fingerprint: string }) => {
      selections.set(row.fingerprint, row);
      return Promise.resolve();
    },
  };
}

function setup(v: PaperVersionModel, location: unknown, bytes: Buffer = paperPdf(ABSTRACT)) {
  const repo = memoryRepo();
  const fetcher = new FakeDocumentFetcher(() => ({ bytes }));
  const sources = { openAccessLocation: jest.fn().mockResolvedValue(location) };
  const service = new PaperEvidenceService(
    testConfig({ EVIDENCE_RETRIEVAL_ENABLED: 'true' }),
    repo as never,
    { findById: () => Promise.resolve(v) } as never,
    sources as never,
    fetcher,
  );
  const view = evidenceView({ paperVersionId: v.id, abstract: v.abstract });
  const request = { focus: ['RESULTS' as const], terms: ['result'], maxTokens: 1000 };
  return { service, fetcher, sources, repo, run: () => service.getEvidence(view, request) };
}

describe('evidence comes only from the analysed version', () => {
  it('an arXiv record: exactly its own revision', async () => {
    const { run, fetcher, sources } = setup(version({}), null);
    await expect(run()).resolves.toMatchObject({ status: 'ATTACHED' });
    expect(fetcher.calls).toEqual(['https://export.arxiv.org/pdf/2611.00001v2']);
    expect(sources.openAccessLocation).not.toHaveBeenCalled();
  });

  it('an arXiv record without a revision is not fetched (latest may differ)', async () => {
    const { run, fetcher, repo } = setup(
      version({ sourceRecordId: '2611.00001', versionLabel: null }),
      null,
    );
    await expect(run()).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      reason: expect.stringMatching(/^VERSION_UNVERIFIED/),
    });
    expect(fetcher.calls).toEqual([]);
    expect(repo.docs.get('version-1')).toMatchObject({
      status: 'UNAVAILABLE',
      errorKind: 'VERSION_UNVERIFIED',
    });
  });

  it('a peer-reviewed version never uses a preprint copy, even with an arXiv id on the paper', async () => {
    const peerReviewed = version({
      source: 'OPENALEX',
      sourceRecordId: 'W4391',
      versionLabel: 'publishedVersion',
      publicationStatus: PublicationStatus.PEER_REVIEWED,
    });
    const preprint = {
      pdfUrl: 'https://arxiv.org/pdf/2611.00001',
      license: 'cc-by',
      version: 'submittedVersion',
    };
    const { run, fetcher, sources } = setup(peerReviewed, preprint);
    await expect(run()).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      reason: expect.stringMatching(/^VERSION_MISMATCH/),
    });
    expect(sources.openAccessLocation).toHaveBeenCalledWith('W4391'); // this record, not the paper
    expect(fetcher.calls).toEqual([]);
  });

  it('a peer-reviewed version uses its published/accepted copy when it carries the analysed abstract', async () => {
    const peerReviewed = version({
      source: 'OPENALEX',
      sourceRecordId: 'W4391',
      publicationStatus: PublicationStatus.PEER_REVIEWED,
    });
    const published = {
      pdfUrl: 'https://repository.example/paper.pdf',
      license: 'cc-by',
      version: 'acceptedVersion',
    };
    const { run, fetcher } = setup(peerReviewed, published);
    await expect(run()).resolves.toMatchObject({ status: 'ATTACHED' });
    expect(fetcher.calls).toEqual(['https://repository.example/paper.pdf']);
  });

  it('a copy that does not carry the analysed abstract is a different text: not used', async () => {
    const peerReviewed = version({
      source: 'OPENALEX',
      sourceRecordId: 'W4391',
      publicationStatus: PublicationStatus.PEER_REVIEWED,
    });
    const published = {
      pdfUrl: 'https://repository.example/paper.pdf',
      license: null,
      version: 'publishedVersion',
    };
    const { run, repo } = setup(peerReviewed, published, paperPdf(OTHER_ABSTRACT));
    await expect(run()).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      reason: expect.stringMatching(/^IDENTITY_MISMATCH/),
    });
    expect(repo.docs.get('version-1')).toMatchObject({
      status: 'UNAVAILABLE',
      errorKind: 'IDENTITY_MISMATCH',
    });
  });

  it('a version of unknown status cannot be matched to any copy', async () => {
    const unknown = version({
      source: 'OPENALEX',
      sourceRecordId: 'W1',
      publicationStatus: PublicationStatus.UNKNOWN,
    });
    const location = {
      pdfUrl: 'https://repository.example/x.pdf',
      license: null,
      version: 'publishedVersion',
    };
    const { run, fetcher } = setup(unknown, location);
    await expect(run()).resolves.toMatchObject({ status: 'UNAVAILABLE' });
    expect(fetcher.calls).toEqual([]);
  });

  it('identity check: most abstract terms must appear in the document opening', () => {
    const block = (kind: 'ABSTRACT' | 'FRONT', text: string) => ({
      page: 1,
      heading: null,
      kind,
      text,
    });
    expect(documentMatchesAbstract([block('ABSTRACT', ABSTRACT)], ABSTRACT)).toBe(true);
    expect(documentMatchesAbstract([block('ABSTRACT', OTHER_ABSTRACT)], ABSTRACT)).toBe(false);
    expect(documentMatchesAbstract([block('FRONT', ABSTRACT)], ABSTRACT)).toBe(true);
    expect(documentMatchesAbstract([block('ABSTRACT', ABSTRACT)], 'Too short.')).toBe(false);
  });
});
