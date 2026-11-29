import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClaimLostError } from '../../../common/persistence/claim-lost.error';
import type { OutlookReportModel } from '../model/outlook-report.model';
import { OutlookDraftEntity } from './entity/outlook-draft.entity';

export type OutlookDraftKind = 'GENERATION' | 'REPAIR';
/** PENDING: parsed, not yet validated. REJECTED: a repair patch refused before it was applied. */
export type OutlookDraftStatus = 'PENDING' | 'VALID' | 'INVALID' | 'REJECTED';

/** A parsed provider output is kept only up to this size (the 10,000-token answer is ~40 KB). */
export const MAX_DRAFT_RESPONSE_BYTES = 128 * 1024;
/** Two drafts per attempt (generation + one repair) and three attempts; a hard stop beyond. */
export const MAX_DRAFTS_PER_GENERATION = 8;
/** Drafts older than this are pruned, except the latest draft of an unfinished generation. */
export const DRAFT_RETENTION_DAYS = 30;

export interface OutlookDraftUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
  visibleChars: number;
  costUsd: number;
}

export interface OutlookDraftRecord {
  id: string;
  generationId: string;
  fingerprint: string;
  revision: number;
  parentRevision: number | null;
  attempt: number;
  kind: OutlookDraftKind;
  status: OutlookDraftStatus;
  promptVersion: string;
  schemaVersion: number;
  validationVersion: string | null;
  validatorRevision: string | null;
  response: unknown;
  responseBytes: number;
  patch: unknown;
  diagnostics: unknown;
  usage: OutlookDraftUsage | null;
  createdAt: Date;
  validatedAt: Date | null;
}

/** The claim a draft write is fenced by (outlook_generation.claim_token). */
export interface OutlookDraftFence {
  generationId: string;
  claimToken: string;
}

export interface NewOutlookDraft {
  kind: OutlookDraftKind;
  parentRevision: number | null;
  contract: { promptVersion: string; schemaVersion: number; validationVersion: string | null };
  response: unknown;
  patch?: unknown;
  usage: OutlookDraftUsage | null;
  /** Set for drafts that are final when written (a rejected patch). */
  status?: OutlookDraftStatus;
  diagnostics?: unknown;
  validatorRevision?: string | null;
}

