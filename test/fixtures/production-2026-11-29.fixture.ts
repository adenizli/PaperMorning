import { ContentCoverage, PublicationStatus } from '../../src/common/enum/research.enum';
import type { PaperAnalysisContent, ResearchPaperView } from '../../src/domain/research';

/**
 * Production regression, 2026-11-29 edition (analysis 0c2379ad-ec32-4337-a812-246b9ab9d31e, OpenAlex preprint,
 * Zenodo DOI 10.5281/zenodo.24614547). A minimal, verbatim excerpt of the stored record: the
 * full export (title 4,956 characters = the first 4,956 characters of a 9,949-character
 * abstract) is not committed. Kept: the opening of the abstract through its first study block,
 * the "Zenodo research description" paragraph that contains the self-description, the complete
 * stored analysis, and the article sentence the validator rejected.
 */

/** Verbatim: start of the stored abstract (through the F191 block). */
export const PRODUCTION_ABSTRACT_OPENING =
  'OPEN REGENERATIVE SCIENCE AND 4D AUTONOMOUS REGENERATIVE CIVILIZATION FAMILY 20 · F191–F200 · STARLI · WHITE RAINBOW ERA Neural Regenerative Microenvironments × Nano–Quantum Biosensing × 4D Intelligent Autonomous Regeneration 33 × STARLI | Research Working Edition v1.0 We leave not a future that must be obeyed, but a spirit capable of continuing to create the future. Let each hypothesis remain revisable. Prospective, nonclinical research proposals. Only offline simulations, synthetic records, inert phantoms and legally authorized existing nonclinical archives are considered. No new live-cell procedures, human or animal interventions, stimulation, implants or autonomous deployment are prescribed. No therapeutic efficacy, functional recovery or quantum advantage is established. Ten flagship studies F191 | Open Neural Regeneration Data and Standardized Measurement Primary endpoint: metadata completeness [1]. Minimum prototype: synthetic data manifest. Strong comparator: locked schema. Rival: duplicate records. Independent stop: stop if identity, denominator, calibration, comparator parity, mandatory evidence fails, or if there is missing consent, provenance or accountability..';

/** Verbatim: the paragraph with "The working edition is prospective rather than experimental." */
export const PRODUCTION_ABSTRACT_DESCRIPTION =
  'Zenodo research description This twentieth and final Classic 777 family investigates open data, accessible inert microfluidic research, cross-laboratory provenance, human-AI review, independent reconstruction, fourfold regenerative coupling, inert microrobotics and sensor integration, cross-organ digital twins, human final authority and century-scale scenario regret. Ten volumes develop 100 analytical subtopics across 300 candidate equation entries, with 82 chapters and 200 Research Gates per book. The working edition is prospective rather than experimental. Duplicate records, omitted labor, rubber-stamp reviews, shared artifacts, domain shift and unjustified future probabilities can all produce deceptive evidence. The aim is to transmit a revisable research spirit, not prescribe an inevitable future. The five-stage inquiry proceeds from physical origin to mathematical evolution, rival counterfactuals, extreme offline extrapolation, and evidence convergence; a sixth page in each chapter preserves independent research inheritance. Data stewardship, provenance, inert engineering descriptors, model predictions and authority records are kept separate from biological function and clinical safety. The candidate relations are standard or conditional analytical tools, not new validated laws. Historical attribution requires baseline identity; interface comparisons require independent geometry, route accounting and artifact adjudication. No human intervention, animal intervention, or live biological manipulation is proposed in this working edition.';

export const PRODUCTION_ABSTRACT = `${PRODUCTION_ABSTRACT_OPENING} ${PRODUCTION_ABSTRACT_DESCRIPTION}`;

/** The stored title duplicates the start of the abstract (malformed metadata). */
export const PRODUCTION_TITLE = PRODUCTION_ABSTRACT_OPENING;

