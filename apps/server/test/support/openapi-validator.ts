import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'fs';
import { join } from 'path';

/** The committed, canonical contract (repository root). */
export const CONTRACT_PATH = join(__dirname, '..', '..', '..', '..', 'contracts', 'openapi.json');

type Json = Record<string, unknown>;
type Doc = {
  paths: Record<string, Record<string, { responses: Record<string, Json> }>>;
  components: { schemas: Record<string, Json> };
};

export function loadContract(): Doc {
  return JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as Doc;
}

/**
 * Strict copy of a schema tree: every object schema with declared properties rejects
 * undeclared ones (so a response field missing from the contract fails), and local references
 * point into the registered contract.
 */
function strict(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strict);
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node as Json)) {
    out[key] =
      key === '$ref' && typeof value === 'string'
        ? value.replace(/^#\/components\//, 'contract#/components/')
        : strict(value);
  }
  if (out.properties && out.additionalProperties === undefined) out.additionalProperties = false;
  return out;
}

/** JSON Schema validators for contract schemas and operation responses (Ajv, OpenAPI 3.0). */
export function contractValidator(doc: Doc = loadContract()) {
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addFormat('password', true);
  ajv.addFormat('binary', true);
  ajv.addSchema({ $id: 'contract', components: strict(doc.components) });
  const check = (validate: ValidateFunction, value: unknown): string[] =>
    validate(value)
      ? []
      : (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`.trim());
  return {
    /** Errors of `value` against components.schemas[name] ([] = valid). */
    schema(name: string, value: unknown): string[] {
      const validate = ajv.getSchema(`contract#/components/schemas/${name}`);
      if (!validate) throw new Error(`No schema ${name}`);
      return check(validate, value);
    },
    /** Errors of a JSON response body against the operation's documented response. */
    response(method: string, path: string, status: number, body: unknown): string[] {
      const operation = doc.paths[path]?.[method.toLowerCase()];
      if (!operation) throw new Error(`Undocumented operation ${method} ${path}`);
      const response = operation.responses[String(status)] as
        { content?: Record<string, { schema: unknown }> } | undefined;
      if (!response) throw new Error(`Undocumented status ${status} for ${method} ${path}`);
      const schema = response.content?.['application/json']?.schema;
      if (!schema) throw new Error(`No JSON schema for ${status} ${method} ${path}`);
      return check(ajv.compile(strict(schema) as Json), body);
    },
  };
}
