/**
 * A minimal, valid, deterministic PDF with real text (standard Helvetica fonts, WinAnsi). Used by
 * `evidence:smoke` (proves the production image can parse PDFs, without any network) and by the
 * test fixtures. Not a general PDF writer: Latin-1 text only, one column, no images.
 */
export interface SyntheticLine {
  text: string;
  size?: number;
  bold?: boolean;
  /** Extra vertical space before the line (paragraph break), in points. */
  gap?: number;
}

export function buildSyntheticPdf(pages: SyntheticLine[][]): Buffer {
  const escape = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '', // page tree, filled in below
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  const kids: number[] = [];
  for (const lines of pages) {
    let y = 760;
    let stream = '';
    for (const line of lines) {
      const size = line.size ?? 10;
      y -= line.gap ?? 0;
      stream += `BT /${line.bold ? 'F2' : 'F1'} ${size} Tf 72 ${y.toFixed(1)} Td (${escape(line.text)}) Tj ET\n`;
      y -= size * 1.3;
    }
    objects.push(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`,
    );
    const contents = objects.length;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contents} 0 R >>`,
    );
    kids.push(objects.length);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A small two-page "paper" with Methods, Results, Discussion and Limitations. */
export function syntheticPaperPdf(): Buffer {
  const h = (text: string): SyntheticLine => ({ text, size: 12, bold: true, gap: 8 });
  return buildSyntheticPdf([
    [
      { text: 'Scalable Robot Learning with Shared Policies', size: 16, bold: true },
      { text: 'A. Researcher, B. Scientist' },
      h('1 Introduction'),
      { text: 'Robotic manipulation policies are expensive to train. We study whether a shared' },
      { text: 'policy can reduce training compute without losing task success.' },
      h('2 Methods'),
      { text: 'We train one transformer policy on 12 manipulation tasks in simulation. Each task' },
      { text: 'uses 470,000 simulated trials; the baseline trains one policy per task with the' },
      { text: 'same budget. Success is measured as the fraction of completed episodes.' },
    ],
    [
      h('3 Results'),
      { text: 'Compared with the per-task baseline, the shared policy reduces training compute' },
      { text: 'by 35% while matching success rates within 2 percentage points on 11 of 12 tasks.' },
      { text: 'On the remaining task, the insertion task, success drops from 81% to 64%.', gap: 6 },
      h('4 Discussion'),
      { text: 'The savings come from shared visual features. Transfer to physical robots was not' },
      { text: 'tested and remains future work.' },
      h('5 Limitations'),
      { text: 'All experiments are in simulation with a single robot arm model.' },
      h('References'),
      { text: '[1] A. Author. Some prior work. 2024.' },
    ],
  ]);
}
