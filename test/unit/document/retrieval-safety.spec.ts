import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import {
  assertFetchableUrl,
  DEFAULT_URL_POLICY,
  isPublicAddress,
  UrlPolicy,
} from '../../../src/service/document/address-policy';
import { DocumentFetchError } from '../../../src/service/document/document.types';
import { SafeDocumentFetcher } from '../../../src/service/document/safe-fetcher';
import { syntheticPaperPdf } from '../../../src/service/document/synthetic-pdf';

const LIMITS = { maxBytes: 64 * 1024, timeoutMs: 2_000, maxRedirects: 2 };

async function kind(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'OK';
  } catch (error) {
    if (error instanceof DocumentFetchError) return error.kind;
    throw error;
  }
}

describe('SSRF policy (no network: refused before any connection)', () => {
  it.each([
    ['127.0.0.1', false],
    ['10.0.0.8', false],
    ['172.20.1.1', false],
    ['192.168.1.10', false],
    ['169.254.169.254', false], // cloud metadata
    ['100.64.0.1', false],
    ['0.0.0.0', false],
    ['224.0.0.1', false],
    ['::1', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:7f00:1', false],
    ['64:ff9b::a00:1', false],
    ['8.8.8.8', true],
    ['151.101.1.1', true],
    ['2606:4700::1111', true],
    ['not-an-ip', false],
  ])('%s is public: %s', (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it.each([
    'http://arxiv.org/pdf/2611.00001',
    'file:///etc/passwd',
    'ftp://arxiv.org/x.pdf',
    'https://localhost/x.pdf',
    'https://papers.local/x.pdf',
    'https://user:secret@arxiv.org/x.pdf',
    'https://arxiv.org:8443/x.pdf',
    'https://127.0.0.1/x.pdf',
    'https://[::1]/x.pdf',
    'https://[::ffff:127.0.0.1]/x.pdf',
    'https://169.254.169.254/latest/meta-data',
    `https://arxiv.org/${'a'.repeat(2100)}`,
    'not a url',
  ])('refuses %s', (url) => {
    expect(() => assertFetchableUrl(url)).toThrow(DocumentFetchError);
  });

  it('accepts a public https URL', () => {
    expect(assertFetchableUrl('https://export.arxiv.org/pdf/2611.00001v1').host).toBe(
      'export.arxiv.org',
    );
  });

  it('checks the address the socket would connect to (DNS answers are vetted)', async () => {
    const rebinding = ((
      _host: string,
      _options: unknown,
      callback: (e: null, a: { address: string; family: number }[]) => void,
    ) => callback(null, [{ address: '10.1.2.3', family: 4 }])) as never;
    const fetcher = new SafeDocumentFetcher(LIMITS, DEFAULT_URL_POLICY, rebinding);
    await expect(kind(fetcher.fetch('https://papers.example/x.pdf'))).resolves.toBe('BLOCKED');
  });
});

describe('SafeDocumentFetcher limits (local throwaway server)', () => {
  let server: Server;
  let base: string;
  let policy: UrlPolicy;
  const pdf = syntheticPaperPdf();
  const routes: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {
    '/paper.pdf': (_, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': pdf.length });
      res.end(pdf);
    },
    '/octet.pdf': (_, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(pdf);
    },
    '/paper.html': (_, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body><h2>Methods</h2><p>Text.</p></body></html>');
    },
    '/fake.pdf': (_, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      res.end('<html>login required</html>');
    },
    '/text': (_, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('plain');
    },
    '/gzip': (_, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-encoding': 'gzip' });
      res.end(Buffer.alloc(10));
    },
    '/declared-huge': (_, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': 10_000_000 });
      res.end();
    },
    '/streamed-huge': (_, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf' }); // chunked, no length
      const chunk = Buffer.alloc(16 * 1024, 0x25);
      for (let i = 0; i < 10; i++) res.write(chunk);
      res.end();
    },
    '/slow': () => undefined, // never answers
    '/missing': (_, res) => {
      res.writeHead(404);
      res.end();
    },
    '/to-metadata': (_, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
      res.end();
    },
    '/to-https-private': (_, res) => {
      res.writeHead(302, { location: 'https://10.0.0.1/x.pdf' });
      res.end();
    },
    '/loop': (_, res) => {
      res.writeHead(302, { location: '/loop' });
      res.end();
    },
    '/hop': (_, res) => {
      res.writeHead(301, { location: '/paper.pdf' });
      res.end();
    },
  };

  beforeAll(async () => {
    server = createServer((req, res) => (routes[req.url ?? ''] ?? routes['/missing'])(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    // Test-only policy: plain http to exactly this loopback server; everything else refused.
    policy = { protocols: ['http:'], ports: [port], isAllowedAddress: (a) => a === '127.0.0.1' };
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const fetcher = () => new SafeDocumentFetcher(LIMITS, policy);

  it('downloads a PDF and fingerprints it', async () => {
    const doc = await fetcher().fetch(`${base}/paper.pdf`);
    expect(doc).toMatchObject({ contentType: 'PDF', finalUrl: `${base}/paper.pdf` });
    expect(doc.bytes.equals(pdf)).toBe(true);
    expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('accepts octet-stream only when the bytes are a PDF, and HTML pages', async () => {
    await expect(fetcher().fetch(`${base}/octet.pdf`)).resolves.toMatchObject({
      contentType: 'PDF',
    });
    await expect(fetcher().fetch(`${base}/paper.html`)).resolves.toMatchObject({
      contentType: 'HTML',
    });
  });

  it('follows a vetted redirect within the limit', async () => {
    await expect(fetcher().fetch(`${base}/hop`)).resolves.toMatchObject({
      url: `${base}/hop`,
      finalUrl: `${base}/paper.pdf`,
    });
  });

  it.each([
    ['/fake.pdf', 'CONTENT_TYPE'],
    ['/text', 'CONTENT_TYPE'],
    ['/gzip', 'CONTENT_TYPE'],
    ['/declared-huge', 'TOO_LARGE'],
    ['/streamed-huge', 'TOO_LARGE'],
    ['/missing', 'HTTP'],
    ['/to-metadata', 'BLOCKED'],
    ['/to-https-private', 'BLOCKED'],
    ['/loop', 'REDIRECTS'],
  ])('%s -> %s', async (path, expected) => {
    await expect(kind(fetcher().fetch(`${base}${path}`))).resolves.toBe(expected);
  });

  it('gives up at the overall deadline', async () => {
    const slow = new SafeDocumentFetcher({ ...LIMITS, timeoutMs: 300 }, policy);
    await expect(kind(slow.fetch(`${base}/slow`))).resolves.toBe('TIMEOUT');
  });
});
