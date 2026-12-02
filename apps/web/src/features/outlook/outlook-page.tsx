import { useRef } from 'react';
import type { ReactNode } from 'react';
import { useDocumentTitle } from '../../app/route-effects';
import { Citations } from '../../components/citations';
import { List, Paragraphs, TextLink } from '../../components/editorial';
import type { Issue, OutlookClaim } from '@papermorning/api-client';
import { issuePath } from '../../lib/routes';
import { ReadingProgress } from '../articles/reading-controls';
import { Feedback } from '../feedback/feedback';
import { IssueUnavailable } from '../issues/issue-state';

const strength: Record<string, string> = {
  STRONG: 'Güçlü kanıt',
  MODERATE: 'Orta düzey kanıt',
  LIMITED: 'Sınırlı kanıt',
};
const directionKinds: Record<string, string> = {
  OBSERVATION: 'Gözlem',
  HYPOTHESIS: 'Hipotez',
  PREDICTION: 'Öngörü',
};
const maturity: Record<string, string> = {
  RESEARCH: 'Araştırma aşamasında',
  EARLY_PROTOTYPE: 'Erken prototip',
  FIELD_TESTED: 'Sahada sınanmış',
};

const sectionNames = [
  ['buyuk-resim', 'Büyük Resim'],
  ['kaynaklar', 'Kaynakların Gösterdiği'],
  ['yorum', 'PaperMorning Yorumu'],
  ['yonler', 'Yükselen Yönler'],
  ['ayrismalar', 'Uyuşmalar ve Ayrışmalar'],
  ['akademik', 'Akademik Araştırma Fırsatları'],
  ['sektorel', 'Sektörel Uygulama Fırsatları'],
  ['belirsizlikler', 'Belirsizlikler'],
  ['karsi-argumanlar', 'Karşı Argümanlar'],
  ['ilk-adim', 'Somut İlk Adım'],
] as const;

function ReportSection({
  section,
  children,
  tone = '',
}: {
  section: (typeof sectionNames)[number][0];
  children: ReactNode;
  tone?: string;
}) {
  return (
    <section
      id={section}
      tabIndex={-1}
      className={`reader-section report-section ${tone}`}
      aria-labelledby={`${section}-title`}
    >
      <h2 id={`${section}-title`}>{sectionNames.find(([id]) => id === section)?.[1]}</h2>
      {children}
    </section>
  );
}

function Gap({
  children = 'Raporda bu başlık için yeterli kanıt sunulmamış.',
}: {
  children?: ReactNode;
}) {
  return <p className="report-gap">{children}</p>;
}

