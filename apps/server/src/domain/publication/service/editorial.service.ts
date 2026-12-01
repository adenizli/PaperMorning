import { Injectable } from '@nestjs/common';
import { PublicationStatus } from '../../../common/enum/research.enum';
import { KnowledgeLevel, ReaderProfileModel, TopicPriority } from '../../account';
import type { ResearchPaperView } from '../../research';
import type { ArticleFormat } from '../model/article-variant.model';
import type { ArticleRole } from '../model/issue-content.model';
import type { EditorialScores, SelectedArticle } from '../model/publication-run.model';

const PRIORITY_WEIGHT: Record<TopicPriority, number> = {
  [TopicPriority.HIGH]: 3,
  [TopicPriority.MEDIUM]: 2,
  [TopicPriority.LOW]: 1,
};
/** How much a topic's priority scales a paper's editorial score. */
const PRIORITY_FACTOR: Record<TopicPriority, number> = {
  [TopicPriority.HIGH]: 1,
  [TopicPriority.MEDIUM]: 0.85,
  [TopicPriority.LOW]: 0.7,
};
/** Weights of the editorial score; relevance and significance are kept deliberately separate. */
const WEIGHTS = { relevance: 0.35, significance: 0.35, recency: 0.15, novelty: 0.15 };
/** Two papers this similar (title + key terms) are not both picked while alternatives exist. */
const SIMILAR = 0.5;
/** A non-lead article needs this much material for a full page (never padded). */
const RICH_ABSTRACT_CHARS = 700;

const STOPWORDS = new Set(
  'with from using based into over under their this that these those when where which while than then about toward towards across between within without through study paper approach method methods model models learning'.split(
    ' ',
  ),
);

/** "A Study of X: v2" and "A study of X v2" are the same work (preprint vs journal version). */
export function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Content words of a text (lower case, 4+ letters, minus generic research vocabulary). */
export function contentTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 4 && !STOPWORDS.has(w)),
  );
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / (a.size + b.size - shared);
}

/**
 * A "finding" the analysis itself marks as not being a result: no data or experiments, a
 * description of a proposal's design, an unsupported assertion. Theoretical results ("we prove",
 * "the bound is tight") are results and are not matched.
 */
const NOT_A_RESULT =
  /\b(?:no (?:empirical |experimental )?(?:findings?|results?|data|experiments?|evidence)\b|not (?:a )?(?:tested|demonstrated|validated|measured) (?:result|finding)|(?:is|are) asserted|research proposals?|proposal (?:design|framework|templates?)|prospective rather than)/i;

/** Findings that report something demonstrated (the input of every significance signal). */
export function demonstratedFindings(paper: ResearchPaperView) {
  return (paper.analysis?.findings ?? []).filter(
    (f) => !NOT_A_RESULT.test(`${f.statement} ${f.evidence}`),
  );
}

const findingsText = (paper: ResearchPaperView): string =>
  demonstratedFindings(paper)
    .map((f) => `${f.statement} ${f.evidence}`)
    .join(' ');

/** Title longer than any real title. */
const MAX_TITLE_CHARS = 300;
/** Malformed metadata lowers the editorial score; it never rejects a paper by itself. */
const MALFORMED_METADATA_FACTOR = 0.7;

/** Metadata that is not a normal title/abstract pair (e.g. the abstract pasted as the title). */
export function metadataFlags(paper: ResearchPaperView): string[] {
  const flags: string[] = [];
  const title = paper.title.trim();
  if (title.length > MAX_TITLE_CHARS) flags.push('OVERLONG_TITLE');
  const abstract = (paper.abstract ?? '').trim();
  if (title.length > 150 && abstract.startsWith(title.slice(0, 150))) {
    flags.push('TITLE_DUPLICATES_ABSTRACT');
  }
  return flags;
}

/**
 * Significance supported by the available evidence (0..1), from the cached analysis of the
 * abstract. Deliberately NOT topical relevance: it rewards reported, quantified, compared and
 * validated results, and peer review. A heuristic, documented as such; no LLM call.
 */
