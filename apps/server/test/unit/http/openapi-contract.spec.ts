import SwaggerParser from '@apidevtools/swagger-parser';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { serializeOpenApi } from '../../../src/bootstrap/openapi';
import {
  CONTRACT_CONTROLLERS,
  generateOpenApiDocument,
} from '../../../src/bootstrap/openapi-generate';
import type { IssueContentModel } from '../../../src/domain/publication/model/issue-content.model';
import { issueContentFixture } from '../../fixtures/issue-content.fixture';
import { firstIssueLike, multiPaperV2, singlePaperV2 } from '../../fixtures/print-fixtures';
import { releaseEdition } from '../../fixtures/release-editions';
import { renderRegressionSnapshot } from '../../fixtures/render-regression.fixture';
import { CONTRACT_PATH, contractValidator, loadContract } from '../../support/openapi-validator';

jest.setTimeout(60_000);

type Operation = {
  operationId?: string;
  summary?: string;
  tags?: string[];
  security?: Record<string, string[]>[];
  responses: Record<string, { content?: Record<string, { schema?: unknown }> }>;
};
const METHODS = ['get', 'put', 'post', 'delete', 'patch'];
const PUBLIC = ['registerUser', 'login', 'logout', 'getHealth'];

function operations(doc = loadContract()): [string, string, Operation][] {
  return Object.entries(doc.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => METHODS.includes(method))
      .map(
        ([method, op]) => [method, path, op as unknown as Operation] as [string, string, Operation],
      ),
  );
}

describe('OpenAPI contract (contracts/openapi.json)', () => {
  it('is exactly what the controllers generate (no drift)', async () => {
    const generated = serializeOpenApi(await generateOpenApiDocument());
    expect(readFileSync(CONTRACT_PATH, 'utf8')).toBe(generated);
  });

  it('is a valid OpenAPI 3.0 document whose references all resolve', async () => {
    const doc = JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as object;
    await expect(SwaggerParser.validate(structuredClone(doc) as never)).resolves.toBeDefined();
  });

  it('documents every operation completely, with stable unique operation ids', () => {
    const ops = operations();
    expect(ops.map(([m, p, o]) => `${m.toUpperCase()} ${p} ${o.operationId}`).sort()).toEqual([
      'GET /api/health getHealth',
      'GET /api/issues listIssues',
      'GET /api/issues/first getFirstIssueStatus',
      'GET /api/issues/{id} getIssue',
      'GET /api/issues/{id}/pdf downloadIssuePdf',
      'GET /api/me getMe',
      'GET /api/preferences getPreferences',
      'GET /api/preferences/catalog getTopicCatalog',
      'GET /api/presentation/run getStudioRun',
      'POST /api/auth/login login',
      'POST /api/auth/logout logout',
      'POST /api/auth/register registerUser',
      'POST /api/issues/first startFirstIssue',
      'PUT /api/issues/{id}/feedback/{contentKey} voteOnContent',
      'PUT /api/preferences replacePreferences',
    ]);
    for (const [method, path, op] of ops) {
      const where = `${method} ${path}`;
      expect({ where, id: /^[a-z][A-Za-z]+$/.test(op.operationId ?? '') }).toEqual({
        where,
        id: true,
      });
      expect({ where, summary: Boolean(op.summary), tags: op.tags?.length }).toEqual({
        where,
        summary: true,
        tags: 1,
      });
      const success = Object.keys(op.responses).filter((s) => /^2\d\d$/.test(s));
      expect({ where, success: success.length }).toEqual({ where, success: 1 });
      for (const [status, response] of Object.entries(op.responses)) {
        if (status === '204') {
          expect(response.content).toBeUndefined();
          continue;
        }
        const types = Object.keys(response.content ?? {});
        expect({ where, status, types: types.length > 0 }).toEqual({ where, status, types: true });
        for (const type of types) {
          expect({ where, status, schema: Boolean(response.content![type].schema) }).toEqual({
            where,
            status,
            schema: true,
          });
        }
        if (/^[45]/.test(status) && status !== '503') {
          expect(response.content!['application/json'].schema).toEqual({
            $ref: '#/components/schemas/ErrorResponse',
          });
        }
      }
      const secured = PUBLIC.includes(op.operationId!)
        ? undefined
        : [{ sessionCookie: [] }, { bearerToken: [] }];
      expect({ where, security: op.security }).toEqual({ where, security: secured });
      if (secured) expect(Object.keys(op.responses)).toContain('401');
    }
    expect(new Set(ops.map(([, , o]) => o.operationId)).size).toBe(ops.length);
  });

  it('declares every schema property (no free-form or empty schemas)', () => {
    const { components } = loadContract();
    const problems: string[] = [];
    const check = (where: string, schema: Record<string, unknown>) => {
      const typed =
        schema.type !== undefined ||
        schema.$ref !== undefined ||
        schema.allOf !== undefined ||
        schema.oneOf !== undefined ||
        schema.enum !== undefined;
      if (!typed) problems.push(`${where}: no type`);
      if (schema.type === 'array' && !schema.items) problems.push(`${where}: array without items`);
      if (schema.type === 'object' && !schema.properties && !schema.additionalProperties) {
        problems.push(`${where}: object without properties`);
      }
    };
    for (const [name, schema] of Object.entries(components.schemas)) {
      check(name, schema);
      const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      for (const [prop, value] of Object.entries(props)) check(`${name}.${prop}`, value);
    }
    expect(problems).toEqual([]);
  });

  it('covers every HTTP controller in the source tree', () => {
    const src = join(__dirname, '..', '..', '..', 'src');
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
      });
    const declared = files(src).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/@Controller\([^)]*\)\s*export class (\w+)/g)].map(
        (m) => m[1],
      ),
    );
    expect(CONTRACT_CONTROLLERS.map((c) => c.name).sort()).toEqual(declared.sort());
  });

  it('contains no secrets or environment values', () => {
    const text = readFileSync(CONTRACT_PATH, 'utf8');
    for (const value of [
      process.env.JWT_SECRET,
      process.env.DATABASE_URL,
      process.env.ANTHROPIC_API_KEY,
      process.env.SMTP_PASSWORD,
    ].filter((v): v is string => Boolean(v))) {
      expect(text).not.toContain(value);
    }
    expect(text).not.toMatch(/sk-ant-|postgres:\/\/|BEGIN [A-Z ]*PRIVATE KEY/);
  });
});

