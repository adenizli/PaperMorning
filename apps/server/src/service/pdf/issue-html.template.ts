import { ContentCoverage, PublicationStatus } from '../../common/enum/research.enum';
import { escapeHtml, safeHttpUrl } from '../../common/text/escape-html';
import type {
  IssueArticle,
  IssueContentModel,
} from '../../domain/publication/model/issue-content.model';
import { presentSource } from './source-presentation';
import type {
  DirectionKind,
  EvidenceStrength,
  OutlookClaim,
  OutlookMode,
  OutlookReportModel,
} from '../../domain/publication/model/outlook-report.model';

/**
 * The approved editorial design, with physical A4 slots for formatted editions.
 * issue-print-v6: source metadata has print limits (source-presentation.ts); a slot that cannot
 * fit at the readable floor is not an error any more: an overflowing half page is promoted to its
 * own page, and a full page (or the cover) continues onto further pages (see PrintLayout).
 */
export const ISSUE_TEMPLATE_VERSION = 'issue-print-v6';

/**
 * Deterministic fallbacks decided by the renderer from measurements (keys: article keys or
 * 'cover'). Empty = the normal layout (one A4 per full page, paired half pages).
 */
export interface PrintLayout {
  /** Half-page articles placed alone on a full-height page. */
  promoted: string[];
  /** Pages whose content flows onto as many pages as it needs (no fixed slot). */
  flowing: string[];
}

export interface RenderIssueOptions {
  /** QA preview of an existing snapshot: visibly marked, never a published issue. */
  preview?: { note: string };
  /** Renderer-decided fallbacks; omitted = normal layout. */
  layout?: PrintLayout;
}

const STATUS: Record<PublicationStatus, string> = {
  [PublicationStatus.PREPRINT]: 'Ön baskı — hakem değerlendirmesinden geçmemiş',
  [PublicationStatus.PEER_REVIEWED]: 'Hakemli yayın',
  [PublicationStatus.UNKNOWN]: 'Yayın durumu bilinmiyor',
};
const ROLE: Record<IssueArticle['role'], string> = {
  COVER: 'Kapak dosyası',
  FEATURE: 'Dosya',
  BRIEF: 'Kısa haber',
};
const MATURITY: Record<string, string> = {
  RESEARCH: 'Araştırma aşaması',
  EARLY_PROTOTYPE: 'Erken prototip',
  FIELD_TESTED: 'Sahada sınanmış',
};
const DIRECTION_KIND: Record<DirectionKind, string> = {
  OBSERVATION: 'Gözlem',
  HYPOTHESIS: 'Hipotez',
  PREDICTION: 'Öngörü',
};
const STRENGTH: Record<EvidenceStrength, string> = {
  STRONG: 'güçlü',
  MODERATE: 'orta',
  LIMITED: 'sınırlı',
};
const SECTION_FALLBACK: Record<string, string> = {
  problem: 'Problem',
  before: 'Önceki durum',
  new: 'Yenilik',
  evidence: 'Kanıt',
  limits: 'Sınırlar',
};

const e = escapeHtml;
const list = (items: string[], cls = '') =>
  items.length
    ? `<ul${cls ? ` class="${cls}"` : ''}>${items.map((i) => `<li>${e(i)}</li>`).join('')}</ul>`
    : '';
const cites = (keys: string[]) => `<span class="cite">[${keys.map(e).join(', ')}]</span>`;
/** Model text may contain line breaks: each non-empty line becomes its own paragraph. */
const paragraphs = (text: string) =>
  text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${e(p)}</p>`)
    .join('');

const CSS = `
@page { size: A4; margin: 16mm 16mm 18mm 16mm; }
:root {
  --ink: #202821; --muted: #526057; --rule: #c4c9bd; --paper-tint: #f8f6ef;
  --accent: #873d35; --green: #203d32; --sage: #e9ede3; --white: #fffdf6;
  --serif: 'Noto Serif', 'DejaVu Serif', Georgia, 'Times New Roman', serif;
  --sans: 'Noto Sans', 'DejaVu Sans', Helvetica, Arial, sans-serif;
}
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: var(--serif); font-size: 10pt;
  line-height: 1.45; color: var(--ink); margin: 0; overflow-wrap: break-word; }
