import { ContentCoverage, PublicationStatus } from '../../src/common/enum/research.enum';
import { KnowledgeLevel, TopicPriority } from '../../src/domain/account';
import type {
  IssueArticle,
  IssueContentModel,
} from '../../src/domain/publication/model/issue-content.model';
import type { OutlookReportModel } from '../../src/domain/publication/model/outlook-report.model';

const papers = [
  {
    title: 'DexLink: Synthesizing Dexterous Behaviors from Chained Hand-object Poses',
    authors: ['Meenal Parakh', 'Deep Patel', 'Beining Han', 'Jia Deng'],
    date: '2026-11-25',
    venue: 'arXiv',
    url: 'https://arxiv.org/abs/2611.34936v1',
    topic: 'Robotik',
    headline: 'Bir robotun becerisi nerede başlar?',
    lede: 'DexLink, insanın bütün hareketini kaydetmek yerine el ile nesne arasındaki kritik etkileşimleri yeniden kullanılabilir şablonlara dönüştürüyor.',
    context:
      'Bir robotun nesneyle ne zaman temas ettiğini ve onu nasıl kavradığını belirlemek, yalnızca hedef konumu söylemekten daha fazlasını gerektirir. Yazarlar, çok sayıda insan gösterisi toplamanın güçlüğünü ve genel amaçlı ödül fonksiyonlarının etkileşimin ayrıntıları üzerindeki sınırlı denetimini başlangıç noktası olarak alıyor.',
    contribution:
      'Yöntem, görevdeki kritik ara konumları girdi olarak alıyor. El ile nesne arasındaki uzamsal ilişkiyi koruyan bir optimizasyon, hazır poz şablonlarını hedef nesneye uyarlıyor. Ardından uyarlanan pozlar yaklaşık bir referans yörüngeye bağlanıyor. Pekiştirmeli öğrenme, bu referansı simülasyonda geri bildirime göre komut üretebilen bir politikaya dönüştürüyor.',
    findings:
      'Yazarlar yöntemi tek ve çift elle yapılan görevlerde, hareketli parçası olan nesnelerde ve dinamik görevlerde değerlendiriyor. Şablonların farklı nesne boyutlarına, örneklerine ve kategorilerine taşınabildiğini bildiriyorlar. Özete göre yöntem, nesneye özel insan gösterileri kullanmadan yoğun referans izleyen yöntemlerin performansına ulaşıyor. Simülasyonda eğitilen politikaların ek eğitim olmaksızın gerçek sisteme aktarımı için de umut verici sonuçlar bildiriliyor.',
    why: 'Şablonu denetleyiciden ayırmak, aynı etkileşim tarifini başka nesnelere taşımayı kolaylaştırabilir. Bu, PaperMorning’in yöntemden çıkardığı bir uygulama hipotezidir.',
    limits:
      'Özet, gerçek sisteme aktarım için görev başına başarı oranı vermiyor. Simülasyondaki karşılaştırma ile gerçek sistemdeki aktarım bulgusu bu yüzden ayrı okunmalı.',
  },
  {
    title:
      'Contouring mitigates voiding at the lithium/ceramic electrolyte interface on discharging solid-state batteries',
    authors: [
      'Shengming Zhang',
      'Bingkun Hu',
      'Dominic L. R. Melvin',
      'Dominic Spencer-Jolly',
      'Xiangwen Gao',
      'Longlong Wang',
      'Lechen Yang',
      'Charles W. Monroe',
      'Peter G. Bruce',
    ],
    date: '2026-11-23',
    venue: 'Nature Energy',
    url: 'https://doi.org/10.1038/s41560-026-02172-w',
    topic: 'Enerji ve malzeme',
    headline: 'Bataryada farkı yüzeyin şekli yaratabilir',
    lede: 'Lityum ile seramik elektrolit arasındaki dalgalı yüzey, katı hâl hücresinin deşarj sırasında temasını daha iyi korumasını sağlıyor.',
    context:
      'Lityum katı elektrolitten ayrıldığında arayüzde boşluklar gelişebilir. Deşarj sırasında oluşan bu boşluklar, hücrenin sağlayabileceği akımı sınırlar. Yazarlar arayüz geometrisinin etkisini inceliyor.',
    contribution:
      'Çalışma, düz arayüzü yumurta kutusu biçiminde girinti ve çıkıntılar içeren bir geometriyle karşılaştırıyor. Değerlendirme, boşluk oluşmaya başlayan akımı, darbeli yükleri ve sürüş profilinden türetilen deşarjı kapsıyor.',
    findings:
      'Yazarlar, 2 MPa basınç ve 30 °C sıcaklık altında boşluk oluşumunun başladığı akım yoğunluğunun düz arayüzde 0,2 mA/cm², desenli arayüzde 2 mA/cm² olduğunu bildiriyor. Desenli arayüz boşluk büyümesini ve buna bağlı gerilim polarizasyonunu bastırıyor. Desen, ince katı elektrolitli tam hücre karşılaştırmasında da avantajını koruyor.',
    why: 'Sonuçlar, malzeme seçiminin yanında arayüz geometrisinin de belirli deşarj koşullarında sınanabilecek bir tasarım değişkeni olduğunu gösteriyor.',
    limits:
      'Yazarlar, desenin boşluk oluşumunu tamamen ortadan kaldırmadığını bildiriyor. Ölçülen eşik, özette belirtilen sıcaklık ve basınçta geçerli.',
    figure: { value: '2 mA/cm²', label: 'Desenli yüzeyde boşluk oluşum eşiği, 30 °C ve 2 MPa' },
  },
  {
    title: 'Toward Agentic Robotics: A Large-Scale Study of Harness Design for Robot-Use Agents',
    authors: [
      'Yuxiang Lai',
      'Jike Zhong',
      'Yu-Jhe Li',
      'Lan Wang',
      'Chengzhi Liu',
      'Youbao Tang',
      'Ming Li',
      'Xi Xiao',
      'Xiaofeng Yang',
      'Liang Zhao',
      'Zheda Mai',
      'Ruixi Fan',
    ],
    date: '2026-11-25',
    venue: 'arXiv',
    url: 'https://arxiv.org/abs/2611.34778v1',
    topic: 'Yapay zekâ',
    headline: 'Robotu yöneten modelleri birleştirmek',
    lede: 'X-Harness çalışması, görsel akıl yürütme ile hassas hareket kontrolünün nasıl bağlandığını benzetimde karşılaştırıyor.',
    context:
      'Görsel dil modelleri sahneyi yorumlayabiliyor, ancak özet hassas kavrayış pozlarını tahmin etmede zorlandıklarını belirtiyor. Hareketi doğrudan üreten modeller eğitim görevlerinde akıcı denetim sağlarken, yazarlar ortam değişikliklerini ve uzun süreli bellek gereksinimini ayrı sorunlar olarak ele alıyor.',
    contribution:
      'Ekip, iki model ailesi arasındaki bağlantıyı kuran politika kodunu ve araçları değiştirerek bir tasarım taraması yapıyor. Denemeler, görsel dil modelinin ürettiği kodun nasıl yapılandırıldığını ve hangi aşamada devreye girdiğini de karşılaştırıyor.',
    findings:
      'Yazarlar sekiz simülasyon kıyaslamasında 470.000’den fazla deneme yaptıklarını bildiriyor. X-Harness adını verdikleri düzenekte model ağırlıklarını değiştirmeden, bellek, akıl yürütme ve dağılım değişimi içeren değerlendirmelerde temel politikalara göre en çok 42,8 puanlık artış rapor ediyorlar.',
    why: 'Editoryal yorum: Aynı modelleri kullanan iki sistem karşılaştırılırken, modeller arasındaki politika kodunu sabit tutmak veya etkisini ayrı ölçmek gerekebilir.',
    limits:
      'Bildirilen tarama simülasyon kıyaslamalarına dayanıyor. Özet, aynı kazanımın gerçek robotlara taşındığını bildirmiyor.',
    figure: { value: '470.000’den fazla', label: 'Simülasyon kıyaslamalarındaki deneme' },
  },
  {
    title: 'Language Models Can Rewrite Their Own Weights',
    authors: [
      'Jiajun Fan',
      'Neil He',
      'Changyi Yang',
      'Andy Mao',
      'Xi Zhu',
      'Chaoran Cheng',
      'Kaiqu Liang',
      'Shuaike Shen',
      'Zetian Li',
      'Ruihan Guo',
      'Ge Liu',
    ],
    date: '2026-11-18',
    venue: 'arXiv',
    url: 'https://arxiv.org/abs/2611.21885v2',
    topic: 'Yapay zekâ',
    headline: 'Dil modeli kendi ağırlıklarını düzenliyor',
    lede: 'Ön baskı, kendi ağırlıklarına ve puanlanmış yanıtlara erişen bir dil modelinin eğitim gradyanı kullanmadan parametre düzenlemesi önerebildiğini bildiriyor.',
    findings:
      'Yazarlar, denenen en büyük modelin kendi düzenlemesinden sonra daha önce görmediği sorularda 6,6 puan daha yüksek doğruluk elde ettiğini bildiriyor. Model, pratik sorularda sınadığı düzenlemeler arasından uygun olanları kabul ediyor.',
    why: 'Editoryal yorum: Kalıcı ağırlık değişikliklerini değerlendirmek için düzenleme sırasında kullanılan veriyle sonuç ölçümünü ayırmak önem kazanıyor.',
    limits:
      'Yazarlar, aynı ailenin küçük modellerinde aynı başarıyı bildirmiyor. Özet, bu sonucun başka model ailelerine genellenebileceğini göstermiyor.',
  },
  {
    title:
      'Extending qubit lifetime beyond break-even and enhancing quantum sensing by autonomous quantum error correction',
    authors: [
      'Zhongchu Ni',
      'Ling Hu',
      'Yanyan Cai',
      'Libo Zhang',
      'Jiasheng Mai',
      'Xiaowei Deng',
      'Pan Zheng',
      'Song Liu',
      'Shi-Biao Zheng',
      'Yuan Xu',
      'Dapeng Yu',
    ],
    date: '2026-11-16',
    venue: 'Nature Physics',
    url: 'https://doi.org/10.1038/s41567-026-03493-z',
    topic: 'Kuantum teknolojileri',
    headline: 'Kuantum bilgiyi daha uzun yaşatmak',
    lede: 'Araştırmacılar, bir mikrodalga boşluğunda kodlanan mantıksal kübiti foton kaybına karşı otonom hata düzeltmeyle koruyor.',
    findings:
      'Korunan kübitin ömrü yaklaşık 2,0 ms. Yazarlar, bunun aynı sistemdeki en iyi fiziksel kübitten %18 uzun olduğunu ve düzenekle küçük bir frekans kaymasını ölçtüklerini bildiriyor.',
    why: 'Karşılaştırma, hata düzeltmenin kendi içindeki kazanımı, sistemdeki en dayanıklı fiziksel seçenekle ilişkilendiriyor.',
    limits:
      'Ömür karşılaştırması aynı deney sistemine ait. Özet, protokolün başka donanımlardaki başarısını bildirmiyor.',
  },
  {
    title:
      'MERLoc: Robust Robot Localization in Dynamic Environments with Pose-Based Retrieval over 3D Gaussian Splatting References',
    authors: [
      'Michael Baumgartner',
      'Dario Mylonopoulos',
      'Sammy Christen',
      'Markus Gross',
      'Moritz Bacher',
    ],
    date: '2026-11-25',
    venue: 'arXiv',
    url: 'https://arxiv.org/abs/2611.34932v1',
    topic: 'Robotik',
    headline: 'Robot değişen koridorda yerini nasıl bulur?',
    lede: 'MERLoc, robotun yeni görüntüsünü karşılaştıracağı referansları görünüş benzerliği yerine tahmini konum ve bakış yönüyle seçiyor.',
    findings:
      'Yazarlar, gerçek veride denenmiş on konumlandırıcı ve veri bölümü kombinasyonunun dokuzunda konum RMSE’sinde %15–60 azalma bildiriyor. Referans görüntüler üç boyutlu taramadan önceden üretiliyor.',
    why: 'Editoryal yorum: İnsanların hareket ettiği ve nesnelerin yeri değişen ortamlarda doğru referansı seçmek, konum kestirimi kalitesini belirleyen ayrı bir tasarım kararı olabilir.',
    limits:
      'Kalan kombinasyonun sonucu özette belirtilmiyor. Karşılaştırma, bir konum ön bilgisi olan durumları kapsıyor.',
  },
];

