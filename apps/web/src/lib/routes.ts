export const researchAnchor = 'arastirma-gundemi';

export function isIssueId(value: string | undefined): value is string {
  return typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

export const issuePath = (id: string) => `/issues/${encodeURIComponent(id)}`;
export const articlePath = (id: string, key: string) =>
  `${issuePath(id)}/articles/${encodeURIComponent(key)}`;
export const outlookPath = (id: string) => `${issuePath(id)}/outlook`;

export function intendedPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || /^\/[/\\]/.test(value)) return '/';
  if (
    value.includes('\\') ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    return '/';
  try {
    const base = 'https://papermorning.invalid';
    const url = new URL(value, base);
    if (url.origin !== base) return '/';
    if (
      !/^\/(?:archive\/?|settings\/?|sunum\/akis\/?|issues\/[^/]+(?:\/(?:articles\/[^/]+|outlook))?\/?)?$/i.test(
        url.pathname,
      )
    ) {
      return '/';
    }
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

export function safeSourceUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
