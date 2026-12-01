# PaperMorning — Çok makaleli editoryal hat (article-v5, outlook-v4, issue v3)

PaperMorning, okurun araştırma alanlarında **bu hafta ne olduğunu** yaklaşık 15 dakikada anlatan kişisel bir bilim gazetesidir. Bu sürüm daha derin teknik analiz değil, daha iyi **editoryal muhakeme** ekler. Araştırma hattı (arXiv/OpenAlex, özet + metadata, kural tabanlı eleme, belirsizde Haiku, Sonnet analizi, PostgreSQL önbellek, sayısal ve kanıt denetimleri, checkpoint/kira/fencing, günlük bütçe) aynen korunur. Tam metin ve PDF okuma bu sürümde yoktur.

## Hat

```
 arXiv + OpenAlex ──► keşif ──► kural eleme ──► (belirsizse) Haiku ──► Sonnet analizi (önbellekli)
                                                                              │
             yayın kapsamı: son EDITION_COVERAGE_DAYS gün (7)  ◄──────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │ EDİTÖR (deterministik, LLM yok)│
                    │ • daha önce yayımlananlar ve   │
                    │   aynı çalışmanın sürümleri    │
                    │   (normalize başlık) elenir    │
                    │ • puan = konu önceliği ×       │
                    │   (0.35 ilgi + 0.35 önem +     │
                    │    0.15 güncellik + 0.15 yenilik)│
                    │ • taban: ilgi ≥ 0.30, puan ≥ 0.35│
                    │   (zayıf makaleyle doldurma yok)│
                    │ • konu önceliğine göre sıra    │
                    │   (HIGH 3 / MEDIUM 2 / LOW 1)  │
                    │ • aynı ilk yazar / çok benzer  │
                    │   konu sona bırakılır          │
                    │ • biçim: manşet FULL_PAGE;     │
                    │   malzemesi yeterli en iyi     │
                    │   EDITION_FULL_PAGE_MAX (3)    │
                    │   FULL_PAGE, kalanı HALF_PAGE  │
                    │ • bütçe: kalan günlük bütçeye  │
                    │   sığmayan en düşük sıralı yazı│
                    │   düşer (önce yarım sayfalar)  │
                    └──────────────┬───────────────┘
                                   │ checkpoint (seçim + biçim + puanlar)
                 ┌─────────────────▼─────────────────┐
                 │ Sonnet: her makale için article-v5 │  FULL_PAGE 300–450 kelime
                 │ (biçim, önbellek anahtarının parçası)│  HALF_PAGE 150–220 kelime
                 │ denetim: sayılar, bildirilmeyen     │  (üst sınır; doldurma yok)
                 │ durumlar, "özette ≠ çalışmada",     │
                 │ uzunluk, anahtar rakamlar           │
                 └─────────────────┬─────────────────┘
                                   │ checkpoint (variantIds)
                 ┌─────────────────▼─────────────────┐
                 │ Sonnet: Ufuk Raporu outlook-v4     │  tek çağrı: büyük resim, yükselen
                 │ + haftanın genel görünümü (kapak)  │  yönler, fırsatlar, belirsizlik /
                 └─────────────────┬─────────────────┘  karşı argüman, weekOverview
                                   │ checkpoint (outlook)
                 ┌─────────────────▼─────────────────┐
                 │ sayı içeriği v3 (dondurulur)       │  edition + frontPage + makaleler
                 │ ön sayfa deterministik kurulur     │  + Ufuk Raporu; eski alanlar da dolu
                 └─────────────────┬─────────────────┘
                                   ▼
        A4 PDF (issue-print-v6, onaylı editoryal tasarım)  ·  web/API  ·  e-posta (SMTP)
```

Ek Claude çağrısı yoktur: makale başına bir yazı çağrısı ve sayı başına bir Ufuk Raporu çağrısı (önceki gibi). Ön sayfa, seçilmiş makalelerin kendi alanlarından kurulur.

## Seçim puanları (`apps/server/src/domain/publication/service/editorial.service.ts`)

| Puan | Kaynak | Not |
|---|---|---|
| `relevance` | eleme puanı (0..1) | Konusal uygunluk; kalite değildir |
| `significance` | önbellekteki analiz | Sayısal bulgu +0.30, karşılaştırma +0.25, gerçek dünya/donanım doğrulaması +0.20, bulgu genişliği ≤0.15, hakemli +0.10. Sezgisel ve belgelenmiş; LLM çağrısı yok |
| `recency` | yayın tarihi | Kapsam penceresinde doğrusal |
| `novelty` | okura önceki sayılarda yayımlanan başlıklar | 1 − en yüksek başlık benzerliği (Jaccard) |
| `priorityWeight` | konu önceliği | HIGH 1.0, MEDIUM 0.85, LOW 0.7 |

