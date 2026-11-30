# PaperMorning yayın ve okuma akışı

PaperMorning, okuyucunun seçtiği konulardan bir sayı hazırlar. Arayüz, kapak dosyasını, araştırma gündemini ve Ufuk Raporu'nu webde okunabilir biçimde sunar. Üst menü, sayı kapağı ve makale sayfalarında **Baskı PDF’ini indir** bağlantısı bulunur.

## Sunucu sözleşmesi

| Kullanım | Mevcut uç |
| --- | --- |
| Okurun sayı arşivi | `GET /api/issues` |
| Sayı, makaleleri, Ufuk Raporu ve geri bildirim | `GET /api/issues/:id` |
| Baskıya hazır A4 PDF | `GET /api/issues/:id/pdf` |
| Makale veya Ufuk Raporu geri bildirimi | `PUT /api/issues/:id/feedback/:contentKey` |

İstemci, sayının `content.cover.articleKey` ve `content.toc` alanlarından kapağı ve içindekileri kurar. Makale rotası için `/issues/:issueId/articles/:articleKey`, Ufuk Raporu için `/issues/:issueId/outlook` kullanılabilir. Bunlar istemci rotalarıdır. Bir makale, sayının yanıtındaki `content.articles` dizisinden `key` ile seçilir. Rapor `content.outlook` alanından gelir. E-postadaki sayı bağlantısı `PUBLIC_BASE_URL` üzerinden istemcinin `/issues/:id` rotasına gider.

Web okuması ile PDF aynı dondurulmuş `IssueContentModel` verisini kullanır. PDF, yayın hazırlığı sırasında mevcut Chromium üreticisiyle oluşturulur ve `READY` sayıya içerik adresli dosya olarak bağlanır. PDF erişimi sayı sahibiyle sınırlıdır. Webde aynı kökendeki oturum çereziyle mevcut indirme ucuna bağlanılır. Electron istemcisi mevcut masaüstü kimlik doğrulama akışıyla PDF baytlarını alır. V1, V2, V3 ve V4 anlık görüntüleri okunabilir. V3, eski alanları korur ve `edition`, `frontPage` ile makale biçimini ekler. `notReported` ya da raporun `mode` alanı yoksa istemci eski sayıyı karşılamalıdır.

## Editoryal düzen

- Tek makaleli sayı, kapak ve ayrı içindekiler sayfası gerektirmeyen bir araştırma brifingidir.
- Çok makaleli sayı, kapak dosyası ve konu başlıklarına göre dizilmiş tıklanabilir içindekilerle açılır. Uzun araştırma yazıları baskıda iki sütun kullanır. Yeni sayılarda `FULL_PAGE` kendi A4 sayfasına yerleşir, ardışık `HALF_PAGE` yazıları aynı A4 sayfasının üst ve alt yarısını kullanır. Tek kalan kısa yazı üst yarıya yerleşir. Eski sayılar akış düzenini korur. Ufuk Raporu sayıyı kapatır.
- Başlık ve spotun altında yayın durumu, kanıt kapsamı ve özgün kaynak bağlantıları bulunur. Yöntem ile kanıt, mevcut verinin izin verdiği ayrıntıyla açıklanır. Yazarların ölçümleri, bilinmeyenler ve editoryal yorum ayrı etiketlenir. Bilgi miktarı uzunluk hedefiyle belirlenmez.
- Çalışmaların bütünlüğü `sections`, `glossary`, `notReported` ve kaynak bilgisiyle sağlanır. Özetle sınırlı analizler bu kapsamı görünür biçimde taşır. `article-v5`, özete dayalı yöntem ve deney açıklamasını bölüm biçimine göre uyarlar. `article-v6`, gerektiğinde açık erişimli tam metinden seçilmiş birkaç pasajı ekler; bu yazıların `source.coverage` değeri `ABSTRACT_AND_EXCERPTS`, `source.excerpts` alanı incelenen bölüm ve sayfalardır (V4 anlık görüntü, yalnızca ekleme). İstemci bilinmeyen kapsam değerini "tam metin" diye göstermemelidir. Yeni yazım yönergesi yeni yazıların parmak izini değiştirir. `issue-print-v6` yeni PDF dizgisidir: kaynak üstverisi baskıda sınırlandırılır (tam kayıt anlık görüntüde ve API'de kalır), sığmayan yarım sayfa kendi sayfasına alınır, tam sayfa ve Ufuk Raporu sonraki sayfalara devam eder.

## Frontend uygulaması

[28 Kasım sayısının HTML referansı](frontend-reference/index.html) kapak, makale okuma, kaynaklar ve Ufuk Raporu ekranlarını içerir. HTML, CSS ve JavaScript tarayıcıda açılabilir. Örnek PDF düğmesi önizleme sitesindeki dosyayı açar. Üretim istemcisinde düğme ilgili sayının yetkili PDF ucuna bağlanır.

Örnek sayfa düzeni ve okuma davranışı istemciye taşınır. Kapak ve kartlar API'nin sayı verisinden, kaynak ve terim panelleri yazının alanlarından doldurulur. Makalelerde bölüm bağlantıları, yazı boyutu ayarı, okuma ilerlemesi ve sonraki yazıya geçiş bulunur. Referanstaki görseller ve sayısal vurgular örnek sayıya özeldir. Bir sayı için doğrulanmış görsel ya da vurgulanabilir veri bulunmadığında metin ve kaynak düzeni kullanılır.

Şablonu yerelde doğrulamak için `npm run cli -- pdf:smoke` çalıştırılır. Hazır bir sayının mevcut PDF'ine dokunmadan yeni dizgiyi görmek için `npm run cli -- issue:preview --issue <id> --out <yeni-dosya.pdf>` kullanılır.


## Yayın adayı örnekleri

`PM_PRINT_QA_DIR=/tmp/papermorning-rc npm test -- --runTestsByPath test/integration/pdf/print-layout.spec.ts` komutu, test PostgreSQL ve Chromium ortamında, kaynak özeti temelli bir, üç ve altı makaleli örnekleri `PaperMorning-RC-{1,3,6}.pdf` olarak kaydeder. Örnekler iki kez dizilir ve sabit Chromium ile zaman damgaları eşitlendikten sonra bayt düzeyinde karşılaştırılır. Yazı boyutu okunabilir alt sınıra kadar küçültülebilir. Bir dilime bu sınırda da sığmayan içerik açık bir PDF hatası verir. Eski READY sayılar saklanmış PDF'lerinden sunulur.
