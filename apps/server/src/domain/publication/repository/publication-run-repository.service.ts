import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ClaimLostError } from '../../../common/persistence/claim-lost.error';
import {
  PublicationCheckpoint,
  PublicationRunModel,
  PublicationRunStatus,
  PublicationStage,
} from '../model/publication-run.model';
import { PublicationRunEntity } from './entity/publication-run.entity';

export type PublicationRunClaim =
  /** `claimToken` fences every later change of the run: a takeover replaces it. */
  | { outcome: 'CLAIMED'; run: PublicationRunModel; claimToken: string }
  | { outcome: 'COMPLETED' | 'BUSY' | 'EXHAUSTED' | 'BACKOFF'; run: PublicationRunModel };

@Injectable()
export class PublicationRunRepositoryService {
  constructor(
    @InjectRepository(PublicationRunEntity) private readonly repo: Repository<PublicationRunEntity>,
  ) {}

  /**
   * Creates or takes over the single run of a reader/day. A FAILED run is retried only while
   * retryable, under the attempt limit and after its back-off; an expired RUNNING lease
   * (crashed process) is taken over and resumes from its persisted stage. Every claim gets a
   * fresh fencing token; the previous owner can no longer checkpoint, complete or fail the run.
   *
   * `writerVersion` (the article prompt version) is stamped into the checkpoint on every claim.
   * A retryable run that used up its attempts under an OLDER version is claimable once more with
   * a fresh attempt count: the new version can change the outcome, and the run resumes from its
   * checkpoint (selection, finished articles) instead of being reset by hand. Non-retryable runs
   * and runs exhausted under the current version stay FAILED.
   */
  async claim(
    userId: string,
    issueDate: string,
    leaseSeconds: number,
    maxAttempts: number,
    writerVersion = '',
    /**
     * Operator `--force`: a FAILED, retryable run is claimable before its back-off expires. Never
     * bypasses an active lease, the attempt limit, retryability, validation or the LLM budget.
     */
    ignoreBackoff = false,
  ): Promise<PublicationRunClaim> {
    const rows: { id: string; claim_token: string }[] = await this.repo.query(
      `INSERT INTO publication_run
         (user_id, issue_date, status, stage, attempt_count, lease_expires_at, claim_token,
          checkpoint)
       VALUES ($1, $2, 'RUNNING', 'SELECTING', 1, now() + make_interval(secs => $3),
               gen_random_uuid(), jsonb_build_object('writerVersion', $5::text))
       ON CONFLICT (user_id, issue_date) DO UPDATE
         SET status = 'RUNNING',
             attempt_count = CASE
               WHEN publication_run.status = 'FAILED' AND publication_run.attempt_count >= $4
               THEN 1 ELSE publication_run.attempt_count + 1 END,
             checkpoint = jsonb_set(coalesce(publication_run.checkpoint, '{}'::jsonb),
                                    '{writerVersion}', to_jsonb($5::text)),
             lease_expires_at = EXCLUDED.lease_expires_at,
             claim_token = EXCLUDED.claim_token,
             updated_at = now()
       WHERE (publication_run.status = 'FAILED' AND publication_run.retryable
               AND (publication_run.attempt_count < $4
                    OR coalesce(publication_run.checkpoint->>'writerVersion', '') <> $5)
               AND (publication_run.next_attempt_at IS NULL OR publication_run.next_attempt_at <= now()
                    OR $6::boolean))
          OR (publication_run.status = 'RUNNING' AND publication_run.lease_expires_at < now())
       RETURNING id, claim_token`,
      [userId, issueDate, leaseSeconds, maxAttempts, writerVersion, ignoreBackoff],
    );
    const run = toModel(await this.repo.findOneByOrFail({ userId, issueDate }));
    if (rows.length > 0) return { outcome: 'CLAIMED', run, claimToken: rows[0].claim_token };
    if (run.status === PublicationRunStatus.COMPLETED) return { outcome: 'COMPLETED', run };
    if (run.status === PublicationRunStatus.RUNNING) return { outcome: 'BUSY', run };
    const rearmable = (run.checkpoint.writerVersion ?? '') !== writerVersion;
    if (!run.retryable || (run.attemptCount >= maxAttempts && !rearmable)) {
      return { outcome: 'EXHAUSTED', run };
    }
    return { outcome: 'BACKOFF', run };
  }

