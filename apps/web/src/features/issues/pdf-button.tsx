import { useMutation } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { downloadIssuePdf } from '@papermorning/api-client';

export function PdfButton({
  issueId,
  issueDate,
  compact = false,
}: {
  issueId: string;
  issueDate: string;
  compact?: boolean;
}) {
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const mutation = useMutation({
    mutationFn: async ({ id, date, signal }: { id: string; date: string; signal: AbortSignal }) => {
      const pdf = await downloadIssuePdf(id, { signal });
      if (
        !(pdf instanceof Blob) ||
        pdf.type.split(';', 1)[0] !== 'application/pdf' ||
        pdf.size === 0
      ) {
        throw new Error('Geçersiz PDF yanıtı.');
      }
      if (signal.aborted) return;
      const url = URL.createObjectURL(pdf);
      const link = document.createElement('a');
      link.href = url;
      link.download = `PaperMorning-${date}.pdf`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    },
  });

  function download() {
    const controller = new AbortController();
    running.current = controller;
    mutation.mutate({ id: issueId, date: issueDate, signal: controller.signal });
  }

  return (
    <div className="pdf-action">
      <button
        className="button secondary"
        disabled={mutation.isPending}
        type="button"
        onClick={download}
        aria-label={compact ? 'Baskı PDF’ini indir' : undefined}
      >
        <Download aria-hidden="true" />
        {mutation.isPending ? 'İndiriliyor…' : compact ? 'PDF indir' : 'Baskı PDF’ini indir'}
      </button>
      {mutation.isError && (
        <p role="alert" className="inline-error">
          PDF indirilemedi. Yeniden deneyin.
        </p>
      )}
    </div>
  );
}
