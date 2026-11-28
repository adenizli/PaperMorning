/**
 * Closing "Ufuk Raporu" (nested in the issue snapshot, not a table). Every item cites the
 * issue's own papers by key (e.g. "P1"). Source-backed evidence, PaperMorning inference and
 * proposed actions live in separate arrays so they can never be presented as the same thing.
 */
export type OutlookMaturity = 'RESEARCH' | 'EARLY_PROTOTYPE' | 'FIELD_TESTED';

export interface OutlookClaim {
  statement: string;
  paperKeys: string[];
}

export interface AcademicOpportunity {
  question: string;
  hypothesis: string;
  firstExperiment: string;
  metrics: string[];
  risks: string;
  paperKeys: string[];
}

export interface IndustryOpportunity {
  idea: string;
  need: string;
  pilot: string;
  metrics: string[];
  barriers: string[];
  maturity: OutlookMaturity;
  paperKeys: string[];
}

/**
 * SINGLE_STUDY: critical commentary on one paper (no cross-paper trends or consensus).
 * CROSS_STUDY: synthesis across several papers. Absent on reports written before outlook-v2.
 */
export type OutlookMode = 'SINGLE_STUDY' | 'CROSS_STUDY';

/** outlook-v4: what kind of statement an emerging direction is, and how well it is supported. */
export type DirectionKind = 'OBSERVATION' | 'HYPOTHESIS' | 'PREDICTION';
export type EvidenceStrength = 'STRONG' | 'MODERATE' | 'LIMITED';

export interface EmergingDirection {
  statement: string;
  kind: DirectionKind;
  evidenceStrength: EvidenceStrength;
  paperKeys: string[];
}

export interface OutlookReportModel {
  fingerprint: string;
  title: string;
  mode?: OutlookMode;
  /** "Büyük resim": what the selected developments collectively say (outlook-v4 framing). */
  synthesis: OutlookClaim;
  /** outlook-v4: promising directions, each labelled observation / hypothesis / prediction. */
  emergingDirections?: EmergingDirection[];
  /** outlook-v4: the week's overview for the front page (cites the papers it mentions). */
  weekOverview?: OutlookClaim;
  /** "Kaynakların gösterdiği": facts reported by the cited papers. */
  evidence: OutlookClaim[];
  /** "PaperMorning yorumu": cross-paper inference, explicitly not established fact. */
  inferences: OutlookClaim[];
  /** CROSS_STUDY only: where the papers agree or disagree; each item cites at least two papers. */
  contrasts?: OutlookClaim[];
  academicOpportunities: AcademicOpportunity[];
  industryOpportunities: IndustryOpportunity[];
  development: { direction: string; uncertainties: string[]; falsifiers: string[] };
  nextStep: { action: string; measure: string };
  /** Honest gaps instead of invented opportunities. */
  insufficientEvidence: {
    academic: string | null;
    industry: string | null;
    synthesis: string | null;
  };
  /** One-to-two sentence preview for the email. */
  teaser: string;
  model: string;
  promptVersion: string;
}
