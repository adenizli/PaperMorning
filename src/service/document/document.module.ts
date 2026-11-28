import { Module } from '@nestjs/common';
import { AppConfig } from '../../config/app.config';
import { DOCUMENT_FETCHER } from './document.types';
import { SafeDocumentFetcher } from './safe-fetcher';

/** Open-access document download (SSRF-guarded). Extraction is a pure function, not a provider. */
@Module({
  providers: [
    {
      provide: DOCUMENT_FETCHER,
      inject: [AppConfig],
      useFactory: (config: AppConfig) =>
        new SafeDocumentFetcher({
          maxBytes: config.evidence.maxDocumentBytes,
          timeoutMs: config.evidence.fetchTimeoutMs,
          maxRedirects: config.evidence.maxRedirects,
        }),
    },
  ],
  exports: [DOCUMENT_FETCHER],
})
export class DocumentModule {}