export function releaseEdition(count: 1 | 3 | 6): IssueContentModel {
  const selected = count === 3 ? [papers[0], papers[3], papers[4]] : papers.slice(0, count);
  const articles: IssueArticle[] = selected.map((p, i) => {
    const full = i === 0 || (count === 6 && i < 3);
    const n = i + 1;
    const body = {
      context: full ? (p.context ?? null) : null,
      contribution: full ? (p.contribution ?? null) : null,
      findings: p.findings,
      limitations: p.limits,
    };
    return {
      key: `a${n}`,
      paperKey: `P${n}`,
      role: i === 0 ? 'COVER' : full ? 'FEATURE' : 'BRIEF',
      format: full ? 'FULL_PAGE' : 'HALF_PAGE',
      topicKey: p.topic,
      topicLabel: p.topic,
      priority: TopicPriority.HIGH,
      knowledgeLevel: KnowledgeLevel.INTERMEDIATE,
      headline: p.headline,
      dek: p.lede,
      whyItMatters: p.why,
      body,
      keyFigures: full && p.figure ? [p.figure] : [],
      glossary: [],
      teaser: p.lede,
      sections: [
        ...(body.context
          ? [{ key: 'problem' as const, heading: 'Bağlam', body: body.context }]
          : []),
        ...(body.contribution
          ? [{ key: 'new' as const, heading: 'Katkı', body: body.contribution }]
          : []),
        { key: 'evidence', heading: 'Bulgular', body: p.findings },
        { key: 'limits', heading: 'Kanıtın sınırları', body: p.limits },
      ],
      source: {
        title: p.title,
        authors: p.authors,
        publishedAt: p.date,
        venue: p.venue,
        publicationStatus:
          p.venue === 'arXiv' ? PublicationStatus.PREPRINT : PublicationStatus.PEER_REVIEWED,
        coverage: ContentCoverage.ABSTRACT_ONLY,
        references: [{ kind: 'LANDING', label: 'Özgün özet', url: p.url }],
      },
      provenance: {
        analysisId: `qa-analysis-${n}`,
        variantId: `qa-variant-${n}`,
        paperId: `qa-paper-${n}`,
        paperVersionId: `qa-paper-version-${n}`,
      },
    };
  });
  const [lead] = articles;
  const paperKeys = articles.map((a) => a.paperKey);
  const overview = {
    statement:
      count === 1
        ? 'DexLink’in etkileşim şablonları, hassas robot görevlerinin nasıl tarif edilebileceğine odaklanıyor.'
        : 'Bu örnek, farklı disiplinlerdeki çalışmaları hangi koşullarda ve hangi ölçütle sınandıklarına bakarak yan yana okuyor.',
    paperKeys,
  };
  const outlook: OutlookReportModel = {
    fingerprint: '0'.repeat(64),
    title: 'Ufuk Raporu',
    mode: count === 1 ? 'SINGLE_STUDY' : 'CROSS_STUDY',
    synthesis: overview,
    weekOverview: overview,
    emergingDirections: [
      {
        statement:
          'Nesne şablonlarını görevden bağımsız sınamak aktarımın sınırlarını belirlemeye yardımcı olabilir.',
        kind: 'HYPOTHESIS',
        evidenceStrength: 'LIMITED',
        paperKeys: [lead.paperKey],
      },
    ],
    evidence: articles.map((a) => ({ statement: a.dek, paperKeys: [a.paperKey] })),
    inferences: [],
    contrasts: [],
    academicOpportunities: [
      {
        question: 'Bir el-nesne şablonu hangi nesne değişimlerine dayanır?',
        hypothesis: 'Benzer temas geometrisine sahip nesnelerde ilk ayar ihtiyacı azalabilir.',
        firstExperiment:
          'Şablonu önceden görülmemiş nesnelerde, aynı görev koşulları altında yeniden sınayın.',
        metrics: ['Başarılı görev oranı', 'Başarısız temas türleri'],
        risks: 'Simülasyon ve gerçek sistemin temas dinamikleri farklı olabilir.',
        paperKeys: [lead.paperKey],
      },
    ],
    industryOpportunities: [],
    development: {
      direction:
        'Bildirimleri kullanılan karşılaştırma tabanıyla birlikte değerlendirmek, sonraki bağımsız deneyleri daha açık tarif etmeye yardımcı olabilir.',
      uncertainties: ['Tam metin veya ek veri incelenmedi.'],
      falsifiers: ['Önceden görülmemiş nesnelerde şablonun yeniden kullanılamaması.'],
    },
    nextStep: {
      action: 'Bir görev ve nesne değişimi için bağımsız tekrar protokolü yazın.',
      measure: 'Önceden belirlenmiş görev başarısı',
    },
    insufficientEvidence: {
      academic: null,
      industry: 'Özetler bir saha pilotu önermek için yeterli değil.',
      synthesis: null,
    },
    teaser: 'Bağımsız bir tekrar, robot etkileşim şablonlarının aktarım sınırını ölçebilir.',
    model: 'qa-offline',
    promptVersion: 'outlook-v4',
  };
  const stories = articles.map((a) => ({
    articleKey: a.key,
    paperKey: a.paperKey,
    format: a.format!,
    topicLabel: a.topicLabel,
    headline: a.headline,
    teaser: a.teaser!,
  }));
  return {
    schemaVersion: 3,
    publicationName: 'PaperMorning',
    issueDate: '2026-11-28',
    issueNumber: 1,
    language: 'tr',
    generatedAt: '2026-11-28T03:00:00.000Z',
    edition: {
      number: 1,
      cadence: 'DAILY',
      coverageDays: 14,
      coverage: { from: '2026-11-14', until: '2026-11-28' },
    },
    cover: { articleKey: lead.key, headline: lead.headline, dek: lead.dek },
    intro: overview.statement,
    articles,
    outlook,
    frontPage: {
      lead: stories[0],
      stories: stories.slice(1),
      overview,
      outlookTeaser: outlook.teaser,
      figures: articles.flatMap((a) =>
        (a.keyFigures ?? []).map((f) => ({ ...f, articleKey: a.key, paperKey: a.paperKey })),
      ),
    },
    toc: [
      ...articles.map((a) => ({ key: a.key, title: a.headline, kind: 'ARTICLE' as const })),
      { key: 'outlook', title: outlook.title, kind: 'OUTLOOK' },
    ],
    editorialNotes: [
      'Yayın öncesi dizgi örneği. Yazılar makale özetleri ve yayın bilgileri üzerinden hazırlandı.',
    ],
  };
}
