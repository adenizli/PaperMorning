import { lookup as dnsLookup, LookupAddress } from 'dns';
import { request as httpRequest, IncomingMessage } from 'http';
import { request as httpsRequest } from 'https';
import type { LookupFunction } from 'net';
import { sha256Hex } from '../../common/text/fingerprint';
import { assertFetchableUrl, DEFAULT_URL_POLICY, UrlPolicy } from './address-policy';
import {
  DocumentContentType,
  DocumentFetcher,
  DocumentFetchError,
  FetchedDocument,
} from './document.types';

export interface FetchLimits {
  maxBytes: number;
  /** Whole download, redirects included. */
  timeoutMs: number;
  maxRedirects: number;
}

/** Generic, contact-free identification (no operator details are sent to third parties). */
const USER_AGENT = 'PaperMorning/1.0 (self-hosted research digest; open-access full text)';

const CONTENT_TYPES: Record<string, DocumentContentType> = {
  'application/pdf': 'PDF',
  'application/x-pdf': 'PDF',
  'text/html': 'HTML',
  'application/xhtml+xml': 'HTML',
};

/**
 * Downloads one open-access document under strict limits:
 * - https only (policy), no credentials, default port, at most `maxRedirects` redirects, each
 *   target vetted again;
 * - every connection goes through a DNS lookup that refuses non-public addresses, and the socket
 *   connects to exactly the vetted address (no rebinding window);
 * - identity encoding only (no decompression bombs), declared and streamed size capped, one
 *   overall deadline, PDF/HTML content types only (a PDF must start with "%PDF-");
 * - no cookies, no authorization headers, no operator contact data.
 */
export class SafeDocumentFetcher implements DocumentFetcher {
  constructor(
    private readonly limits: FetchLimits,
    private readonly policy: UrlPolicy = DEFAULT_URL_POLICY,
    private readonly resolve: typeof dnsLookup = dnsLookup,
  ) {}

  async fetch(url: string): Promise<FetchedDocument> {
    const deadline = Date.now() + this.limits.timeoutMs;
    let current = assertFetchableUrl(url, this.policy);
    for (let hop = 0; ; hop++) {
      const response = await this.get(current, deadline);
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (hop >= this.limits.maxRedirects) {
          throw new DocumentFetchError(
            'REDIRECTS',
            `More than ${this.limits.maxRedirects} redirects`,
          );
        }
        current = assertFetchableUrl(
          new URL(response.headers.location, current).toString(),
          this.policy,
        );
        continue;
      }
      if (status !== 200) {
        response.resume();
        throw new DocumentFetchError('HTTP', `HTTP ${status} from ${current.host}`, status);
      }
      return this.read(url, current, response, deadline);
    }
  }

  private get(url: URL, deadline: number): Promise<IncomingMessage> {
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      return Promise.reject(new DocumentFetchError('TIMEOUT', 'Download timed out'));
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req = send(
        url,
        {
          method: 'GET',
          agent: false,
          lookup: this.guardedLookup(),
          headers: {
            'user-agent': USER_AGENT,
            accept: 'application/pdf, text/html;q=0.5',
            'accept-encoding': 'identity',
          },
        },
        resolve,
      );
      const timer = setTimeout(
        () => req.destroy(new DocumentFetchError('TIMEOUT', 'Download timed out')),
        remaining,
      );
      req.on('close', () => clearTimeout(timer));
      req.on('error', (error) => {
        clearTimeout(timer);
        reject(
          error instanceof DocumentFetchError
            ? error
            : new DocumentFetchError('NETWORK', `Request to ${url.host} failed: ${error.message}`),
        );
      });
      req.end();
    });
  }

  /** DNS lookup that only ever hands the socket vetted public addresses. */
  private guardedLookup(): LookupFunction {
    return (hostname, options, callback) => {
      this.resolve(hostname, { all: true, verbatim: true }, (error, addresses) => {
        if (error) return callback(error, '', 0);
        const list = addresses;
        const blocked = list.find((a) => !this.policy.isAllowedAddress(a.address));
        if (list.length === 0 || blocked) {
          return callback(
            new DocumentFetchError(
              'BLOCKED',
              `${hostname} resolves to a non-public address${blocked ? ` (${blocked.address})` : ''}`,
            ),
            '',
            0,
          );
        }
        if ((options as { all?: boolean }).all) {
          return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
        }
        callback(null, list[0].address, list[0].family);
      });
    };
  }

  private read(
    requested: string,
    url: URL,
    response: IncomingMessage,
    deadline: number,
  ): Promise<FetchedDocument> {
    const encoding = (response.headers['content-encoding'] ?? 'identity').toLowerCase();
    const mime = (response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const declared = Number(response.headers['content-length'] ?? NaN);
    const fail = (error: DocumentFetchError) => {
      response.destroy();
      return Promise.reject(error);
    };
    if (encoding !== 'identity') {
      return fail(new DocumentFetchError('CONTENT_TYPE', `Encoded response (${encoding}) refused`));
    }
    let contentType: DocumentContentType | undefined = CONTENT_TYPES[mime];
    // Some repositories serve PDFs as octet-stream; the magic bytes decide below.
    if (!contentType && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream') {
      return fail(
        new DocumentFetchError('CONTENT_TYPE', `Content type ${mime || '(none)'} refused`),
      );
    }
    if (Number.isFinite(declared) && declared > this.limits.maxBytes) {
      return fail(
        new DocumentFetchError(
          'TOO_LARGE',
          `Document is ${declared} bytes (max ${this.limits.maxBytes})`,
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(
        () => response.destroy(new DocumentFetchError('TIMEOUT', 'Download timed out')),
        Math.max(0, deadline - Date.now()),
      );
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > this.limits.maxBytes) {
          response.destroy(
            new DocumentFetchError('TOO_LARGE', `Document exceeds ${this.limits.maxBytes} bytes`),
          );
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', (error) => {
        clearTimeout(timer);
        reject(
          error instanceof DocumentFetchError
            ? error
            : new DocumentFetchError('NETWORK', `Download failed: ${error.message}`),
        );
      });
      response.on('end', () => {
        clearTimeout(timer);
        const bytes = Buffer.concat(chunks);
        const isPdf = bytes.subarray(0, 1024).includes('%PDF-');
        if (contentType === 'PDF' || !contentType) {
          if (!isPdf) {
            return reject(new DocumentFetchError('CONTENT_TYPE', 'Body is not a PDF document'));
          }
          contentType = 'PDF';
        }
        resolve({
          url: requested,
          finalUrl: url.toString(),
          contentType,
          bytes,
          sha256: sha256Hex(bytes),
        });
      });
    });
  }
}