  /**
   * One audited recovery attempt for an exhausted edition (operator `publication:recover
   * --execute`). Atomic and fenced: succeeds only while the run is still FAILED, retryable, at
   * exactly the attempt count the plan saw, at or over the attempt limit, and never recovered
   * before. The attempt counter is incremented (never reset) and the audit record is written to
   * the checkpoint in the same statement; a fresh fencing token is issued.
   */
  async claimRecovery(
    id: string,
    expectedAttemptCount: number,
    maxAttempts: number,
    leaseSeconds: number,
    audit: Record<string, unknown>,
  ): Promise<PublicationRunClaim | null> {
    // For UPDATE ... RETURNING the PostgreSQL driver returns [rows, affectedCount].
    const result: unknown = await this.repo.query(
      `UPDATE publication_run
          SET status = 'RUNNING',
              attempt_count = attempt_count + 1,
              lease_expires_at = now() + make_interval(secs => $4),
              claim_token = gen_random_uuid(),
              checkpoint = jsonb_set(coalesce(checkpoint, '{}'::jsonb), '{recovery}', $5::jsonb),
              updated_at = now()
        WHERE id = $1 AND status = 'FAILED' AND retryable
          AND attempt_count = $2 AND attempt_count >= $3
          AND NOT (coalesce(checkpoint, '{}'::jsonb) ? 'recovery')
        RETURNING claim_token`,
      [id, expectedAttemptCount, maxAttempts, leaseSeconds, JSON.stringify(audit)],
    );
    const rows = (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as {
      claim_token?: unknown;
    }[];
    const claimToken = rows[0]?.claim_token;
    if (typeof claimToken !== 'string') return null;
    const run = toModel(await this.repo.findOneByOrFail({ id }));
    return { outcome: 'CLAIMED', run, claimToken };
  }

  /**
   * One audited resume of an edition blocked at the OUTLOOK stage by a permanent provider
   * rejection (`publication:resume-outlook --execute`). Fenced and narrow: only while the run is
   * still FAILED, non-retryable, REQUEST_REJECTED at stage OUTLOOK, at exactly the attempt count
   * the plan saw, and never resumed this way before. The attempt counter is incremented (never
   * reset); retryability of other runs and errors is unchanged.
   */
  async claimOutlookResume(
    id: string,
    expectedAttemptCount: number,
    leaseSeconds: number,
    audit: Record<string, unknown>,
  ): Promise<PublicationRunClaim | null> {
    const result: unknown = await this.repo.query(
      `UPDATE publication_run
          SET status = 'RUNNING',
              attempt_count = attempt_count + 1,
              lease_expires_at = now() + make_interval(secs => $3),
              claim_token = gen_random_uuid(),
              checkpoint = jsonb_set(coalesce(checkpoint, '{}'::jsonb), '{outlookResume}', $4::jsonb),
              updated_at = now()
        WHERE id = $1 AND status = 'FAILED' AND NOT retryable
          AND error_kind = 'REQUEST_REJECTED' AND stage = 'OUTLOOK'
          AND attempt_count = $2
          AND NOT (coalesce(checkpoint, '{}'::jsonb) ? 'outlookResume')
        RETURNING claim_token`,
      [id, expectedAttemptCount, leaseSeconds, JSON.stringify(audit)],
    );
    return this.claimedRow(id, result);
  }

  /**
   * Single-statement claim of a run whose PDF failed to render, for a render-only recovery: only
   * from exactly the planned state (FAILED at RENDERING with PDF_RENDER_FAILED, the same attempt
   * count and the same number of earlier render recoveries, fewer than `maxRecoveries`). Appends
   * the audit (earlier audits are kept), adds one attempt (never resets), fresh fencing token.
   */
  async claimRenderRecovery(
    id: string,
    expected: { attemptCount: number; recoveries: number },
    maxRecoveries: number,
    leaseSeconds: number,
    audit: Record<string, unknown>,
  ): Promise<PublicationRunClaim | null> {
    const result: unknown = await this.repo.query(
      `UPDATE publication_run
          SET status = 'RUNNING',
              attempt_count = attempt_count + 1,
              lease_expires_at = now() + make_interval(secs => $5),
              claim_token = gen_random_uuid(),
              checkpoint = jsonb_set(
                coalesce(checkpoint, '{}'::jsonb),
                '{renderRecoveries}',
                coalesce(checkpoint -> 'renderRecoveries', '[]'::jsonb) || jsonb_build_array($6::jsonb)),
              updated_at = now()
        WHERE id = $1 AND status = 'FAILED' AND stage = 'RENDERING'
          AND error_kind = 'PDF_RENDER_FAILED'
          AND attempt_count = $2
          AND jsonb_array_length(coalesce(checkpoint -> 'renderRecoveries', '[]'::jsonb)) = $3
          AND $3 < $4
        RETURNING claim_token`,
      [
        id,
        expected.attemptCount,
        expected.recoveries,
        maxRecoveries,
        leaseSeconds,
        JSON.stringify(audit),
      ],
    );
    return this.claimedRow(id, result);
  }

  /** UPDATE ... RETURNING through the PostgreSQL driver yields [rows, affectedCount]. */
  private async claimedRow(id: string, result: unknown): Promise<PublicationRunClaim | null> {
    const rows = (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as {
      claim_token?: unknown;
    }[];
    const claimToken = rows[0]?.claim_token;
    if (typeof claimToken !== 'string') return null;
    const run = toModel(await this.repo.findOneByOrFail({ id }));
    return { outcome: 'CLAIMED', run, claimToken };
  }

  /** Persists a checkpoint and extends the lease (heartbeat) while the claim is held. */
  async checkpoint(
    id: string,
    claimToken: string,
    stage: PublicationStage,
    checkpoint: PublicationCheckpoint,
    leaseSeconds: number,
  ): Promise<PublicationRunModel> {
    await this.guardedUpdate(id, claimToken, {
      stage,
      checkpoint,
      leaseExpiresAt: () => `now() + make_interval(secs => ${Math.ceil(leaseSeconds)})`,
    });
    return toModel(await this.repo.findOneByOrFail({ id }));
  }

  /** Extends the lease if the claim is still held; false means another worker took over. */
  async renew(id: string, claimToken: string, leaseSeconds: number): Promise<boolean> {
    const result = await this.repo
      .createQueryBuilder()
      .update()
      .set({ leaseExpiresAt: () => `now() + make_interval(secs => ${Math.ceil(leaseSeconds)})` })
      .where('id = :id AND claim_token = :claimToken AND status = :running', {
        id,
        claimToken,
        running: PublicationRunStatus.RUNNING,
      })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  async complete(id: string, claimToken: string, issueId: string): Promise<PublicationRunModel> {
    await this.guardedUpdate(id, claimToken, {
      status: PublicationRunStatus.COMPLETED,
      stage: PublicationStage.READY,
      issueId,
      errorKind: null,
      errorMessage: null,
      leaseExpiresAt: null,
      claimToken: null,
      completedAt: new Date(),
    });
    return toModel(await this.repo.findOneByOrFail({ id }));
  }

  async fail(
    id: string,
    claimToken: string,
    error: { kind: string; message: string; retryable: boolean; nextAttemptAt: Date | null },
  ): Promise<PublicationRunModel> {
    await this.guardedUpdate(id, claimToken, {
      status: PublicationRunStatus.FAILED,
      errorKind: error.kind,
      errorMessage: error.message.slice(0, 2000),
      retryable: error.retryable,
      nextAttemptAt: error.nextAttemptAt,
      leaseExpiresAt: null,
      claimToken: null,
    });
    return toModel(await this.repo.findOneByOrFail({ id }));
  }

  /**
   * Records (once) that the reader's issue was not ready at the delivery deadline. A run that
   * already completed (issue READY) is never marked late afterwards.
   */
  async markLate(userId: string, issueDate: string, at: Date): Promise<void> {
    await this.repo
      .createQueryBuilder()
      .update()
      .set({ lateAt: at })
      .where(
        'user_id = :userId AND issue_date = :issueDate AND late_at IS NULL AND status <> :completed',
        { userId, issueDate, completed: PublicationRunStatus.COMPLETED },
      )
      .execute();
  }

  async findByUserDate(userId: string, issueDate: string): Promise<PublicationRunModel | null> {
    const entity = await this.repo.findOneBy({ userId, issueDate });
    return entity ? toModel(entity) : null;
  }

  async findLatestForUser(userId: string): Promise<PublicationRunModel | null> {
    const entity = await this.repo.findOne({ where: { userId }, order: { issueDate: 'DESC' } });
    return entity ? toModel(entity) : null;
  }

  async findById(id: string): Promise<PublicationRunModel | null> {
    const entity = await this.repo.findOneBy({ id });
    return entity ? toModel(entity) : null;
  }

  /** Applies a change only while `claimToken` is the current claim of a RUNNING run. */
  private async guardedUpdate(
    id: string,
    claimToken: string,
    patch: QueryDeepPartialEntity<PublicationRunEntity>,
  ): Promise<void> {
    const result = await this.repo
      .createQueryBuilder()
      .update()
      .set(patch)
      .where('id = :id AND claim_token = :claimToken AND status = :running', {
        id,
        claimToken,
        running: PublicationRunStatus.RUNNING,
      })
      .execute();
    if (!result.affected) throw new ClaimLostError(`Publication run ${id}`);
  }
}

function toModel(e: PublicationRunEntity): PublicationRunModel {
  return {
    id: e.id,
    userId: e.userId,
    issueDate: e.issueDate,
    status: e.status,
    stage: e.stage,
    checkpoint: e.checkpoint ?? {},
    attemptCount: e.attemptCount,
    retryable: e.retryable,
    errorKind: e.errorKind,
    errorMessage: e.errorMessage,
    nextAttemptAt: e.nextAttemptAt,
    leaseExpiresAt: e.leaseExpiresAt,
    lateAt: e.lateAt,
    issueId: e.issueId,
    startedAt: e.startedAt,
    completedAt: e.completedAt,
    updatedAt: e.updatedAt,
  };
}