function OutlookReader({ issue }: { issue: Issue }) {
  const {
    content: { outlook, articles },
  } = issue;
  const reading = useRef<HTMLElement>(null);
  useDocumentTitle('Ufuk Raporu');
  const cite = (keys: readonly string[]) => (
    <Citations issueId={issue.id} papers={articles} keys={keys} />
  );
  const claims = (items: OutlookClaim[]) =>
    items.length ? (
      <ul className="claims">
        {items.map((item, index) => (
          <li key={index}>
            <Paragraphs text={item.statement} />
            {cite(item.paperKeys)}
          </li>
        ))}
      </ul>
    ) : (
      <Gap />
    );
  const synthesis = outlook.synthesis;
  const overview = outlook.weekOverview;
  const directions = outlook.emergingDirections ?? [];
  const contrasts = outlook.contrasts ?? [];
  const gaps = outlook.insufficientEvidence;

  return (
    <>
      <ReadingProgress content={reading} />
      <article ref={reading} className="outlook-reader">
        <div className="reader-toolbar">
          <TextLink to={issuePath(issue.id)} back>
            Sayıya dön
          </TextLink>
        </div>
        <header className="report-header">
          <div>
            <p className="kicker">
              {outlook.mode === 'SINGLE_STUDY' || articles.length === 1
                ? 'Tek çalışma değerlendirmesi'
                : 'Bilimsel sentez'}
            </p>
            <h1>Ufuk Raporu</h1>
          </div>
          <div>
            {outlook.title !== 'Ufuk Raporu' && <p className="report-title">{outlook.title}</p>}
            {outlook.teaser && <p className="article-dek">{outlook.teaser}</p>}
          </div>
        </header>
        <div className="report-grid">
          <div className="report-body editorial-copy">
            <ReportSection section="buyuk-resim">
              {synthesis.statement ? (
                <>
                  <Paragraphs text={synthesis.statement} />
                  {cite(synthesis.paperKeys)}
                </>
              ) : (
                !gaps.synthesis && <Gap />
              )}
              {gaps.synthesis && <Gap>{gaps.synthesis}</Gap>}
              {overview?.statement && overview.statement !== synthesis.statement && (
                <div className="week-overview">
                  <h3>Araştırma görünümü</h3>
                  <Paragraphs text={overview.statement} />
                  {cite(overview.paperKeys)}
                </div>
              )}
            </ReportSection>
            <ReportSection section="kaynaklar" tone="reader-section-source">
              {claims(outlook.evidence)}
            </ReportSection>
            <ReportSection section="yorum" tone="reader-section-commentary">
              {claims(outlook.inferences)}
            </ReportSection>
            <ReportSection section="yonler">
              {directions.length ? (
                <ul className="claims">
                  {directions.map((item, index) => (
                    <li key={index}>
                      <div className="reading-labels">
                        {directionKinds[item.kind] && <span>{directionKinds[item.kind]}</span>}
                        {strength[item.evidenceStrength] && (
                          <span>{strength[item.evidenceStrength]}</span>
                        )}
                      </div>
                      <Paragraphs text={item.statement} />
                      {cite(item.paperKeys)}
                    </li>
                  ))}
                </ul>
              ) : (
                <Gap />
              )}
              {outlook.development.direction &&
                !directions.some(
                  ({ statement }) => statement === outlook.development.direction,
                ) && (
                  <div className="week-overview">
                    <h3>Gelişim yönü</h3>
                    <Paragraphs text={outlook.development.direction} />
                  </div>
                )}
            </ReportSection>
            <ReportSection section="ayrismalar">
              {outlook.mode === 'SINGLE_STUDY' || articles.length === 1 ? (
                <Gap>
                  Bu sayı tek çalışmaya dayanıyor. Çalışmalar arası karşılaştırma için kanıt yok.
                </Gap>
              ) : (
                claims(contrasts)
              )}
            </ReportSection>
            <ReportSection section="akademik">
              {gaps.academic && <Gap>{gaps.academic}</Gap>}
              {!outlook.academicOpportunities.length && !gaps.academic && <Gap />}
              {outlook.academicOpportunities.map((item, index) => (
                <article className="opportunity" key={index}>
                  <p className="kicker">Araştırma sorusu</p>
                  <h3>{item.question}</h3>
                  <dl>
                    <div>
                      <dt>Hipotez</dt>
                      <dd>{item.hypothesis}</dd>
                    </div>
                    <div>
                      <dt>İlk deney</dt>
                      <dd>{item.firstExperiment}</dd>
                    </div>
                    {item.metrics.length > 0 && (
                      <div>
                        <dt>Ölçütler</dt>
                        <dd>
                          <List items={item.metrics} />
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Riskler</dt>
                      <dd>{item.risks}</dd>
                    </div>
                  </dl>
                  {cite(item.paperKeys)}
                </article>
              ))}
            </ReportSection>
            <ReportSection section="sektorel">
              {gaps.industry && <Gap>{gaps.industry}</Gap>}
              {!outlook.industryOpportunities.length && !gaps.industry && <Gap />}
              {outlook.industryOpportunities.map((item, index) => (
                <article className="opportunity" key={index}>
                  {maturity[item.maturity] && (
                    <p className="kicker">Olgunluk · {maturity[item.maturity]}</p>
                  )}
                  <h3>{item.idea}</h3>
                  <dl>
                    <div>
                      <dt>İhtiyaç</dt>
                      <dd>{item.need}</dd>
                    </div>
                    <div>
                      <dt>Önerilen pilot</dt>
                      <dd>{item.pilot}</dd>
                    </div>
                    {item.metrics.length > 0 && (
                      <div>
                        <dt>Ölçütler</dt>
                        <dd>
                          <List items={item.metrics} />
                        </dd>
                      </div>
                    )}
                    {item.barriers.length > 0 && (
                      <div>
                        <dt>Engeller</dt>
                        <dd>
                          <List items={item.barriers} />
                        </dd>
                      </div>
                    )}
                  </dl>
                  {cite(item.paperKeys)}
                </article>
              ))}
            </ReportSection>
            <ReportSection section="belirsizlikler">
              {outlook.development.uncertainties.length ? (
                <List items={outlook.development.uncertainties} />
              ) : (
                <Gap />
              )}
            </ReportSection>
            <ReportSection section="karsi-argumanlar">
              {outlook.development.falsifiers.length ? (
                <>
                  <p>Yorumu değiştirebilecek bulgular</p>
                  <List items={outlook.development.falsifiers} />
                </>
              ) : (
                <Gap />
              )}
            </ReportSection>
            <ReportSection section="ilk-adim" tone="reader-section-action">
              {outlook.nextStep.action ? <Paragraphs text={outlook.nextStep.action} /> : <Gap />}
              {outlook.nextStep.measure && (
                <dl className="report-measure">
                  <div>
                    <dt>Başarı ölçütü</dt>
                    <dd>{outlook.nextStep.measure}</dd>
                  </div>
                </dl>
              )}
            </ReportSection>
          </div>
          <aside className="report-side">
            <nav className="reader-index" aria-label="Raporun bölümleri">
              <h2>Bu raporda</h2>
              <ul>
                {sectionNames.map(([id, label]) => (
                  <li key={id}>
                    <a href={`#${id}`}>{label}</a>
                  </li>
                ))}
              </ul>
            </nav>
            <nav className="reader-index report-papers" aria-label="Sayıdaki araştırmalar">
              <h2>Sayıdaki araştırmalar</h2>
              <Citations
                issueId={issue.id}
                papers={articles}
                keys={articles.map(({ paperKey }) => paperKey)}
              />
            </nav>
          </aside>
        </div>
      </article>
      <div className="reader-bottom">
        <Feedback issue={issue} contentKey="outlook" subject="Ufuk Raporu" />
      </div>
    </>
  );
}

export function OutlookPage() {
  useDocumentTitle('Ufuk Raporu');
  return (
    <IssueUnavailable>{(issue) => <OutlookReader issue={issue} key={issue.id} />}</IssueUnavailable>
  );
}
