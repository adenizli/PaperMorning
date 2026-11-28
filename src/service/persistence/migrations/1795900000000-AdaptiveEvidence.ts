import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adaptive evidence (article-v6). Additive only: three new cache tables and a wider
 * `article_variant.coverage` column for the new ABSTRACT_AND_EXCERPTS value. No existing row,
 * issue, PDF, analysis, delivery or checkpoint is touched.
 * - `paper_document`: retrieval outcome per paper version (hash, source, license, failures with
 *   a retry time). Downloaded bytes are not stored.
 * - `document_extraction`: locally extracted text per (document hash, extraction version).
 * - `evidence_selection`: selected excerpts per evidence fingerprint (provenance of articles).
 */
export class AdaptiveEvidence1795900000000 implements MigrationInterface {
  name = 'AdaptiveEvidence1795900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "paper_document" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "paper_version_id" uuid NOT NULL, "status" character varying(16) NOT NULL, "source_kind" character varying(16), "source_url" text, "final_url" text, "license" character varying(64), "content_type" character varying(8), "sha256" character(64), "size_bytes" integer, "error_kind" character varying(32), "error_message" text, "attempt_count" integer NOT NULL DEFAULT '0', "retry_after" TIMESTAMP WITH TIME ZONE, "fetched_at" TIMESTAMP WITH TIME ZONE, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_5e661cbd7fbde0ca82766cb839d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_paper_document_version" ON "paper_document" ("paper_version_id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "document_extraction" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "sha256" character(64) NOT NULL, "extraction_version" character varying(32) NOT NULL, "page_count" integer NOT NULL, "char_count" integer NOT NULL, "truncated" boolean NOT NULL DEFAULT false, "blocks" jsonb NOT NULL, "last_used_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_aa1e5b0aa0f77d95b0057713948" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_document_extraction" ON "document_extraction" ("sha256", "extraction_version") `,
    );
    await queryRunner.query(
      `CREATE TABLE "evidence_selection" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "fingerprint" character(64) NOT NULL, "paper_version_id" uuid NOT NULL, "sha256" character(64) NOT NULL, "extraction_version" character varying(32) NOT NULL, "selection_version" character varying(32) NOT NULL, "request" jsonb NOT NULL, "excerpts" jsonb NOT NULL, "token_estimate" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_7ef8373f031d8abd35925a367bc" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_evidence_selection_fingerprint" ON "evidence_selection" ("fingerprint") `,
    );
    await queryRunner.query(
      `ALTER TABLE "article_variant" ALTER COLUMN "coverage" TYPE character varying(32)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The wider article_variant.coverage column stays: narrowing it would have to rewrite the
    // coverage of articles written with excerpts, i.e. falsify their provenance.
    await queryRunner.query(`DROP INDEX "public"."UQ_evidence_selection_fingerprint"`);
    await queryRunner.query(`DROP TABLE "evidence_selection"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_document_extraction"`);
    await queryRunner.query(`DROP TABLE "document_extraction"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_paper_document_version"`);
    await queryRunner.query(`DROP TABLE "paper_document"`);
  }
}