export function significanceOf(paper: ResearchPaperView): number {
  const all = paper.analysis?.findings ?? [];
  const findings = demonstratedFindings(paper);
  // Findings that are all "no results / proposal design / assertion": nothing demonstrated yet.
  if (all.length > 0 && findings.length === 0) return 0;
  const text = findingsText(paper);
  const context = `${text} ${paper.analysis?.methods ?? ''}`;
  let score = 0;
  // Quantified results; digits inside identifiers ("F191", "v1.0") are not quantities.
  if (/(?<![\p{L}\d.])\d/u.test(text)) score += 0.3;
  if (
    /\b(baseline|compared|comparison|outperform\w*|state[- ]of[- ]the[- ]art|than|improv\w*|reduc\w*|increas\w*)\b/i.test(
      text,
    )
  ) {
    score += 0.25; // results against something
  }
  if (
    /\b(real[- ]world|real robots?|hardware|physical|field|clinical|in vivo|deploy\w*|prototype|patients?)\b/i.test(
      context,
    )
  ) {
    score += 0.2; // validated beyond simulation / benchmark
  }
  score += (Math.min(findings.length, 3) / 3) * 0.15;
  if (paper.publicationStatus === PublicationStatus.PEER_REVIEWED) score += 0.1;
  return round(Math.min(1, score));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function daysBetween(from: string, until: string): number {
  return Math.round(
    (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
}

export interface EditionOptions {
  maxArticles: number;
  /** FULL_PAGE articles at most (lead included). Default 3. */
  fullPageMax?: number;
  minRelevance?: number;
  minScore?: number;
  /** Issue date and coverage window, for recency. Without them recency counts as 1. */
  issueDate?: string;
  coverageDays?: number;
  excludedPaperIds?: string[];
  /** Titles already published to the reader: never repeated, and novelty is measured against them. */
  excludedTitles?: string[];
}

export interface EditionPlan {
  selection: SelectedArticle[];
  /** Candidates that matched the reader's topics and were not previously published. */
  considered: number;
  /** Of those, below the eligibility floor (never used to fill the edition). */
  belowFloor: number;
}

interface Scored {
  paper: ResearchPaperView;
  topicKey: string;
  priority: TopicPriority;
  knowledgeLevel: KnowledgeLevel;
  scores: EditorialScores;
  tokens: Set<string>;
}

/**
 * Deterministic newspaper editor. Topic priority decides how much space a topic gets (weighted
 * round-robin); within a topic, the editorial score orders candidates. Knowledge level is only
 * passed on for narration; scientific content is untouched.
 *
 * Rules: the same work never appears twice (same paper, or the same normalized title as a
 * candidate or an earlier issue's paper); papers below the relevance or score floor are never
 * used to fill an edition; a paper whose first author is already in the edition, or that is very
 * similar to a picked paper, waits behind other candidates of the topic (diversity, never
 * dropped). Formats: the lead story is FULL_PAGE; up to `fullPageMax` FULL_PAGE articles go to
 * the highest-scoring papers with enough material; the rest are HALF_PAGE.
 */
@Injectable()
export class EditorialService {
  plan(
    profile: ReaderProfileModel,
    candidates: ResearchPaperView[],
    options: EditionOptions,
  ): EditionPlan {
    const minRelevance = options.minRelevance ?? 0;
    const minScore = options.minScore ?? 0;
    const excluded = new Set(options.excludedPaperIds ?? []);
    const usedTitles = new Set((options.excludedTitles ?? []).map(titleKey));
    const previous = (options.excludedTitles ?? []).map(contentTokens);
    const topics = [...profile.topics].sort(
      (a, b) =>
        PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority] ||
        a.topicKey.localeCompare(b.topicKey),
    );

    // Each paper is assigned once, to the reader's highest-priority topic it was accepted for.
    const queues = new Map<string, Scored[]>(topics.map((t) => [t.topicKey, []]));
    const assigned = new Set<string>();
    const belowFloor = new Set<string>();
    for (const topic of topics) {
      const matching = candidates
        .filter((c) => c.topicKeys.includes(topic.topicKey) && !excluded.has(c.paperId))
        .map((paper) => this.score(paper, topic, previous, options))
        .sort(
          (a, b) =>
            b.scores.total - a.scores.total ||
            b.paper.publishedAt.localeCompare(a.paper.publishedAt) ||
            a.paper.analysisId.localeCompare(b.paper.analysisId),
        );
      for (const scored of matching) {
        const title = titleKey(scored.paper.title);
        if (assigned.has(scored.paper.paperId) || usedTitles.has(title)) continue;
        if (scored.scores.relevance < minRelevance || scored.scores.total < minScore) {
          belowFloor.add(title);
          continue;
        }
        assigned.add(scored.paper.paperId);
        usedTitles.add(title); // the best-ranked eligible copy of a work wins
        belowFloor.delete(title);
        queues.get(topic.topicKey)!.push(scored);
      }
    }

    // Weighted round-robin: per round HIGH takes up to 3, MEDIUM 2, LOW 1.
    const picks: Scored[] = [];
    const authors = new Set<string>();
    const next = (queue: Scored[]): Scored => {
      const fresh = queue.findIndex((s) => {
        const author = firstAuthor(s.paper);
        const sameAuthor = Boolean(author) && authors.has(author);
        const similar = picks.some((p) => jaccard(p.tokens, s.tokens) >= SIMILAR);
        return !sameAuthor && !similar;
      });
      const [scored] = queue.splice(fresh >= 0 ? fresh : 0, 1);
      authors.add(firstAuthor(scored.paper));
      return scored;
    };
    while (picks.length < options.maxArticles && [...queues.values()].some((q) => q.length > 0)) {
      for (const topic of topics) {
        const queue = queues.get(topic.topicKey)!;
        for (let i = 0; i < PRIORITY_WEIGHT[topic.priority] && queue.length > 0; i++) {
          if (picks.length >= options.maxArticles) break;
          picks.push(next(queue));
        }
      }
    }

    return {
      selection: this.layout(picks, options.fullPageMax ?? 3),
      considered: assigned.size + belowFloor.size,
      belowFloor: belowFloor.size,
    };
  }

  /** Back-compatible entrypoint: the selection only. */
  select(
    profile: ReaderProfileModel,
    candidates: ResearchPaperView[],
    options: EditionOptions,
  ): SelectedArticle[] {
    return this.plan(profile, candidates, options).selection;
  }

  /**
   * Format and order: lead story first (FULL_PAGE), then the other FULL_PAGE articles, then
   * HALF_PAGE, each by editorial score.
   */
  private layout(picks: Scored[], fullPageMax: number): SelectedArticle[] {
    const ranked = [...picks].sort(
      (a, b) =>
        b.scores.total - a.scores.total ||
        b.paper.publishedAt.localeCompare(a.paper.publishedAt) ||
        a.paper.analysisId.localeCompare(b.paper.analysisId),
    );
    let full = 0;
    const formatted = ranked.map((scored, index) => {
      const format: ArticleFormat =
        full < fullPageMax && (index === 0 || isRich(scored.paper)) ? 'FULL_PAGE' : 'HALF_PAGE';
      if (format === 'FULL_PAGE') full++;
      return { scored, format };
    });
    const ordered = [
      ...formatted.filter((f) => f.format === 'FULL_PAGE'),
      ...formatted.filter((f) => f.format === 'HALF_PAGE'),
    ];
    return ordered.map(({ scored, format }, index) => ({
      analysisId: scored.paper.analysisId,
      paperId: scored.paper.paperId,
      topicKey: scored.topicKey,
      role: roleFor(index, format),
      priority: scored.priority,
      knowledgeLevel: scored.knowledgeLevel,
      format,
      scores: scored.scores,
    }));
  }

  private score(
    paper: ResearchPaperView,
    topic: { topicKey: string; priority: TopicPriority; knowledgeLevel: KnowledgeLevel },
    previous: Set<string>[],
    options: EditionOptions,
  ): Scored {
    const tokens = contentTokens(
      `${paper.title} ${(paper.analysis?.keyTerms ?? []).map((k) => k.term).join(' ')}`,
    );
    const relevance = round(Math.max(0, Math.min(1, paper.relevanceScore)));
    const significance = significanceOf(paper);
    const days = options.coverageDays ?? 0;
    const recency =
      options.issueDate && days > 0
        ? round(
            Math.max(0, Math.min(1, 1 - daysBetween(paper.publishedAt, options.issueDate) / days)),
          )
        : 1;
    const titleTokens = contentTokens(paper.title);
    const novelty = round(1 - Math.max(0, ...previous.map((p) => jaccard(titleTokens, p))));
    const priorityWeight = PRIORITY_FACTOR[topic.priority];
    const flags = metadataFlags(paper);
    const findings = paper.analysis?.findings ?? [];
    if (findings.length > 0 && demonstratedFindings(paper).length === 0) {
      flags.push('NO_DEMONSTRATED_FINDINGS'); // significance is 0; not rejected by itself
    }
    const quality = flags.some((f) => f !== 'NO_DEMONSTRATED_FINDINGS')
      ? MALFORMED_METADATA_FACTOR
      : 1;
    const total = round(
      priorityWeight *
        quality *
        (WEIGHTS.relevance * relevance +
          WEIGHTS.significance * significance +
          WEIGHTS.recency * recency +
          WEIGHTS.novelty * novelty),
    );
    return {
      paper,
      topicKey: topic.topicKey,
      priority: topic.priority,
      knowledgeLevel: topic.knowledgeLevel,
      scores: {
        relevance,
        significance,
        recency,
        novelty,
        priorityWeight,
        total,
        ...(flags.length > 0 ? { flags } : {}),
      },
      tokens,
    };
  }
}

const firstAuthor = (paper: ResearchPaperView): string =>
  (paper.authors[0] ?? '').trim().toLowerCase();

/** Enough material for a full page without padding. */
function isRich(paper: ResearchPaperView): boolean {
  return (
    (paper.analysis?.findings?.length ?? 0) >= 2 ||
    (paper.abstract?.length ?? 0) >= RICH_ABSTRACT_CHARS
  );
}

function roleFor(index: number, format: ArticleFormat): ArticleRole {
  if (index === 0) return 'COVER';
  return format === 'FULL_PAGE' ? 'FEATURE' : 'BRIEF';
}
