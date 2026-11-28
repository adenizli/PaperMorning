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

Web okuması ile PDF aynı dondurulmuş `IssueContentModel` verisini kullanır. PDF, yayın hazırlığı sırasında mevcut Chromium üreticisiyle oluşturulur ve `READY` sayıya içerik adresli dosya olarak bağlanır. PDF erişimi sayı sahibiyle sınırlıdır. Webde aynı kökendeki oturum çereziyle mevcut indirme ucuna bağlanılır. Electron istemcisi mevcut masaüstü kimlik doğrulama akışıyla PDF baytlarını alır. V1 ve V2 snapshot'ları okunabilir. `notReported` ya da raporun `mode` alanı yoksa istemci eski sayıyı karşılamalıdır.

## Editoryal düzen

- Tek makaleli sayı, kapak ve ayrı içindekiler sayfası gerektirmeyen bir araştırma brifingidir.
- Çok makaleli sayı, kapak dosyası ve konu başlıklarına göre dizilmiş tıklanabilir içindekilerle açılır. Uzun araştırma yazıları baskıda iki sütun kullanır. Kısa haberler bir arada akar. Ufuk Raporu sayıyı kapatır.
- Başlık ve spotun altında yayın durumu, kanıt kapsamı ve özgün kaynak bağlantıları bulunur. Yöntem ile kanıt, mevcut verinin izin verdiği ayrıntıyla açıklanır. Yazarların ölçümleri, bilinmeyenler ve editoryal yorum ayrı etiketlenir. Bilgi miktarı uzunluk hedefiyle belirlenmez.
- Çalışmaların bütünlüğü `sections`, `glossary`, `notReported` ve kaynak bilgisiyle sağlanır. Özetle sınırlı analizler bu kapsamı görünür biçimde taşır. `article-v3`, aynı API şemasında yöntem ve deney açıklamasını güçlendirir. Yeni yazım yönergesi yeni yazıların parmak izini değiştirir. `issue-print-v3` yeni PDF dizgisidir.

## Frontend uygulaması

[28 Kasım sayısının HTML referansı](frontend-reference/index.html) kapak, makale okuma, kaynaklar ve Ufuk Raporu ekranlarını içerir. HTML, CSS ve JavaScript tarayıcıda açılabilir. Örnek PDF düğmesi önizleme sitesindeki dosyayı açar. Üretim istemcisinde düğme ilgili sayının yetkili PDF ucuna bağlanır.

Örnek sayfa düzeni ve okuma davranışı istemciye taşınır. Kapak ve kartlar API'nin sayı verisinden, kaynak ve terim panelleri yazının alanlarından doldurulur. Makalelerde bölüm bağlantıları, yazı boyutu ayarı, okuma ilerlemesi ve sonraki yazıya geçiş bulunur. Referanstaki görseller ve sayısal vurgular örnek sayıya özeldir. Bir sayı için doğrulanmış görsel ya da vurgulanabilir veri bulunmadığında metin ve kaynak düzeni kullanılır.

Şablonu yerelde doğrulamak için `npm run cli -- pdf:smoke` çalıştırılır. Hazır bir sayının mevcut PDF'ine dokunmadan yeni dizgiyi görmek için `npm run cli -- issue:preview --issue <id> --out <yeni-dosya.pdf>` kullanılır.