.sans, .kicker, .label, .badge, .box-title, .issue-line, .cite, dt { font-family: var(--sans); }
/* pre-wrap: Chromium builds PDF bookmark titles from the laid-out heading text and drops the
   space at each line wrap ("drone uçuşunda" -> "droneuçuşunda") unless spaces are preserved. */
h1, h2, h3, h4 { line-height: 1.2; margin: 0; break-after: avoid; page-break-after: avoid; white-space: pre-wrap; }
h2 { font-size: 21pt; margin: 1mm 0 2mm; letter-spacing: -0.35pt; }
h3 { font-size: 11pt; margin: 4mm 0 1.2mm; color: #222; }
h4 { font-size: 10pt; margin: 3mm 0 1mm; }
p { margin: 0 0 2mm; orphans: 2; widows: 2; }
ul { margin: 0 0 2mm; padding-left: 4.5mm; }
li { margin: 0.5mm 0; orphans: 2; widows: 2; }
a { color: var(--green); text-decoration: none; }
.url { display: block; font-size: 7.5pt; color: var(--muted); overflow-wrap: anywhere; word-break: break-all; }
.kicker { text-transform: uppercase; font-size: 7.5pt; letter-spacing: 0.9pt; color: var(--accent); font-weight: 600; }
.cite { font-size: 7.5pt; color: var(--muted); white-space: nowrap; }
.preview-banner { font-family: 'Noto Sans', 'DejaVu Sans', sans-serif; font-size: 8.5pt; font-weight: 700;
  color: #7a1010; border: 1.5pt dashed #b02020; padding: 2mm 3mm; margin-bottom: 4mm; }

/* Compact strip for briefings and a newspaper masthead on the magazine cover. */
.masthead { display: flex; justify-content: space-between; align-items: baseline; gap: 5mm;
  border-bottom: 3pt double var(--ink); padding-bottom: 2mm; margin-bottom: 4mm; }
.brand { font-size: 23pt; letter-spacing: -0.8pt; }
.issue-line { font-size: 8pt; color: var(--muted); text-align: right; }
.notes { font-size: 8pt; color: var(--muted); }
.notes p { margin: 0 0 0.8mm; }
.briefing-notes { border-bottom: 0.5pt solid var(--rule); padding-bottom: 2mm; margin-bottom: 4mm; }

/* The cover is content-led, so it can use each issue's actual subject without fetching artwork. */
.cover { break-after: page; }
.cover .masthead { margin-bottom: 6mm; border-top: 0.5pt solid var(--ink); padding-top: 3mm; }
.cover .brand { font-size: 39pt; letter-spacing: -1.8pt; }
.cover-story { background: var(--green); color: var(--white); padding: 8mm 8mm 7mm;
  margin-bottom: 5mm; break-inside: avoid; }
.cover-story .kicker { color: #d6e1cc; }
.cover-headline { font-weight: 700; font-size: 27pt; line-height: 1.12; margin: 3mm 0; }
.cover-headline a { color: inherit; }
.cover-dek { font-size: 12pt; line-height: 1.35; color: #ecf0e5; margin: 0; }
.intro { font-size: 10.5pt; margin-bottom: 5mm; }
.contents { border-top: 0.8pt solid var(--ink); padding-top: 2.5mm; margin-bottom: 5mm; }
.contents ol { list-style: none; padding: 0; margin: 0; }
.contents li { display: grid; grid-template-columns: 28mm 1fr; gap: 1mm 3mm;
  padding: 1.3mm 0; border-bottom: 0.5pt solid var(--rule); break-inside: avoid; }
.contents .c-role { font-family: var(--sans); font-size: 7pt; text-transform: uppercase;
  letter-spacing: 0.45pt; color: var(--accent); padding-top: 0.5mm; }
.contents a { color: var(--ink); line-height: 1.3; }
.contents .contents-outlook { background: var(--sage); padding-left: 2mm; font-weight: 700; }
.box-title { font-size: 7.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7pt;
  color: var(--muted); margin-bottom: 1mm; }

/* Articles */
.article-head { break-inside: avoid; }
.magazine .role-cover .headline { font-size: 24pt; }
.dek { font-size: 11.5pt; color: #333; line-height: 1.35; margin-bottom: 3mm; }
.source-card { font-size: 8.5pt; line-height: 1.35; background: var(--paper-tint); border-left: 2pt solid var(--accent);
  padding: 2mm 3mm; margin: 0 0 3mm; break-inside: avoid; }
.source-card p { margin: 0 0 1mm; }
.source-card ul { list-style: none; padding: 0; margin: 1mm 0 0; }
/* v6: references on one wrapped line (label link + short visible URL), not one block each. */
.source-card ul.refs li { display: inline; margin: 0; }
.source-card ul.refs li + li::before { content: ' · '; color: var(--muted); }
.source-card ul.refs .url { display: inline; overflow-wrap: anywhere; word-break: normal; }
.abbr { font-family: var(--sans); font-size: 7pt; color: var(--muted); font-style: italic; }
.badges { margin-bottom: 1mm; }
.badge { display: inline-block; font-size: 7pt; padding: 0.3mm 1.6mm; border: 0.75pt solid #8a8a8a;
  margin: 0 1.5mm 0.8mm 0; }
.why { background: var(--sage); border-left: 2pt solid var(--green); padding: 2mm 3.5mm; margin: 0 0 3mm;
  break-inside: avoid; }
.why p { margin: 0; }
.magazine .role-cover .article-body, .magazine .role-feature .article-body {
  column-count: 2; column-gap: 7mm; column-rule: 0.5pt solid var(--rule); }
.sec h3 { margin-top: 3.5mm; }
.body p { margin: 0 0 2.2mm; }
.limits { border-left: 2pt solid var(--rule); padding: 1mm 3mm; margin: 0 0 3mm; font-size: 9.5pt; }
.limits p { margin: 0; }
.figures { display: flex; gap: 4mm; margin: 0 0 3mm; break-inside: avoid; }
.figures div { flex: 1; border-top: 1.25pt solid var(--accent); padding-top: 1mm; }
.figures .value { display: block; font-size: 15pt; font-weight: 700; }
.figures .what { font-size: 8.5pt; color: var(--muted); }
.contents .c-teaser { display: block; font-size: 9pt; color: #444; margin-top: 0.6mm; }
.strength { font-size: 7.5pt; color: var(--muted); }
.unknowns { border: 0.75pt solid var(--rule); padding: 2mm 3mm; margin: 3mm 0; font-size: 9pt; break-inside: avoid; }
.unknowns ul { margin: 0; }
.glossary { font-size: 8.5pt; margin: 3mm 0 0; }
.glossary dl { margin: 0; column-count: 2; column-gap: 6mm; }
.glossary dt { font-weight: 700; break-after: avoid; }
.glossary dd { margin: 0 0 1.5mm; break-inside: avoid; }
/* Only the cover story starts a new page; features and briefs flow with a strong separator, so a
   few overflowing lines never leave a mostly empty page behind. */
.magazine .article.role-cover { break-before: page; }
.magazine .article.role-feature, .briefs { margin-top: 9mm; border-top: 1pt solid var(--ink); padding-top: 4mm; }
/* No text-transform on headings: it would leak into the PDF bookmark titles. */
.briefs > h2 { font-size: 13pt; letter-spacing: 0.4pt; color: var(--accent);
  margin-bottom: 3mm; }
.brief-list { column-count: 2; column-gap: 7mm; column-rule: 0.5pt solid var(--rule); }
.article.role-brief { font-size: 9.2pt; margin-bottom: 5mm; }
.article.role-brief h3.headline { font-size: 12pt; margin: 1mm 0 1.5mm; }
.article.role-brief .dek { font-size: 10pt; }
.article.role-brief h4 { font-size: 9.2pt; margin-top: 2mm; }
.article + .article.role-brief { border-top: 0.75pt solid var(--rule); padding-top: 3mm; }

/* A4 printable height is 263 mm. Leave 1 mm for Chromium's fractional rounding. */
.print-sheet { height: 262mm; break-after: page; }
.print-slot { height: 100%; padding-bottom: 2mm; }
.slot-content { display: flow-root; }
.half-sheet .print-slot { height: 50%; }
.half-sheet .print-slot + .print-slot { border-top: 0.75pt solid var(--rule); padding-top: 3mm; }
/* v6 continuation: the page's content flows onto as many pages as it needs, at full size. */
.print-sheet.flow-sheet { height: auto; }
.formatted .print-sheet .article { margin: 0; padding: 0; border: 0; }
.formatted .print-sheet .article.role-cover { break-before: auto; }
.half-style h2.headline { font-size: 15pt; }
.half-style .article-body { column-count: 1; }
.print-sheet .cover { break-after: auto; }

/* Ufuk Raporu */
.outlook { border-top: 4pt solid var(--green); padding-top: 4mm; }
.outlook.mode-single { margin-top: 7mm; }
.magazine:not(.formatted) .outlook { break-before: page; }
.formatted .outlook h3 { margin-top: 2.6mm; }
.formatted .outlook .claims li { margin-bottom: 1mm; }
.outlook .kicker { color: var(--green); }
.outlook-head { break-inside: avoid; }
.outlook-sub { color: var(--muted); font-size: 9pt; margin-bottom: 3mm; }
.synth { background: var(--sage); padding: 2.5mm 3.5mm; margin-bottom: 2mm; break-inside: avoid; }
.label { display: inline-block; font-size: 7pt; font-weight: 700; letter-spacing: 0.3pt; padding: 0.3mm 1.6mm;
  color: #fff; margin-right: 1mm; vertical-align: 0.3mm; }
.label.evidence { background: var(--green); } .label.inference { background: var(--accent); }
.label.proposal { background: var(--accent); }
.claims { list-style: none; padding: 0; }
.claims li { margin: 0 0 1.6mm; break-inside: avoid; }
.gap { font-style: italic; color: var(--muted); font-size: 9pt; margin: 1mm 0 2mm; }
.card { border: 0.75pt solid var(--rule); border-top: 1.3pt solid var(--green); padding: 2.5mm 3.5mm; margin: 0 0 2.5mm; break-inside: avoid; }
.card-head { margin-bottom: 1.2mm; }
.facts { display: grid; grid-template-columns: 25mm 1fr; column-gap: 3mm; row-gap: 0.8mm; margin: 0; font-size: 9pt; }
.facts dt { font-size: 7.5pt; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.4pt; padding-top: 0.5mm; }
.facts dd { margin: 0; }
.dev-lists { display: flex; gap: 6mm; font-size: 9pt; }
.dev-lists > div { flex: 1; }
.next { background: var(--sage); border-left: 2pt solid var(--green); padding: 2.5mm 3.5mm; break-inside: avoid; }
`;

function sourceCard(a: IssueArticle): string {
  const src = presentSource(a.source);
  const meta = [src.authors.text, a.source.publishedAt, src.venue?.text]
    .filter((v): v is string => Boolean(v))
    .map(e);
  // Only http(s) references become links; each keeps its complete URL as the link target.
  const refs = src.references
    .map((r) => {
      const safe = safeHttpUrl(r.href);
      return safe
        ? `<li><a href="${e(safe)}">${e(r.label)}</a> <span class="url">${e(r.display)}</span></li>`
        : `<li>${e(r.label)}</li>`;
    })
    .join('');
  const sections = src.sections.length
    ? `<p>İncelenen bölümler: ${e(src.sections.join(' · '))}${
        src.moreSections > 0 ? ` ve ${src.moreSections} bölüm daha` : ''
      }</p>`
    : '';
  return `<aside class="source-card" aria-label="Kaynak">
    <div class="badges"><span class="badge">${e(STATUS[a.source.publicationStatus])}</span>${
      a.source.coverage === ContentCoverage.ABSTRACT_ONLY
        ? '<span class="badge">Yalnızca özete dayalı analiz</span>'
        : a.source.coverage === ContentCoverage.ABSTRACT_AND_EXCERPTS
          ? '<span class="badge">Özet ve seçilmiş tam metin bölümleri</span>'
          : ''
    }</div>
    <p><strong class="sans">Kaynak:</strong> ${e(src.title.text)}</p>
    <p>${meta.join(' · ')}</p>${sections}
    <ul class="refs">${refs}</ul>${
      src.abbreviated
        ? '<p class="abbr">Kaynak bilgileri baskı için kısaltıldı; tam kayıt kaynak bağlantısında.</p>'
        : ''
    }
  </aside>`;
}

function article(a: IssueArticle, level: 2 | 3): string {
  const h = `h${level}`;
  const sub = `h${level + 1}`;
  const sections = a.sections
    .map(
      (s) =>
        `<section class="sec"><${sub}>${e(s.heading || SECTION_FALLBACK[s.key])}</${sub}>${paragraphs(s.body)}</section>`,
    )
    .join('');
  // Only the abstract was read: say so in the heading, not "the source" (the paper may cover it).
  const unknownsTitle =
    a.source.coverage === ContentCoverage.ABSTRACT_ONLY
      ? 'Özette belirtilmeyenler'
      : a.source.coverage === ContentCoverage.ABSTRACT_AND_EXCERPTS
        ? 'Okunan bölümlerde belirtilmeyenler'
        : 'Makalede belirtilmeyenler';
  const unknowns = a.notReported?.length
    ? `<aside class="unknowns" aria-label="${unknownsTitle}"><div class="box-title">${unknownsTitle}</div>${list(a.notReported)}</aside>`
    : '';
  // article-v4: flowing journalism (lede, context, contribution, findings) without repeated
  // section headings; limitations and figures as small boxes. Older snapshots keep sections.
  const body = a.body
    ? `<div class="body">${[a.body.context, a.body.contribution, a.body.findings]
        .filter((t): t is string => Boolean(t))
        .map(paragraphs)
        .join('')}</div>`
    : sections;
  const figures = a.keyFigures?.length
    ? `<aside class="figures" aria-label="Rakamlarla">${a.keyFigures
        .map(
          (k) =>
            `<div><span class="value">${e(k.value)}</span><span class="what">${e(k.label)}</span></div>`,
        )
        .join('')}</aside>`
    : '';
  const limits = a.body
    ? `<aside class="limits"><p><strong class="sans">Kanıtın sınırları:</strong> ${e(a.body.limitations)}</p></aside>`
    : '';
  const glossary = a.glossary.length
    ? `<aside class="glossary" aria-label="Terimler"><div class="box-title">Terimler</div><dl>${a.glossary
        .map((g) => `<dt>${e(g.term)}</dt><dd>${e(g.explanation)}</dd>`)
        .join('')}</dl></aside>`
    : '';
  return `<article class="article role-${a.role.toLowerCase()}" id="${e(a.key)}">
  <div class="article-head">
    <div class="kicker">${e(ROLE[a.role])} · ${e(a.topicLabel)} · ${e(a.paperKey)}</div>
    <${h} class="headline">${e(a.headline)}</${h}>
    <p class="dek">${e(a.dek)}</p>
    ${sourceCard(a)}
  </div>
  ${a.body ? `<div class="article-body">${body}</div>` : ''}
  <aside class="why"><p><strong class="sans">Neden önemli?</strong> ${e(a.whyItMatters)}</p></aside>
  ${a.body ? `${figures}${limits}` : `<div class="article-body">${sections}</div>`}
  ${unknowns}
  ${glossary}
</article>`;
}

function claimList(items: OutlookClaim[], kind: 'evidence' | 'inference', label: string): string {
  return `<ul class="claims">${items
    .map(
      (c) =>
        `<li><span class="label ${kind}">${label}</span> ${e(c.statement)} ${cites(c.paperKeys)}</li>`,
    )
    .join('')}</ul>`;
}

function outlook(o: OutlookReportModel, mode: OutlookMode): string {
  const single = mode === 'SINGLE_STUDY';
  const gaps = [
    o.insufficientEvidence.synthesis,
    o.insufficientEvidence.academic,
    o.insufficientEvidence.industry,
  ]
    .filter((g): g is string => Boolean(g))
    .map((g) => `<p class="gap">Kanıt sınırı: ${e(g)}</p>`)
    .join('');
  const academic = o.academicOpportunities
    .map(
      (
        a,
      ) => `<div class="card"><div class="card-head"><span class="label proposal">Önerilen deney</span> <strong>${e(a.question)}</strong> ${cites(a.paperKeys)}</div>
  <dl class="facts"><dt>Hipotez</dt><dd>${e(a.hypothesis)}</dd><dt>İlk deney</dt><dd>${e(a.firstExperiment)}</dd><dt>Ölçülecekler</dt><dd>${a.metrics.map(e).join(' · ')}</dd><dt>Riskler</dt><dd>${e(a.risks)}</dd></dl></div>`,
    )
    .join('');
  const industry = o.industryOpportunities
    .map(
      (
        i,
      ) => `<div class="card"><div class="card-head"><span class="label proposal">Önerilen pilot</span> <strong>${e(i.idea)}</strong> ${cites(i.paperKeys)}</div>
  <dl class="facts"><dt>İhtiyaç</dt><dd>${e(i.need)}</dd><dt>Pilot</dt><dd>${e(i.pilot)}</dd><dt>Olgunluk</dt><dd>${e(MATURITY[i.maturity] ?? i.maturity)}</dd><dt>Ölçülecekler</dt><dd>${i.metrics.map(e).join(' · ')}</dd><dt>Engeller</dt><dd>${i.barriers.map(e).join(' · ')}</dd></dl></div>`,
    )
    .join('');
  const contrasts =
    !single && o.contrasts?.length
      ? `<h3>Uyuşmalar ve ayrışmalar</h3>${claimList(o.contrasts, 'inference', 'Karşılaştırma')}`
      : '';
  const v4 = Boolean(o.emergingDirections);
  const directions = o.emergingDirections?.length
    ? `<h3>Yükselen yönler</h3><ul class="claims">${o.emergingDirections
        .map(
          (d) =>
            `<li><span class="label ${d.kind === 'OBSERVATION' ? 'evidence' : 'inference'}">${DIRECTION_KIND[d.kind]}</span> ${e(d.statement)} <span class="strength">Kanıt düzeyi: ${STRENGTH[d.evidenceStrength]}</span> ${cites(d.paperKeys)}</li>`,
        )
        .join('')}</ul>`
    : '';
  const none = '<p class="gap">Bu sayıda yeterli kanıt yok.</p>';
  return `<section class="outlook ${single ? 'mode-single' : 'mode-cross'}" id="outlook">
  <div class="outlook-head">
    <div class="kicker">Kapanış</div>
    <h2>${e(o.title)}</h2>
    <p class="outlook-sub">${
      single
        ? 'Tek çalışmanın eleştirel değerlendirmesi: ne gösterdi, neyi göstermedi, neler denenebilir.'
        : 'Bu sayının çalışmalarını birlikte okumak: nerede uyuşuyorlar, nerede ayrışıyorlar, neler denenebilir.'
    }</p>
  </div>
  <div class="synth"><span class="label inference">PaperMorning yorumu</span> <strong>${
    v4 ? 'Büyük resim:' : single ? 'Bu çalışmanın değerlendirmesi:' : 'Bu sayının ortak sonucu:'
  }</strong> ${e(o.synthesis.statement)} ${cites(o.synthesis.paperKeys)}</div>
  ${gaps}
  ${directions}
  <h3>Kaynakların gösterdiği</h3>${claimList(o.evidence, 'evidence', 'Kaynak bulgusu')}
  ${o.inferences.length ? `<h3>PaperMorning yorumu</h3>${claimList(o.inferences, 'inference', 'Yorum / hipotez')}` : ''}
  ${contrasts}
  <h3>Akademik araştırma fırsatları</h3>${academic || none}
  <h3>Sektörel uygulama fırsatları</h3>${industry || none}
  <h3>${v4 ? 'Belirsizlikler ve karşı argümanlar' : 'Gelişim ihtimali ve belirsizlik'}</h3>
  <p><span class="label inference">Yorum</span> ${e(o.development.direction)}</p>
  <div class="dev-lists">
    <div><div class="box-title">Belirsizlikler</div>${list(o.development.uncertainties)}</div>
    ${o.development.falsifiers.length ? `<div><div class="box-title">Bu yorumu çürütebilecek koşullar</div>${list(o.development.falsifiers)}</div>` : ''}
  </div>
  <h3>Somut ilk adım</h3>
  <div class="next"><span class="label proposal">Öneri</span> ${e(o.nextStep.action)} — <em>Ölçüt:</em> ${e(o.nextStep.measure)}</div>
</section>`;
}

function issueLine(content: IssueContentModel, kind: string): string {
  const coverage = content.edition?.coverage;
  return `Sayı ${e(content.issueNumber)} · ${e(content.issueDate)} · ${kind}${
    coverage ? `<br>Araştırma kapsamı: ${e(coverage.from)} – ${e(coverage.until)}` : ''
  }`;
}

function notes(content: IssueContentModel, cls: string): string {
  return content.editorialNotes.length
    ? `<div class="notes ${cls}">${content.editorialNotes.map((n) => `<p>${e(n)}</p>`).join('')}</div>`
    : '';
}

function briefing(content: IssueContentModel): string {
  const [only] = content.articles;
  return `<header class="masthead"><h1 class="brand">${e(content.publicationName)}</h1>
  <div class="issue-line">${issueLine(content, 'Araştırma brifingi')}<br>${e(only.topicLabel)}</div></header>
${notes(content, 'briefing-notes')}
${article(only, 2)}`;
}

function coverPage(content: IssueContentModel): string {
  const cover =
    content.articles.find((a) => a.key === content.cover.articleKey) ?? content.articles[0];
  const byKey = new Map(content.articles.map((a) => [a.key, a]));
  const teasers = new Map(
    content.frontPage
      ? [content.frontPage.lead, ...content.frontPage.stories].map((s) => [s.articleKey, s.teaser])
      : [],
  );
  if (content.frontPage) teasers.set('outlook', content.frontPage.outlookTeaser);
  const contents = content.toc
    .map((t) => {
      const isOutlook = t.kind === 'OUTLOOK';
      const label = isOutlook ? 'Kapanış' : (byKey.get(t.key)?.topicLabel ?? 'Araştırma');
      const teaser = teasers.get(t.key);
      return `<li${isOutlook ? ' class="contents-outlook"' : ''}><span class="c-role">${e(label)}</span><span><a href="#${e(t.key)}">${e(t.title)}</a>${
        teaser ? `<span class="c-teaser">${e(teaser)}</span>` : ''
      }</span></li>`;
    })
    .join('');
  return `<section class="cover">
  <header class="masthead"><h1 class="brand">${e(content.publicationName)}</h1>
    <div class="issue-line">${issueLine(content, 'Kişisel bilim dergisi')}</div></header>
  <div class="cover-story">
    <div class="kicker">${e(ROLE.COVER)} · ${e(cover.topicLabel)}</div>
    <p class="cover-headline"><a href="#${e(cover.key)}">${e(content.frontPage?.lead.headline ?? content.cover.headline)}</a></p>
    <p class="cover-dek">${e(content.frontPage?.lead.teaser ?? content.cover.dek)}</p>
  </div>
  <p class="intro">${e(content.frontPage?.overview.statement ?? content.intro)}${content.frontPage ? ` ${cites(content.frontPage.overview.paperKeys)}` : ''}</p>
  ${
    content.frontPage?.figures.length
      ? `<aside class="figures" aria-label="Sayıdan rakamlar">${content.frontPage.figures
          .map(
            (f) =>
              `<div><a href="#${e(f.articleKey)}"><span class="value">${e(f.value)}</span><span class="what">${e(f.label)} ${cites([f.paperKey])}</span></a></div>`,
          )
          .join('')}</aside>`
      : ''
  }
  <nav class="contents" aria-label="Bu sayıda"><div class="box-title">Bu sayıda</div><ol>${contents}</ol></nav>
  ${notes(content, '')}
</section>`;
}

function magazine(content: IssueContentModel): string {
  const main = content.articles.filter((a) => a.role !== 'BRIEF');
  const briefs = content.articles.filter((a) => a.role === 'BRIEF');
  return `${coverPage(content)}
${main.map((a) => article(a, 2)).join('\n')}
${
  briefs.length
    ? `<section class="briefs"><h2>Kısa haberler</h2><div class="brief-list">${briefs
        .map((a) => article(a, 3))
        .join('\n')}</div></section>`
    : ''
}`;
}

type SlotKind = 'cover' | 'full' | 'half' | 'promoted';

/** A fixed A4 sheet of measured slots (`data-slot`/`data-kind`: what the renderer fits). */
function sheet(slots: { key: string; html: string }[], kind: SlotKind): string {
  const cls = kind === 'half' ? ' half-sheet half-style' : kind === 'promoted' ? ' half-style' : '';
  return `<div class="print-sheet${cls}">${slots
    .map(
      (slot) =>
        `<div class="print-slot" data-slot="${e(slot.key)}" data-kind="${kind}"><div class="slot-content">${slot.html}</div></div>`,
    )
    .join('')}</div>`;
}

/** Continuation: the page starts on a new sheet and flows over as many pages as it needs. */
function flowSheet(key: string, html: string, halfStyle: boolean): string {
  return `<div class="print-sheet flow-sheet${halfStyle ? ' half-style' : ''}" data-flow="${e(key)}">${html}</div>`;
}

function formattedEdition(content: IssueContentModel, banner: string, layout: PrintLayout): string {
  const flowing = new Set(layout.flowing);
  const promoted = new Set(layout.promoted);
  if (content.articles.length === 1) {
    const only = banner + briefing(content);
    return flowing.has('cover')
      ? flowSheet('cover', only, false)
      : sheet([{ key: 'cover', html: only }], 'cover');
  }

  const cover = banner + coverPage(content);
  const pages = [
    flowing.has('cover')
      ? flowSheet('cover', cover, false)
      : sheet([{ key: 'cover', html: cover }], 'cover'),
  ];
  // Reading order is the article order; a promoted or flowing half page ends the current pair.
  let halfPage: { key: string; html: string }[] = [];
  const flushHalves = () => {
    if (halfPage.length) pages.push(sheet(halfPage, 'half'));
    halfPage = [];
  };
  for (const a of content.articles) {
    const half = a.format === 'HALF_PAGE';
    const html = article(a, 2);
    if (half && !promoted.has(a.key) && !flowing.has(a.key)) {
      halfPage.push({ key: a.key, html });
      if (halfPage.length === 2) flushHalves();
      continue;
    }
    flushHalves();
    if (flowing.has(a.key)) pages.push(flowSheet(a.key, html, half));
    else pages.push(sheet([{ key: a.key, html }], half ? 'promoted' : 'full'));
  }
  flushHalves();
  return pages.join('\n');
}

/**
 * Deterministic print HTML for one frozen issue snapshot (schemas 1–3). All text is escaped,
 * only http(s) links are emitted, and nothing references external resources (no fonts, images or
 * scripts).
 */
export function renderIssueHtml(
  content: IssueContentModel,
  options: RenderIssueOptions = {},
): string {
  const single = content.articles.length === 1;
  const formatted = content.articles.length > 0 && content.articles.every((a) => a.format);
  const mode: OutlookMode = content.outlook.mode ?? (single ? 'SINGLE_STUDY' : 'CROSS_STUDY');
  const banner = options.preview
    ? `<div class="preview-banner" role="note">${e(options.preview.note)}</div>`
    : '';
  return `<!doctype html>
<html lang="${e(content.language)}"><head><meta charset="utf-8">
<meta name="generator" content="PaperMorning ${ISSUE_TEMPLATE_VERSION}">
<title>${e(content.publicationName)} — Sayı ${e(content.issueNumber)} — ${e(content.issueDate)}</title>
<style>${CSS}</style></head>
<body class="${single ? 'briefing' : 'magazine'}${formatted ? ' formatted' : ''}">
${formatted ? formattedEdition(content, banner, options.layout ?? { promoted: [], flowing: [] }) : banner + (single ? briefing(content) : magazine(content))}
${outlook(content.outlook, mode)}
</body></html>`;
}
