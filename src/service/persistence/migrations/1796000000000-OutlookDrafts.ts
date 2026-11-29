import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Persistent Ufuk Raporu drafts (validator revision citation-1.r2). Additive only: one new table
 * referencing `outlook_generation`. No existing generation, attempt count, issue, PDF, article
 * variant or checkpoint is touched; earlier rejected provider outputs were never stored and are
 * not reconstructed.
 */
export class OutlookDrafts1796000000000 implements MigrationInterface {
  name = 'OutlookDrafts1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "outlook_draft" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "generation_id" uuid NOT NULL, "fingerprint" character(64) NOT NULL, "revision" integer NOT NULL, "parent_revision" integer, "attempt" integer NOT NULL, "attempt_id" uuid NOT NULL, "kind" character varying(16) NOT NULL, "status" character varying(16) NOT NULL, "prompt_version" character varying(32) NOT NULL, "schema_version" integer NOT NULL, "validation_version" character varying(32), "validator_revision" character varying(32), "response" jsonb, "response_bytes" integer NOT NULL DEFAULT '0', "patch" jsonb, "diagnostics" jsonb, "usage" jsonb, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "validated_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_1de67a9baed88eb2b8c448575ee" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_outlook_draft_revision" ON "outlook_draft" ("generation_id", "revision") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_outlook_draft_created_at" ON "outlook_draft" ("created_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "outlook_draft" ADD CONSTRAINT "FK_6dd1d3acb3dfddd94828d3515de" FOREIGN KEY ("generation_id") REFERENCES "outlook_generation"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "outlook_draft" DROP CONSTRAINT "FK_6dd1d3acb3dfddd94828d3515de"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_outlook_draft_created_at"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_outlook_draft_revision"`);
    await queryRunner.query(`DROP TABLE "outlook_draft"`);
  }
}
