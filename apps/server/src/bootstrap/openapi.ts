import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { BEARER_SCHEME, ErrorResponseDto, SESSION_COOKIE_SCHEME } from '../common/http/openapi';

/**
 * The HTTP API contract. contracts/openapi.json (committed) is generated from the controllers and
 * DTOs by `npm run openapi:generate` (bootstrap/openapi-generate.ts, no database or credentials);
 * CI rejects drift. Bump the version when the contract changes incompatibly.
 */
export const API_CONTRACT_VERSION = '1.0.0';
/** The session cookie name the contract documents (AUTH_COOKIE_NAME default). */
export const DEFAULT_SESSION_COOKIE = 'pm_session';
export const API_DOCS_PATH = 'api/docs';
export const API_JSON_PATH = 'api/openapi.json';

const TAGS: [string, string][] = [
  ['auth', 'Registration, login and logout'],
  ['health', 'Liveness'],
  ['account', 'The authenticated reader'],
  ['preferences', "The reader's settings and topics"],
  ['issues', "The reader's published issues and their PDFs"],
  ['feedback', 'Votes on articles and the Ufuk Raporu'],
];

function documentConfig(cookieName: string) {
  const builder = new DocumentBuilder()
    .setTitle('PaperMorning API')
    .setDescription(
      'Personal science newspaper. Browsers authenticate with the HttpOnly session cookie set by ' +
        'login (same-origin requests; state-changing requests must be same-origin). The desktop ' +
        'client sends `X-PaperMorning-Client: desktop` at login and then `Authorization: Bearer`. ' +
        'Issue contents are frozen snapshots (schema versions 1-4) shared with the PDF.',
    )
    .setVersion(API_CONTRACT_VERSION)
    .addCookieAuth(
      cookieName,
      { type: 'apiKey', in: 'cookie', name: cookieName, description: 'HttpOnly session cookie.' },
      SESSION_COOKIE_SCHEME,
    )
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Desktop client.' },
      BEARER_SCHEME,
    );
  for (const [name, description] of TAGS) builder.addTag(name, description);
  return builder.build();
}

/** Sorted paths and schemas: the same document whatever the module registration order. */
function canonical(document: OpenAPIObject): OpenAPIObject {
  const sorted = <T>(record: Record<string, T> | undefined) =>
    record &&
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    ...document,
    paths: sorted(document.paths)!,
    components: { ...document.components, schemas: sorted(document.components?.schemas) },
  };
}

/** The contract of an application whose routes are registered (global prefix already set). */
export function createOpenApiDocument(
  app: INestApplication,
  cookieName = DEFAULT_SESSION_COOKIE,
): OpenAPIObject {
  return canonical(
    SwaggerModule.createDocument(app, documentConfig(cookieName), {
      extraModels: [ErrorResponseDto],
    }),
  );
}

/** The committed file's exact text (stable formatting, trailing newline). */
export function serializeOpenApi(document: OpenAPIObject): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * Swagger UI at /api/docs and the JSON at /api/openapi.json (API_DOCS_ENABLED; off by default in
 * production). Served outside the auth guard; the document contains no secrets.
 */
export function setupApiDocs(app: INestApplication, cookieName: string): void {
  SwaggerModule.setup(API_DOCS_PATH, app, () => createOpenApiDocument(app, cookieName), {
    jsonDocumentUrl: API_JSON_PATH,
    raw: ['json'],
    customSiteTitle: 'PaperMorning API',
    swaggerOptions: { withCredentials: true, persistAuthorization: false },
  });
}
