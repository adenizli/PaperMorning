/** Publication status as supported by source metadata; never inferred by an LLM. */
export enum PublicationStatus {
  PREPRINT = 'PREPRINT',
  PEER_REVIEWED = 'PEER_REVIEWED',
  UNKNOWN = 'UNKNOWN',
}

/**
 * What was actually read. FULL_TEXT only when permitted full text was analysed as a whole.
 * ABSTRACT_AND_EXCERPTS (articles only, article-v6): the abstract plus a few selected full-text
 * passages; partial inspection is never labelled FULL_TEXT, and absence from those passages is
 * not absence from the paper.
 */
export enum ContentCoverage {
  ABSTRACT_ONLY = 'ABSTRACT_ONLY',
  ABSTRACT_AND_EXCERPTS = 'ABSTRACT_AND_EXCERPTS',
  FULL_TEXT = 'FULL_TEXT',
}
