# PaperMorning

Bu depo npm workspaces monoreposudur: `apps/server` (NestJS backend), `apps/web` (React + Vite), `packages/api-client` (`contracts/openapi.json`'dan Orval ile üretilir; elle düzenlenmez). Web, API'ye yalnızca üretilmiş istemciyle erişir ve sunucu kaynağını içe aktarmaz. Yayın düzeni ve istemci sözleşmesi için [PaperMorning yayın ve okuma akışı](docs/PUBLICATION_FORMAT.md) belgesini oku. [HTML tasarım referansı](docs/frontend-reference/index.html), `apps/web` için örnek uygulamadır.

- Bir sayının web ve PDF sürümleri aynı dondurulmuş `IssueContentModel` içeriğini okur. Web istemcisi sayıyı mevcut arşiv API'sinden alır ve PDF için yetkili indirme ucuna bağlanır.
- Yeni sayılar `issue-print-v6` şablonunu ve `article-v6` yazım yönergesini kullanır (seçilmiş açık erişim pasajları: [uyarlanabilir kanıt](docs/EVIDENCE.md); kısmi inceleme asla `FULL_TEXT` değildir). PDF şablonuna değişiklik yaparken gerçek Chromium ile bir, üç ve altı makaleli sayıları kontrol et. Geliştirme için `issue:preview` ve `pdf:smoke` komutlarını kullan.
- Yöntem, ölçüm, karşılaştırma ve deney koşullarını verilen kanıtın izin verdiği ölçüde aktar. Kaynak bulgusu, kanıtın sınırları ve PaperMorning yorumları etiketli kalır. Ön baskı ve özet kapsamı her yazıda görünür.
- READY sayıların içeriği ve PDF'i değişmez. Yeni şablonu eski bir sayıyla görmek için salt okunur QA önizlemesini kullan. Yayın ve zamanlayıcı işlemleri için [işletim prosedürlerini](docs/OPERATIONS.md) izle.