/** Verbatim: the stored analysis content (analysis-v1). */
export const PRODUCTION_ANALYSIS: PaperAnalysisContent = {
  methods:
    'No experiments are performed. The proposals restrict work to offline simulations, synthetic records, inert phantoms and legally authorized existing nonclinical archives. The described design uses a five-stage inquiry (physical origin, mathematical evolution, rival counterfactuals, extreme offline extrapolation, evidence convergence) plus a sixth page preserving research inheritance, blinded synthetic replays, held-out complete source groups, and preservation of failures and adverse endpoints. Example metrics given for F191 include metadata completeness f = N_valid_fields/N_required, unique record fraction, unit conversion residual, groupwise missingness, schema version coverage and a kappa-type interobserver agreement. The abstract is truncated, so remaining details are not available.',
  problem:
    'The abstract frames the problem as how to structure revisable, auditable, nonclinical research on neural regeneration and autonomous regenerative systems so that deceptive evidence (duplicate records, omitted labor, rubber-stamp reviews, shared sensor artifacts, domain shift, unjustified future probabilities) is detected, and so that data stewardship, provenance and authority records stay separate from biological function and clinical safety.',
  summary:
    'This preprint is a prospective, nonclinical research-proposal framework (Family 20, F191–F200) that lays out ten flagship studies on open neural regeneration data, microfluidics, provenance, human–AI accountability, replication, multiscale coupling, microrobotics/quantum sensing integration, digital twins, autonomous-action authorization and century-scale scenarios. Each study specifies an endpoint, minimum prototype, strong comparator, rival explanation and stop rule. The abstract reports no experiments or results and states that no therapeutic efficacy, functional recovery or quantum advantage is established.',
  findings: [
    {
      evidence:
        'The abstract states the working edition is prospective, and that no therapeutic efficacy, functional recovery or quantum advantage is established.',
      statement:
        'No empirical findings are reported; the work is explicitly prospective rather than experimental.',
    },
    {
      evidence:
        'This is a description of the proposal design listed in the abstract, not a tested result.',
      statement:
        'Each of the ten studies (F191–F200) is specified with a named primary endpoint, prototype, comparator, rival and stop rule.',
    },
    {
      evidence:
        'This is asserted in the description; the abstract gives no data or experiment supporting it.',
      statement:
        'The authors claim that duplicate records, omitted labor, rubber-stamp reviews, shared artifacts, domain shift and unjustified future probabilities can produce deceptive evidence.',
    },
  ],
  keyTerms: [
    {
      term: 'Research Gate',
      explanation:
        'A structured checkpoint within the proposal framework; the abstract reports 200 per book but does not define it in detail.',
    },
    {
      term: 'Strong comparator',
      explanation:
        "The demanding baseline or reference condition against which each study's primary endpoint would be judged (e.g., locked schema).",
    },
    {
      term: 'Rival',
      explanation:
        'The alternative explanation or artifact (e.g., duplicate records) that a study must separate from the proposed mechanism.',
    },
    {
      term: 'Independent stop',
      explanation:
        'Predefined conditions (e.g., failed identity, denominator, calibration, comparator parity, missing consent/provenance/accountability, or authority veto) under which a study halts.',
    },
    {
      term: 'Inert phantom',
      explanation:
        'A non-living physical test object used in place of biological material for nonclinical engineering evaluation.',
    },
    {
      term: 'Scenario regret',
      explanation:
        'The F200 primary endpoint, a measure of loss relative to a static policy reference across a synthetic scenario matrix; precise definition not given in the abstract.',
    },
  ],
  limitations: [
    'This analysis is based on the abstract and metadata only; the full text was not reviewed.',
    'Abstract only; the full text, figures and tables were not available, and the provided text is truncated mid-description of F191.',
    'No data, simulations, or validation results are reported, so none of the proposed endpoints or comparators is shown to work.',
    'Peer review status: preprint on Zenodo, not stated to be peer reviewed.',
    'Much of the text is templated and repetitive across studies, giving limited concrete detail on how endpoints would be measured for F192–F200.',
    'The abstract states candidate equations are not validated laws; their applicability to neural regeneration is untested.',
    'Several endpoints carry unit placeholders such as [1] or [currency] without further definition in the abstract.',
  ],
  contribution:
    'A structured working edition (v1.0) of proposal templates: ten studies, described as spanning 100 analytical subtopics, 300 candidate equation entries, and 82 chapters and 200 Research Gates per book. Each study fixes a primary endpoint, offline minimum prototype, strong comparator, rival hypothesis and independent stop conditions. The candidate equations are described as standard or conditional analytical tools, not new validated laws.',
  openQuestions: [
    'How would each primary endpoint (e.g., worst independent gap, joint task validity) be operationally computed and validated?',
    'Would any of the proposed studies actually be executed, and with which synthetic or archival datasets?',
    'How would results from synthetic or inert-phantom studies be connected to biological function or clinical safety, which the framework deliberately separates?',
    'What is the relationship of the framework to existing standards for metadata, provenance and AI accountability, which the abstract does not discuss?',
  ],
  priorApproach:
    "The abstract does not describe prior approaches or existing literature. It only names a 'strong comparator' for each proposed study (for example locked schema, matched conventional platform, human-only audit trail, deny-by-default offline rule, static policy reference), which are proposed comparison conditions, not reviewed prior work.",
};

/** Verbatim: the sentence rejected as STUDY_SCOPE in production. */
export const PRODUCTION_REJECTED_SENTENCE =
  'Özet ampirik bulgu bildirmiyor; yazarlar çalışma sürümünü deneysel değil, ileriye dönük olarak niteliyor.';

/** Verbatim: the production error message (article-v5 format). */
export const PRODUCTION_ERROR_MESSAGE =
  'Article output invalid: absence in the abstract stated as absence in the study (write "özette ..."): "Özet ampirik bulgu bildirmiyor; yazarlar çalışma sürümünü deneysel değil, ileriye dönük olarak niteliyor."';

export function productionView(overrides: Partial<ResearchPaperView> = {}): ResearchPaperView {
  return {
    analysisId: '0c2379ad-ec32-4337-a812-246b9ab9d31e',
    analysisFingerprint: '2ae985d6e58b8020175d4224c82359f12108f5268fcd820ff1cb5a1b8f9a279d',
    paperId: 'production-paper',
    paperVersionId: '405ad84f-b0a2-4c01-914a-2efb9d7e8b01',
    topicKey: 'medicine',
    topicKeys: ['medicine'],
    relevanceScore: 0.6,
    title: PRODUCTION_TITLE,
    authors: ['STARLI'],
    doi: '10.5281/zenodo.24614547',
    arxivId: null,
    publicationStatus: PublicationStatus.PREPRINT,
    publishedAt: '2026-11-27',
    venue: 'Zenodo',
    abstract: PRODUCTION_ABSTRACT,
    coverage: ContentCoverage.ABSTRACT_ONLY,
    analysis: PRODUCTION_ANALYSIS,
    sourceReferences: [
      { kind: 'LANDING', label: 'Source page', url: 'https://doi.org/10.5281/zenodo.24614547' },
    ],
    analyzedAt: new Date('2026-11-28T17:08:16Z'),
    ...overrides,
  };
}