describe('issue snapshots of every schema version match the contract (strict)', () => {
  const validator = contractValidator();
  const snapshots: [string, number, () => IssueContentModel][] = [
    ['v1 first issue', 1, firstIssueLike],
    ['v1 four papers', 1, () => issueContentFixture()],
    ['v2 single study', 2, singlePaperV2],
    ['v2 cross study', 2, () => multiPaperV2(4)],
    ['v3 release edition (3 papers)', 3, () => releaseEdition(3)],
    ['v3 release edition (6 papers)', 3, () => releaseEdition(6)],
    ['v4 production-shaped (excerpts)', 4, renderRegressionSnapshot],
  ];

  it.each(snapshots)('%s', (_, version, build) => {
    const content = JSON.parse(JSON.stringify(build())) as IssueContentModel;
    expect(content.schemaVersion).toBe(version);
    expect(validator.schema('IssueContent', content)).toEqual([]);
  });

  it('rejects what the contract does not describe', () => {
    const base = () =>
      JSON.parse(JSON.stringify(renderRegressionSnapshot())) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- mutated fixture
    const missing = base();
    delete missing.articles[0].headline;
    expect(validator.schema('IssueContent', missing)).not.toEqual([]);
    const undeclared = base();
    undeclared.articles[0].undeclaredField = 'x';
    expect(validator.schema('IssueContent', undeclared)).not.toEqual([]);
    const badEnum = base();
    badEnum.articles[2].format = 'QUARTER_PAGE';
    expect(validator.schema('IssueContent', badEnum)).not.toEqual([]);
    const badNull = base();
    badNull.articles[0].headline = null;
    expect(validator.schema('IssueContent', badNull)).not.toEqual([]);
  });
});