const rowsOf = (result: unknown): Record<string, unknown>[] =>
  (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Record<
    string,
    unknown
  >[];

/**
 * Drafts of shared Ufuk Raporu generations. Every write is fenced by the generation's current
 * claim in the same statement (a stale worker writes nothing: ClaimLostError), except
 * `completeFromDraft`, which only turns a FAILED generation (no worker holds it) into COMPLETED.
 */
@Injectable()
export class OutlookDraftRepositoryService {
  constructor(
    @InjectRepository(OutlookDraftEntity)
    private readonly repo: Repository<OutlookDraftEntity>,
  ) {}

  async insert(fence: OutlookDraftFence, draft: NewOutlookDraft): Promise<OutlookDraftRecord> {
    const json = draft.response === null ? null : JSON.stringify(draft.response);
    const bytes = json === null ? 0 : Buffer.byteLength(json, 'utf8');
    const kept = json !== null && bytes <= MAX_DRAFT_RESPONSE_BYTES ? json : null;
    const result: unknown = await this.repo.query(
      `INSERT INTO outlook_draft
         (generation_id, fingerprint, revision, parent_revision, attempt, attempt_id, kind, status,
          prompt_version, schema_version, validation_version, response, response_bytes, patch,
          usage, diagnostics, validator_revision, validated_at)
       SELECT g.id, g.fingerprint, d.next, $3::int, g.attempt_count, g.claim_token,
              $4::varchar, $5::varchar, $6::varchar, $7::int, $8::varchar, $9::jsonb, $10::int,
              $11::jsonb, $12::jsonb, $13::jsonb, $14::varchar,
              CASE WHEN $13::jsonb IS NULL THEN NULL ELSE now() END
         FROM outlook_generation g,
              LATERAL (SELECT COALESCE(max(revision), 0) + 1 AS next
                         FROM outlook_draft WHERE generation_id = g.id) d
        WHERE g.id = $1 AND g.claim_token = $2 AND g.status = 'RUNNING' AND d.next <= $15
       RETURNING id`,
      [
        fence.generationId,
        fence.claimToken,
        draft.parentRevision,
        draft.kind,
        draft.status ?? 'PENDING',
        draft.contract.promptVersion,
        draft.contract.schemaVersion,
        draft.contract.validationVersion,
        kept,
        bytes,
        draft.patch === undefined ? null : JSON.stringify(draft.patch),
        draft.usage === null ? null : JSON.stringify(draft.usage),
        draft.diagnostics === undefined ? null : JSON.stringify(draft.diagnostics),
        draft.validatorRevision ?? null,
        MAX_DRAFTS_PER_GENERATION,
      ],
    );
    const id = rowsOf(result)[0]?.id;
    if (typeof id !== 'string') {
      const count = await this.repo.countBy({ generationId: fence.generationId });
      if (count >= MAX_DRAFTS_PER_GENERATION) {
        throw new Error(`Outlook generation ${fence.generationId}: draft limit reached`);
      }
      throw new ClaimLostError(`Outlook generation ${fence.generationId}`);
    }
    return toRecord(await this.repo.findOneByOrFail({ id }));
  }

  /** Records a validation outcome while the claim is held (ClaimLostError otherwise). */
  async recordValidation(
    fence: OutlookDraftFence,
    draftId: string,
    status: OutlookDraftStatus,
    diagnostics: unknown,
    validatorRevision: string,
  ): Promise<void> {
    const result: unknown = await this.repo.query(
      `UPDATE outlook_draft d
          SET status = $3, diagnostics = $4::jsonb, validator_revision = $5, validated_at = now()
         FROM outlook_generation g
        WHERE d.id = $1 AND g.id = d.generation_id AND g.claim_token = $2
          AND g.status = 'RUNNING'
       RETURNING d.id`,
      [draftId, fence.claimToken, status, JSON.stringify(diagnostics), validatorRevision],
    );
    if (rowsOf(result).length === 0) throw new ClaimLostError(`Outlook draft ${draftId}`);
  }

  /**
   * A FAILED generation whose stored draft the current validator accepts: completed with that
   * report, no provider call and no claim (FAILED means no worker holds it; a concurrent claim
   * or revival changes the status first, so at most one caller wins). False if the row changed.
   */
  async completeFromDraft(
    generationId: string,
    draftId: string,
    report: OutlookReportModel,
    diagnostics: unknown,
    validatorRevision: string,
  ): Promise<boolean> {
    return this.repo.manager.transaction(async (manager) => {
      const updated: unknown = await manager.query(
        `UPDATE outlook_generation
            SET status = 'COMPLETED', report = $2::jsonb, model = $3, completed_at = now(),
                lease_expires_at = NULL, claim_token = NULL, updated_at = now()
          WHERE id = $1 AND status = 'FAILED'
         RETURNING id`,
        [generationId, JSON.stringify(report), report.model],
      );
      if (rowsOf(updated).length === 0) return false;
      await manager.query(
        `UPDATE outlook_draft
            SET status = 'VALID', diagnostics = $3::jsonb, validator_revision = $4,
                validated_at = now()
          WHERE id = $1 AND generation_id = $2`,
        [draftId, generationId, JSON.stringify(diagnostics), validatorRevision],
      );
      return true;
    });
  }

  /** The newest draft that still holds a provider output (the base for revalidation / repair). */
  async latestWithResponse(generationId: string): Promise<OutlookDraftRecord | null> {
    const entity = await this.repo
      .createQueryBuilder('d')
      .where('d.generation_id = :generationId AND d.response IS NOT NULL', { generationId })
      .orderBy('d.revision', 'DESC')
      .getOne();
    return entity ? toRecord(entity) : null;
  }

  /** Newest first (operator inspection). */
  async list(
    generationId: string,
    limit = MAX_DRAFTS_PER_GENERATION,
  ): Promise<OutlookDraftRecord[]> {
    const entities = await this.repo.find({
      where: { generationId },
      order: { revision: 'DESC' },
      take: limit,
    });
    return entities.map(toRecord);
  }

  /**
   * Retention: drafts older than `days`, except the latest draft of a generation that is not
   * COMPLETED (still the base of a possible repair). A completed generation keeps its report.
   */
  async prune(days = DRAFT_RETENTION_DAYS): Promise<number> {
    const result: unknown = await this.repo.query(
      `DELETE FROM outlook_draft d
        WHERE d.created_at < now() - make_interval(days => $1)
          AND (EXISTS (SELECT 1 FROM outlook_generation g
                        WHERE g.id = d.generation_id AND g.status = 'COMPLETED')
               OR d.revision < (SELECT max(x.revision) FROM outlook_draft x
                                 WHERE x.generation_id = d.generation_id))`,
      [days],
    );
    return Array.isArray(result) && typeof result[1] === 'number' ? result[1] : 0;
  }
}

function toRecord(e: OutlookDraftEntity): OutlookDraftRecord {
  return {
    id: e.id,
    generationId: e.generationId,
    fingerprint: e.fingerprint,
    revision: e.revision,
    parentRevision: e.parentRevision,
    attempt: e.attempt,
    kind: e.kind,
    status: e.status,
    promptVersion: e.promptVersion,
    schemaVersion: e.schemaVersion,
    validationVersion: e.validationVersion,
    validatorRevision: e.validatorRevision,
    response: e.response,
    responseBytes: e.responseBytes,
    patch: e.patch,
    diagnostics: e.diagnostics,
    usage: (e.usage as OutlookDraftUsage | null) ?? null,
    createdAt: e.createdAt,
    validatedAt: e.validatedAt,
  };
}
