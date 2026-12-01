/**
 * Frozen copy of the outlook-v4 / schema-3 response format that the provider rejected in
 * production on 2026-11-29 ("The compiled grammar is too large"). Comparison only; never sent.
 */
const DIRECTION_KINDS = ['OBSERVATION', 'HYPOTHESIS', 'PREDICTION'];
const STRENGTHS = ['STRONG', 'MODERATE', 'LIMITED'];
const MATURITIES = ['RESEARCH', 'EARLY_PROTOTYPE', 'FIELD_TESTED'];

const CLAIM = {
  type: 'object',
  properties: {
    statement: { type: 'string' },
    paperKeys: { type: 'array', items: { type: 'string' } },
  },
  required: ['statement', 'paperKeys'],
  additionalProperties: false,
};
const NULLABLE_STRING = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const STRINGS = { type: 'array', items: { type: 'string' } };

export const OUTLOOK_SCHEMA_V3 = {
  type: 'object',
  properties: {
    synthesis: CLAIM,
    evidence: { type: 'array', items: CLAIM },
    inferences: { type: 'array', items: CLAIM },
    contrasts: { type: 'array', items: CLAIM },
    emergingDirections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          statement: { type: 'string' },
          kind: { type: 'string', enum: DIRECTION_KINDS },
          evidenceStrength: { type: 'string', enum: STRENGTHS },
          paperKeys: STRINGS,
        },
        required: ['statement', 'kind', 'evidenceStrength', 'paperKeys'],
        additionalProperties: false,
      },
    },
    weekOverview: CLAIM,
    academicOpportunities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          hypothesis: { type: 'string' },
          firstExperiment: { type: 'string' },
          metrics: STRINGS,
          risks: { type: 'string' },
          paperKeys: STRINGS,
        },
        required: ['question', 'hypothesis', 'firstExperiment', 'metrics', 'risks', 'paperKeys'],
        additionalProperties: false,
      },
    },
    industryOpportunities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          idea: { type: 'string' },
          need: { type: 'string' },
          pilot: { type: 'string' },
          metrics: STRINGS,
          barriers: STRINGS,
          maturity: { type: 'string', enum: MATURITIES },
          paperKeys: STRINGS,
        },
        required: ['idea', 'need', 'pilot', 'metrics', 'barriers', 'maturity', 'paperKeys'],
        additionalProperties: false,
      },
    },
    development: {
      type: 'object',
      properties: { direction: { type: 'string' }, uncertainties: STRINGS, falsifiers: STRINGS },
      required: ['direction', 'uncertainties', 'falsifiers'],
      additionalProperties: false,
    },
    nextStep: {
      type: 'object',
      properties: { action: { type: 'string' }, measure: { type: 'string' } },
      required: ['action', 'measure'],
      additionalProperties: false,
    },
    insufficientEvidence: {
      type: 'object',
      properties: {
        academic: NULLABLE_STRING,
        industry: NULLABLE_STRING,
        synthesis: NULLABLE_STRING,
      },
      required: ['academic', 'industry', 'synthesis'],
      additionalProperties: false,
    },
    teaser: { type: 'string' },
  },
  required: [
    'synthesis',
    'evidence',
    'inferences',
    'contrasts',
    'emergingDirections',
    'weekOverview',
    'academicOpportunities',
    'industryOpportunities',
    'development',
    'nextStep',
    'insufficientEvidence',
    'teaser',
  ],
  additionalProperties: false,
};
