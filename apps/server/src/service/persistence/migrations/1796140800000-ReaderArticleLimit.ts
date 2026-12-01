import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ReaderArticleLimit1796140800000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "reader_preference"
      ADD "article_limit" smallint,
      ADD CONSTRAINT "CHK_reader_preference_article_limit" CHECK ("article_limit" BETWEEN 10 AND 15)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "reader_preference"
      DROP CONSTRAINT "CHK_reader_preference_article_limit", DROP COLUMN "article_limit"`);
  }
}