**Öz ve üst veri (2026-11-29 incelemesi):** Analizin bulguları yalnızca "bulgu yok / öneri tasarımı / desteksiz iddia" ise önem 0'dır (`NO_DEMONSTRATED_FINDINGS`); kuramsal sonuçlar ("we prove …") etkilenmez. 300 karakteri aşan başlık veya özetin başını tekrarlayan başlık (`OVERLONG_TITLE`, `TITLE_DUPLICATES_ABSTRACT`) toplam puanı 0,7 ile çarpar. Kimlik numaralarındaki rakamlar ("F191", "v1.0") ölçülmüş sonuç sayılmaz. Hiçbiri bir makaleyi tek başına reddetmez; bayraklar `scores.flags` içinde görünür.

Puanlar checkpoint'te (`publication_run.checkpoint.selection[].scores`) şeffaflık için saklanır.

## İçerik modelleri

**Makale (article-v5, şema 3)** — `EditorialArticleContent` (`article-variant.model.ts`): `format`, `headline`, `lede`, `context` (yalnızca FULL), `contribution` (yalnızca FULL), `findings`, `whyItMatters`, `limitations`, `keyFigures` (yalnızca FULL, ≤3, sayısal denetimli), `notReported`, `glossary` (yalnızca FULL, ≤3), `teaser`. HTML, CSS, sayfa konumu veya alt başlık yoktur; kaynak bilgisi metadata'dan gelir, modelden değil.

