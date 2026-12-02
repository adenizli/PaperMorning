/**
 * The single hand-written request function every generated call goes through (Orval mutator).
 * Same-origin requests to the paths of the contract (`/api/...`) with the browser's HttpOnly
 * session cookie; the web app never reads or stores a token. Resolves to the parsed body (JSON,
 * or a Blob for the PDF download, undefined for 204); any non-2xx response throws ApiError with
 * the status and the parsed error body (ErrorResponse in the contract).
 */
export class ApiError<TBody = unknown> extends Error {
  constructor(
    readonly status: number,
    readonly body: TBody,
  ) {
    super(`HTTP ${status}`);
    this.name = 'ApiError';
  }
}

/** Error type of the generated hooks and functions (Orval convention). */
export type ErrorType<TBody> = ApiError<TBody>;

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('application/json')) return response.json();
  if (type.includes('application/pdf')) return response.blob();
  const text = await response.text();
  return text === '' ? undefined : text;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    mode: 'same-origin',
    cache: 'no-store',
  });
  const body = await readBody(response);
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}
