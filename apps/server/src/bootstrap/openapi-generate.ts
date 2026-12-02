import 'reflect-metadata';
import { Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import { ThrottlerModule } from '@nestjs/throttler';
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { AuthController } from '../core/auth/auth.controller';
import { AuthService } from '../core/auth/auth.service';
import { HealthController } from '../core/health/health.controller';
import { AccountController } from '../domain/account/controller/account.controller';
import { PreferenceController } from '../domain/account/controller/preference.controller';
import { AccountService } from '../domain/account/service/account.service';
import { PreferenceService } from '../domain/account/service/preference.service';
import { FeedbackController } from '../domain/publication/controller/feedback.controller';
import { PublicationController } from '../domain/publication/controller/publication.controller';
import { StudioController } from '../domain/publication/controller/studio.controller';
import { IssueService } from '../domain/publication/service/issue.service';
import { PublicationService } from '../domain/publication/service/publication.service';
import { StudioService } from '../domain/publication/service/studio.service';
import { DatabaseHealthService } from '../service/persistence/database-health.service';
import { createOpenApiDocument, serializeOpenApi } from './openapi';

/**
 * Deterministic contract generation without a database, configuration, credentials, scheduler or
 * network: the real controllers (decorators and DTOs) with inert stand-ins for the services they
 * inject; nothing is ever called. Every HTTP controller of the application must be listed here
 * (checked by test/unit/http/openapi-contract.spec.ts against the source tree, and by the e2e
 * contract test against the running application's document).
 */
export const CONTRACT_CONTROLLERS: Type[] = [
  AuthController,
  HealthController,
  AccountController,
  PreferenceController,
  PublicationController,
  FeedbackController,
  StudioController,
];
const INJECTED: Type[] = [
  AuthService,
  AccountService,
  PreferenceService,
  IssueService,
  PublicationService,
  StudioService,
  DatabaseHealthService,
];

@Module({
  // In-memory and inert: only so the controllers' route guards can be constructed.
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }])],
  controllers: CONTRACT_CONTROLLERS,
  providers: INJECTED.map((provide) => ({ provide, useValue: {} })),
})
class OpenApiContractModule {}

export async function generateOpenApiDocument(): Promise<OpenAPIObject> {
  const app = await NestFactory.create(OpenApiContractModule, {
    logger: false,
    abortOnError: false,
  });
  app.setGlobalPrefix('api'); // as configureApp does
  try {
    return createOpenApiDocument(app);
  } finally {
    await app.close();
  }
}

/**
 * `openapi-generate --out <file>` writes the contract; `--check <file>` exits 1 when the file
 * differs from what the code generates (CI drift check).
 */
async function main(argv: string[]): Promise<number> {
  const [mode, file] = argv;
  if ((mode !== '--out' && mode !== '--check') || !file) {
    process.stderr.write('usage: openapi-generate (--out | --check) <openapi.json>\n');
    return 2;
  }
  const target = resolve(file);
  const text = serializeOpenApi(await generateOpenApiDocument());
  if (mode === '--out') {
    writeFileSync(target, text);
    process.stdout.write(`${target}\n`);
    return 0;
  }
  let committed = '';
  try {
    committed = readFileSync(target, 'utf8');
  } catch {
    // missing file: drift
  }
  if (committed === text) {
    process.stdout.write(`${target} is up to date\n`);
    return 0;
  }
  process.stderr.write(
    `${target} differs from the contract generated from the controllers: run npm run openapi:generate and commit the result\n`,
  );
  return 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${(error as Error).stack ?? String(error)}\n`);
      process.exit(1);
    },
  );
}