**Ufuk Raporu (outlook-v4, şema 3)** — `synthesis` (büyük resim), `emergingDirections[]` (`kind`: OBSERVATION / HYPOTHESIS / PREDICTION, `evidenceStrength`: STRONG / MODERATE / LIMITED — STRONG yalnızca en az biri hakemli iki ya da daha fazla atıfla korunur, aksi halde deterministik olarak MODERATE'e indirilir), `evidence`, `inferences`, `contrasts` (çok makalede en az iki atıf), akademik ve sektörel fırsatlar, `development` (yön, belirsizlikler, çürütücü koşullar), `weekOverview`, `nextStep`, `teaser`. Her esaslı iddia `paperKeys` taşır.

**Sayı içeriği (şema 3)** — v2'nin tüm alanları korunur, eklenenler isteğe bağlıdır:

```json
{
  "schemaVersion": 3,
  "issueNumber": 3,
  "issueDate": "2026-11-29",
  "edition": {
    "number": 3,
    "coverage": { "from": "2026-11-22", "until": "2026-11-29" },
    "coverageDays": 7,
    "cadence": "DAILY"
  },
  "frontPage": {
    "lead": {
      "articleKey": "a1", "paperKey": "P1", "format": "FULL_PAGE", "topicLabel": "Robotik",
      "headline": "Dil modelleri robot kavrayışında hâlâ zorlanıyor",
      "teaser": "Uzun akıl yürütme bile 3B kavrama pozlarını doğru tahmin etmeye yetmiyor."
    },
    "stories": [
      { "articleKey": "a2", "paperKey": "P2", "format": "FULL_PAGE", "topicLabel": "Robotik",
        "headline": "Benzetimde 470.000 deneme, gerçek dünyaya ne kadar benziyor?",
        "teaser": "Gerçek sahnelerden kurulan bir test ortamı, robot politikalarının değerlendirmesini ucuzlatabilir." },
      { "articleKey": "a3", "paperKey": "P3", "format": "HALF_PAGE", "topicLabel": "Robotik",
        "headline": "Buz üzerinde yürüyen robot", "teaser": "Kaygan zeminde denge için yeni bir kontrol yaklaşımı." }
    ],
    "overview": {
      "statement": "Bu hafta iki çalışma robot politikalarını değerlendirmenin zorluğuna farklı açılardan bakıyor...",
      "paperKeys": ["P1", "P2"]
    },
    "figures": [
      { "articleKey": "a2", "paperKey": "P2", "value": "470.000", "label": "benzetimde değerlendirilen deneme" }
    ],
    "outlookTeaser": "En güçlü fikir: benzetim ile gerçek sonuçlar arasındaki farkı ölçen küçük bir pilot."
  },
  "articles": [
    {
      "key": "a2", "paperKey": "P2", "role": "FEATURE", "format": "FULL_PAGE",
      "headline": "Benzetimde 470.000 deneme, gerçek dünyaya ne kadar benziyor?",
      "dek": "<lede>",
      "body": { "context": "...", "contribution": "...", "findings": "...", "limitations": "..." },
      "whyItMatters": "...",
      "keyFigures": [{ "value": "470.000", "label": "benzetimde değerlendirilen deneme" }],
      "notReported": ["Gerçek robotlardaki deneme sayısı özette belirtilmiyor."],
      "teaser": "...",
      "sections": ["(eski okuyucular için body’den türetilir)"],
      "source": { "title": "...", "publicationStatus": "PREPRINT", "coverage": "ABSTRACT_ONLY", "references": ["..."] }
    }
  ],
  "outlook": { "synthesis": {}, "emergingDirections": [], "weekOverview": {}, "...": "..." }
}
```

Ön sayfa kuralları (`validateIssueContent`): manşet ilk makaledir; her öykü bu sayının gerçek bir makalesine ve onun `paperKey`'ine işaret eder, tekrar etmez, boş teaser taşımaz; rakamlar yalnızca FULL_PAGE makalelerin (sayısal denetimden geçmiş) `keyFigures`'ından kopyalanır; genel görünüm ve Ufuk Raporu yalnızca bu sayının makalelerine atıf yapar. Fiziksel sayfa numaraları içerikte yoktur; renderer belirler.

## Sürümler ve önbellek

| Ne | Önce | Şimdi | Etki |
|---|---|---|---|
| Yazı üretim ayarı | gen-1 (çaba varsayılan, 4000/2000) | **gen-2: `low` çaba, 6000 / 3500** (`article-v6+gen-2`) | İstem metni aynı; parmak izi ve çalıştırma yeniden silahlandırması yazar sürümünü kullanır. Bkz. OPERATIONS §24 |
| Yazı promptu / şeması (sonra) | article-v5 / 3 | **article-v6 / 4** | Seçilmiş tam metin pasajları, açık olumsuz sonuç ayrımı, doğrulama geri bildirimi; parmak izi kanıtı da içerir. Ayrıntı: [EVIDENCE.md](EVIDENCE.md) |
| Yazı promptu / şeması | article-v3 / 2 | **article-v5 / 3** | Parmak izi biçimi de içerir; v3 varyantları yeni sayılarda kullanılmaz. Makaleler okura tekrar edilmediği için pratikte ek maliyet yok |
| Ufuk Raporu doğrulayıcısı | citation-1 (r1: ilk hatada durur) | **citation-1.r2** | Koşul cümleleri olumsuz bulgu değil; atıfsız alanda adıyla anılan makale kendi beyanıyla denetlenir; ihlaller toplanır, taslaklar saklanır, tek hedefli onarım. Parmak izi değişmez. Bkz. OPERATIONS §27 |
| Ufuk Raporu doğrulaması | havuz (tüm özetler birleşik) | **citation-1** | Her iddia atıf yaptığı makalelerin kendi kaynağıyla denetlenir; istem/şema/çaba değişmedi. Bkz. OPERATIONS §26 |
| Ufuk Raporu (sonra) | outlook-v4 / 3 | **outlook-v5 / 4** | Sağlayıcı şema 3'ü gramer boyutu nedeniyle reddetti; düz şema (enum/birleşim yok), aynı rapor modeli ve denetimler, `medium` çaba. Bkz. OPERATIONS §25 |
| Ufuk Raporu | outlook-v3 / 2 | **outlook-v4 / 3** | Yeni raporlar; checkpoint'teki eski sürüm rapor yeniden yazılır (mevcut kural) |
| Sayı içeriği | şema 2 | **şema 3** | Yalnızca isteğe bağlı alanlar; v1/v2 sayıları aynen okunur ve dizilir |
| PDF şablonu (sonra) | issue-print-v5 | **issue-print-v6** | Kaynak üstverisinin baskı sınırları (başlık, yazarlar, yayın yeri, görünen URL, incelenen bölümler; kısaltma işaretli, bağlantılar tam); sığmayan yarım sayfa kendi sayfasına, tam sayfa/kapak sonraki sayfalara devam eder; okunabilir alt sınır (%76) değişmedi. Bkz. OPERATIONS §28 |
| PDF şablonu | issue-print-v3 | **issue-print-v5** | Biçimli makaleler fiziksel A4 dilimlerinde akan paragraflar, "Rakamlarla" kutusu, "Kanıtın sınırları", "Yükselen yönler"; v1/v2 sayıları akış düzeniyle |
| Analiz promptu | değişmedi | değişmedi | Önbellekteki bilimsel analizler korunur, yeniden ödenmez |

Korunanlar: yayımlanmış sayılar ve PDF'leri (veritabanı tetikleyicisi + içerik adresli PDF), analiz önbelleği, teslim kayıtları, tamamlanmış checkpoint'ler. Biçimsiz eski bir checkpoint (v1.2'de yarım kalmış bir çalıştırma) devam ederken biçim rolden türetilir (COVER/FEATURE → FULL_PAGE, BRIEF → HALF_PAGE). Migration yoktur.

## Maliyet (Sonnet 5.5: $2/M girdi, $10/M çıktı)

| Kalem | Gerçekçi tahmin | Bütçe rezervasyonu (en kötü durum) |
|---|---|---|
| FULL_PAGE yazı | ≈ $0.02 | ≈ $0.06–0.07 (4000 çıktı token tavanı) |
| HALF_PAGE yazı | ≈ $0.01 | ≈ $0.04 (2000 çıktı token tavanı) |
| Ufuk Raporu (8 makale) | ≈ $0.05–0.06 | ≈ $0.15–0.20 |
| Yeni analiz (makale başına, önbellekte yoksa) | ≈ $0.015–0.02 | ≈ $0.09 |
| Haiku eleme (gün) | < $0.01 | — |

8 makalelik bir sayı (3 tam + 5 yarım sayfa): yazım ≈ **$0.16**, analizler önbellekte değilse +≈ $0.16 → **≈ $0.30–0.35**. Rezervasyonlar toplamı ≈ $0.6 ile $2'lık günlük bütçeye sığar; sığmazsa en düşük sıralı makaleler sayıdan düşer. Tahmin token sayısı yaklaşımıdır; Geveze'de `llm:usage` ile kalibre edin.
