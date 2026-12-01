import { createHash } from 'crypto';
import type { IssueContentModel } from '../../src/domain/publication/model/issue-content.model';
import type { DocumentFetcher, FetchedDocument } from '../../src/service/document/document.types';
import {
  FileStorage,
  FileStorageError,
  StoredFileInfo,
} from '../../src/service/file-storage/file-storage';
import type {
  MailMessage,
  MailSendResult,
  MailTransport,
} from '../../src/service/mail/mail-transport';
import type { PdfRenderer } from '../../src/service/pdf/pdf-renderer';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** Produces a small but structurally complete PDF whose body embeds the snapshot hash. */
export class FakePdfRenderer implements PdfRenderer {
  readonly rendered: IssueContentModel[] = [];
  failNext = 0;
  /** Scripted outcomes of the next renders, in order: an Error fails that render, null succeeds. */
  outcomes: (Error | null)[] = [];
  /** Extra padding bytes, to produce authentic but large PDFs. */
  padBytes = 0;

  render(content: IssueContentModel): Promise<Buffer> {
    this.rendered.push(structuredClone(content));
    const scripted = this.outcomes.shift();
    if (scripted) return Promise.reject(scripted);
    if (this.failNext > 0) {
      this.failNext--;
      return Promise.reject(new Error('simulated renderer crash'));
    }
    const body = `%PDF-1.4\n% PaperMorning test ${content.issueDate} ${sha(Buffer.from(JSON.stringify(content)))}\n${'%'.repeat(this.padBytes)}\n%%EOF\n`;
    return Promise.resolve(Buffer.from(body, 'latin1'));
  }
}

export class InMemoryFileStorage implements FileStorage {
  readonly files = new Map<string, Buffer>();

  write(key: string, bytes: Buffer): Promise<StoredFileInfo> {
    this.files.set(key, Buffer.from(bytes));
    return Promise.resolve({ key, sizeBytes: bytes.length, sha256: sha(bytes) });
  }
  read(key: string): Promise<Buffer> {
    const file = this.files.get(key);
    return file
      ? Promise.resolve(Buffer.from(file))
      : Promise.reject(new FileStorageError(`missing ${key}`, 'NOT_FOUND'));
  }
  exists(key: string): Promise<boolean> {
    return Promise.resolve(this.files.has(key));
  }
}

export class FakeMailTransport implements MailTransport {
  readonly sent: MailMessage[] = [];
  enabled = true;
  results: MailSendResult[] = [];
  delayMs = 0;

  isEnabled(): boolean {
    return this.enabled;
  }
  async send(message: MailMessage): Promise<MailSendResult> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    this.sent.push(message);
    return (
      this.results.shift() ?? { status: 'ACCEPTED', messageId: `<msg-${this.sent.length}@test>` }
    );
  }
}

/**
 * Stand-in for the SSRF-guarded downloader (DOCUMENT_FETCHER): serves fixed bytes per URL and
 * records every request, so tests can prove cache reuse (no second download) without network.
 */
export class FakeDocumentFetcher implements DocumentFetcher {
  readonly calls: string[] = [];

  constructor(
    public respond: (url: string) => { bytes: Buffer; contentType?: 'PDF' | 'HTML' } | Error,
  ) {}

  fetch(url: string): Promise<FetchedDocument> {
    this.calls.push(url);
    const answer = this.respond(url);
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve({
      url,
      finalUrl: url,
      contentType: answer.contentType ?? 'PDF',
      bytes: answer.bytes,
      sha256: createHash('sha256').update(answer.bytes).digest('hex'),
    });
  }
}
