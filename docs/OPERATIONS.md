# PaperMorning — İşletim prosedürleri (v1.2)

> Operatör için adım adım prosedürler: güncelleme, ücretsiz PDF önizlemesi, kontrollü gerçek yayın, Mailpit ve gerçek SMTP testi, zamanlayıcının kontrollü açılışı. Komutlar Docker Compose kurulumu içindir (`docker compose exec server node dist/bootstrap/cli.js …`); geliştirme ortamında aynı komutlar `npm run cli -- …` ile çalışır.

## 0. Değişmez kurallar

- **READY sayılar değişmez.** Dondurulmuş içerik veritabanı tetikleyicisiyle, PDF baytları içerik adresli anahtar ve SHA-256 ile korunur. Hiçbir prosedür mevcut bir sayıyı yeniden üretmez, silmez veya PDF'ini değiştirmez (2026-11-26 sayısı dahil).
- **Yeni metin = yeni sayı kimliği.** Yeni prompt sürümleriyle (article-v2, outlook-v2) yazılmış metin yalnızca **yeni bir tarih** için hazırlanan sayıda görünür. Eski bir tarihi "yeniden üretmek" için kayıt silinmez; eski önbellek kayıtları da (v1 varyantlar/raporlar) yeni sayılarda kullanılmaz, çünkü parmak izleri prompt/şema sürümünü içerir.
- **Hiçbir şey sessizce açılmaz.** `SCHEDULER_ENABLED`, `MAIL_ENABLED` ve okurun `dailyEmailEnabled` tercihi yalnızca operatörün açık kararıyla değişir. `system:check` etkin durumu sırları yazmadan gösterir.
- **Testler üretim veritabanında çalıştırılmaz.** `npm test` test veritabanının şemasını siler; yalnızca atılabilir bir PostgreSQL'de çalıştırın (README "Testler").

## 1. Çıktı ve çıkış kodları

Her komut stdout'a tek bir JSON belgesi yazar; loglar stderr'dedir. `jq` ile okunabilir:

```bash
docker compose exec -T server node dist/bootstrap/cli.js publication:status --user <u> --date 2026-11-26 | jq .
```

| Kod | Anlam |
|---|---|
| 0 | Tamam (`READY`, `SENT`, `ALREADY_SENT`, `OK`) |
| 1 | Başarısız (`FAILED`, `UNKNOWN`, `ERROR`) |
| 2 | Kullanım hatası |
| 3 | Tasarım gereği bir şey yapılmadı (`SKIPPED`, `NOT_OPTED_IN`, `NOT_READY`, `DISABLED`) |
| 75 | Geçici (`IN_PROGRESS`), sonra tekrar deneyin |

`publication:status` sonraki adımı da söyler: `NONE` (READY), `PREPARE` (şimdi denenebilir), `WAIT` + `at` (geri çekilme veya başka bir worker'ın kirası), `MANUAL` (kalıcı hata ya da deneme hakkı bitti). Geri çekilme süresi `PUBLICATION_RETRY_BACKOFF_MINUTES × 2^(deneme−1)`; deneme hakkı `PUBLICATION_MAX_ATTEMPTS`.

## 2. Sunucu güncellemesi

Önce yayımlanmış sayıların durumunu kaydedin (salt okunur sorgu; eski sürümde `publication:status` henüz yoktur):

```bash
cd <papermorning-dizini>
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT id, issue_date, status, content_hash, pdf_storage_key, pdf_sha256, pdf_size_bytes, published_at FROM issue ORDER BY issue_date, id"' > issues-before.txt
cat issues-before.txt
```

Yedek (veritabanı + PDF arşivi birlikte):

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > ~/papermorning-$(date +%F).dump
docker run --rm --volumes-from "$(docker compose ps -q server)" -v "$HOME":/backup alpine \
  tar czf /backup/papermorning-data-$(date +%F).tgz -C /data .
```

Kod ve imaj:

```bash
git fetch origin && git checkout main && git pull --ff-only
docker compose build server
docker compose up -d
docker compose logs --tail=80 server
```

Logda beklenenler: migration adımı (`No migrations are pending` — bu sürüm şema değiştirmez) ve `PDF template issue-print-v2; Chromium sandbox OFF (explicit, runtime container)`. `.env` içindeki `PDF_CHROMIUM_SANDBOX` satırı artık konteyneri etkilemez (compose sabit `false` kullanır); host için `auto` önerilir.

Geri dönüş: önceki commit'e `git checkout <önceki-sha>` ve `docker compose build server && docker compose up -d`. Şema değişmediği için veritabanı geri dönüşü gerekmez.

## 3. Doğrulama planı (deploy sonrası)

1. **Sağlık ve yapılandırma**

   ```bash
   curl -fsS http://127.0.0.1:3000/api/health
   docker compose exec -T server node dist/bootstrap/cli.js system:check | jq .
   ```

   Beklenen: `runtime: "container"`, `pdf.sandbox` OFF, `scheduler.enabledInServer: false`, `mail.enabled: false` (şu anki üretim ayarı).

2. **Konteynerde PDF duman testi** (veritabanı ve Claude yok):

   ```bash
   docker compose exec -T server node dist/bootstrap/cli.js pdf:smoke; echo "exit=$?"
   ```

3. **Yayımlanmış sayılar değişmedi**

   ```bash
   docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT id, issue_date, status, content_hash, pdf_storage_key, pdf_sha256, pdf_size_bytes, published_at FROM issue ORDER BY issue_date, id"' > issues-after.txt
   diff issues-before.txt issues-after.txt && echo "published issues unchanged"
   docker compose exec -T server node dist/bootstrap/cli.js publication:status --user <okur> --date 2026-11-26 > status-2026-11-26.json
   jq '{state, issue, next}' status-2026-11-26.json
   ```

4. **Ücretsiz önizleme** (bölüm 4) → PDF'i indirip sayfa sayısını ve görünümü kontrol edin. `llm:usage` değişmemeli.

5. **Kontrollü gerçek yayın** (bölüm 5) → yeni tarihli sayı, Claude maliyeti `llm:usage` ile.

6. **Mailpit teslim testi** (bölüm 6) → test okuruna, PDF eki SHA-256 ile karşılaştırılarak.

7. Gerçek SMTP ve zamanlayıcı ancak bu adımlar temizse (bölüm 7–8).

## 4. Ücretsiz PDF önizlemesi (Claude yok, yazma yok)

Mevcut bir sayının **dondurulmuş içeriğini** yeni şablonla geçici bir QA PDF'ine dizer. Claude çağrısı, veritabanı yazması ve depolama yazması yapmaz; yayımlanmış PDF'in checksum'ını yeniden doğrular. PDF her sayfada "QA ÖNİZLEMESİ — yayımlanmış sayı değildir" ibaresi taşır.

```bash
ISSUE_ID=$(jq -r '.issue.id' status-2026-11-26.json)
docker compose exec -T server node dist/bootstrap/cli.js issue:preview --issue "$ISSUE_ID" --out - > ~/preview-2026-11-26.pdf
# JSON özet stderr'de: preview.sha256, published.verifiedUnchanged=true, claudeCalls=0
```

- `--out -` PDF'i stdout'a yazar (konteynerin kök dosya sistemi salt okunurdur). Dizüstüne almak için kendi SSH hedefinizi ve dosya yolunuzu kullanın. Örnek `scp paper-host.example:~/preview.pdf .`.
- `--out` hiçbir zaman `DATA_DIR` içine veya var olan bir dosyanın üzerine yazmaz.
- Önizleme yalnızca yerleşim içindir: metin, sayının yayımlandığı andaki metindir (article-v1). Yeni editoryal kurallar yalnızca yeni sayılarda görünür.
- Veritabanı olmadan, dışa aktarılmış bir anlık görüntü dosyasını dizmek için: `pdf:smoke --snapshot <issue.json> --out -` (örn. `docker compose run --rm --no-deps -T -v "$PWD/qa":/qa:ro server node dist/bootstrap/cli.js pdf:smoke --snapshot /qa/issue.json --out - > qa.pdf`).

## 5. Kontrollü gerçek yayın (yeni tarih)

```bash
docker compose exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
docker compose exec -T server node dist/bootstrap/cli.js publication:status --user <okur> --date <YENİ-TARİH> | jq '{state, next}'
docker compose exec -T server node dist/bootstrap/cli.js publication:prepare --user <okur> --date <YENİ-TARİH> > prepare.json; echo "exit=$?"
jq '{outcome, reason, issueId, retry}' prepare.json
docker compose exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

- `<YENİ-TARİH>` okurun yerel takvimine göre henüz sayısı olmayan bir gündür (ör. 2026-11-28). Yayımlanmış bir tarihi tekrar hazırlamak yalnızca mevcut sayıyı döndürür.
- `exit=0` → READY. PDF'i web arayüzünden veya kimlik doğrulamalı API ile indirin:

  ```bash
  curl -fsS -c jar -H 'Content-Type: application/json' \
    -d '{"identifier":"<okur>","password":"<şifre>"}' http://127.0.0.1:3000/api/auth/login >/dev/null
  curl -fsS -b jar -o issue-<YENİ-TARİH>.pdf http://127.0.0.1:3000/api/issues/<issueId>/pdf
  rm jar
  ```

- `exit=1` → `publication:status` ile `run.errorKind`, `run.errorMessage` ve `next` alanına bakın. `VALIDATION_FAILED` model çıktısının doğrulamadan geçmediğini gösterir (ör. kaynağın bildirmediği bir sonuç); geri çekilme süresi dolunca tekrar deneyin (ücretlidir, günlük bütçe sınırı geçerlidir).
- `exit=75` → başka bir worker çalışıyor; `next.at` sonrasında tekrar bakın.

## 6. Mailpit teslim testi (gerçek okura e-posta yok)

Gerçek okurun teslim kaydını kirletmemek için **ayrı bir test okuru** kullanın (gerçek okurun `dailyEmailEnabled=false` kalır). Test okuru gerçek okurla aynı konu/bilgi düzeyini seçerse hazırlık paylaşılan analiz, varyant ve raporu yeniden kullanır; ek Claude maliyeti olmaz (`llm:usage` ile doğrulayın).

1. Mailpit'i başlatın (yalnızca `127.0.0.1`'e bağlıdır): `docker compose --profile mail-sink up -d mailpit`
2. Web arayüzünden test okuru oluşturun (ör. `pm_mailtest`, `mailtest@example.org`), aynı konuları seçin ve **yalnızca bu okur için** günlük e-postayı açın.
3. Sayıyı hazırlayın ve **tek seferlik** bir CLI konteyneriyle Mailpit'e gönderin (sunucu ve `.env` değişmez):

   ```bash
   docker compose exec -T server node dist/bootstrap/cli.js publication:prepare --user pm_mailtest --date <YENİ-TARİH> | jq '{outcome, issueId}'
   docker compose run --rm --no-deps -T \
     -e NODE_ENV=development -e MAIL_ENABLED=true -e SMTP_HOST=mailpit -e SMTP_PORT=1025 \
     -e SMTP_SECURE=none -e SMTP_ALLOW_INSECURE=true -e SMTP_FROM='PaperMorning <papermorning@example.org>' \
     server node dist/bootstrap/cli.js delivery:send --user pm_mailtest --date <YENİ-TARİH> | jq .
   ```

   `NODE_ENV=development` yalnızca bu tek seferlik süreç içindir: düz metin SMTP (Mailpit) üretim modunda bilerek reddedilir.
4. Doğrulama: `ssh -L 8025:127.0.0.1:8025 paper-host.example` komutunda kendi SSH hedefinizi kullanıp http://127.0.0.1:8025 adresini açın. Tek mesaj, alıcı yalnızca test okuru, ek `PaperMorning-<tarih>.pdf`. Ekin SHA-256'sı `publication:status --user pm_mailtest` çıktısındaki `issue.pdf.sha256` ile aynı olmalı:

   ```bash
   ID=$(curl -s 'http://127.0.0.1:8025/api/v1/search?query=to:"mailtest@example.org"' | jq -r '.messages[0].ID')
   PART=$(curl -s "http://127.0.0.1:8025/api/v1/message/$ID" | jq -r '.Attachments[0].PartID')
   curl -s "http://127.0.0.1:8025/api/v1/message/$ID/part/$PART" | sha256sum
   ```

5. Aynı `delivery:send` komutunu tekrar çalıştırın → `ALREADY_SENT`, Mailpit'te hâlâ tek mesaj.
6. Bitince: `docker compose stop mailpit`. Test okurunun e-posta tercihini kapatın.

Bu test, otomatik testlerde de CI'da Mailpit'e karşı çalışır (`apps/server/test/integration/mail/mailpit-delivery.spec.ts`).

## 7. Gerçek SMTP ile uçtan uca test (sağlayıcı seçildikten sonra)

> v1.2: ayrıntılı ve güncel prosedür §13–§14'tedir (`mail:verify`, `mail:test`).

1. `.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` (`starttls`/587 veya `tls`/465), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` (sağlayıcıda doğrulanmış gönderen), `MAIL_ENABLED=true`. `SCHEDULER_ENABLED=false` kalır.
2. `docker compose up -d` (yeniden başlatma), sonra `system:check` → `mail.enabled: true`, `smtpHostConfigured: true`, `security` beklenen değer.
3. Test okurunun adresini operatörün erişebildiği gerçek bir posta kutusu yapın; yalnızca o okurda günlük e-posta açık olsun.
4. `delivery:send --user <test-okuru> --date <READY-TARİH>` → `SENT` ve `providerMessageId`. Posta kutusunda ek dahil kontrol edin (spam klasörü dahil). SMTP kabulü gelen kutusuna ulaşmanın kanıtı değildir.
5. `UNKNOWN` dönerse otomatik tekrar yoktur: sağlayıcı panelini kontrol edip `delivery:resolve --delivery <id> --as SENT|RETRY`.

## 8. Zamanlayıcının kontrollü açılışı

> v1.2: son prosedür §16, durdurma/geri alma §17.

1. Önce plan (hiçbir şey yapmaz): `scheduler:plan --at <yarın 06:00 yerel saatin UTC karşılığı>` → okur başına `WOULD_PREPARE`/`NOT_DUE` ve teslim kararı.
2. **Aşama A — yalnızca hazırlık:** `.env` → `SCHEDULER_ENABLED=true`, `MAIL_ENABLED=false`; `docker compose up -d`. Ertesi sabah `publication:status` ve `llm:usage` ile hazırlığı ve maliyeti kontrol edin. Okurların `dailyEmailEnabled=false` olduğu sürece e-posta gitmez.
3. **Aşama B — tek okurla e-posta:** gerçek SMTP doğrulandıktan sonra `MAIL_ENABLED=true` ve yalnızca bir okurda günlük e-postayı açın. 08:00 yerel saatte tek e-posta beklenir; `delivery:send` aynı gün için tekrar göndermez.
4. **Geri alma:** `SCHEDULER_ENABLED=false` (ve/veya `MAIL_ENABLED=false`) → `docker compose up -d`. Kayıtlar korunur; yarım kalan hazırlıklar bir sonraki çalıştırmada kaldığı yerden devam eder.

Zamanlayıcı yalnızca tek sunucu sürecinde çalışır; CLI süreçleri hiçbir zaman zamanlayıcı çalıştırmaz.

## 9. Sorun giderme

- `Chromium sandboxing failed!` → konteynerde sandbox açık kalmış. `system:check` → `pdf.sandbox`. Compose kurulumunda değer sabittir (`false`); imajı compose dışında çalıştırıyorsanız `PDF_CHROMIUM_SANDBOX`'ı kaldırın veya `auto` yapın. Konteyner içinde açık `true` açılışta reddedilir.
- `publication:prepare` → `exit=1`, `retry.errorKind=NOT_CONFIGURED` → `ANTHROPIC_API_KEY` eksik.
- `exit=1`, `retry.errorKind=BUDGET_EXCEEDED` → günlük bütçe (`LLM_DAILY_BUDGET_USD`, UTC günü) doldu; `llm:usage`.
- PDF yer imleri (bookmark) aynı başlığı iki kez gösteriyorsa: Linux'taki Chromium, sayfaya taşınan başlıkları yer imi başlığında tekrarlar. Renderer bunu bayt güvenli biçimde onarır (`apps/server/src/service/pdf/pdf-outline.ts`); eski şablonla üretilmiş yayımlanmış PDF'ler değiştirilmez.

## 10. Doğrulama hatasından (`VALIDATION_FAILED`) sonra devam

Sayısal denetim (`apps/server/src/common/text/numeric-claims.ts`) sayıları **değerle** karşılaştırır: kaynaktaki "Thirty-two" çıktıdaki "32"yi, "470,000" Türkçe "470.000" ve "470 bin"i karşılar; "470" tek başına, "33", "1.200" (kaynak "1.2") veya "%75" (kaynak "%15–60") yine reddedilir. Hata mesajı alanı ve yakın metni gösterir: `numbers not present in the analysis/abstract: 470 [sections[evidence].body: "…470 deneme koşusunu…"]`.

Sayıya yapışık harfler türüne göre okunur ve kaynakta **aynı türden** kanıt ister: Türkçe "3B" (üç boyutlu) ile "3D", "3 boyutlu", "three-dimensional" boyuttur; "7B parametre" milyardır. Türkçe "nB" bağlamla ayrılır ("parametre", "token", "$" → milyar; "poz", "görüntü", "nokta bulutu" … → boyut; aksi halde iki okuma da kendi kanıtıyla). Kaynaktaki "3D", "3 milyar"ı veya "3B parametre"yi desteklemez; "128-dimensional", "128 görev"i desteklemez. Ayrık "4 K" ve "300 kelvin" açık sıcaklıktır: yalnızca kaynaktaki kelvin kanıtıyla desteklenir (küçük sayı toleransı yok, "300 tasks" desteklemez); bitişik "4K" binlik veya kelvin olabilir, her okuma kendi kanıtını ister. Kalan, bilerek katı bırakılan belirsizlikler (molar "M", tesla/trilyon "T", "4K video") `numeric-claims.ts` başında listelenmiştir.

Bu paragraf sayı doğrulama düzeltmesinin yayımlandığı zamanki davranışı anlatır. Güncel sürüm `article-v5` ve `outlook-v4` kullanır. Eski yazı promptuyla başarısız olmuş varyantlar artık aynı parmak iziyle denenmez. `ops:status` bunlar için `retryEligible: false` gösterir. Veritabanı değişikliği, checkpoint sıfırlama veya kayıt silme gerekmez.

- **Yazı varyantı** (`article_variant`, `FAILED`, `retryable=true`): bir sonraki hazırlıkta aynı satır yeniden talep edilir, koşul `attempt_count < 3`. Reddedilen çıktı saklanmadığı için bu **bir** yeni Claude yazı çağrısıdır; tamamlanmış diğer varyantlar, analizler ve seçim yeniden ödenmez.
- **Sayı çalıştırması** (`publication_run`): `WRITING` checkpoint'inden devam eder, `checkpoint.selection` korunur. Koşul: `attempt_count < PUBLICATION_MAX_ATTEMPTS` (varsayılan 5) ve `next_attempt_at` geçmiş olmalı (geri çekilme `10 dk × 2^(deneme−1)`).
- **Analiz** (`paper_analysis`, `FAILED`): aynı satırda `attempt_count < 3` iken, makaleyi aday olarak yeniden içeren sonraki bir `research:run` tarafından denenir. Aynı tarih için tamamlanmış bir araştırma çalıştırması tekrar çalışmaz.

Deploy'dan sonra, hiçbir şey değiştirmeden durumu okuyun:

```bash
docker compose exec -T server node dist/bootstrap/cli.js publication:status --user <u> --date 2026-11-28 | jq .
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
  SELECT issue_date, status, stage, attempt_count, retryable, next_attempt_at, error_kind, left(error_message, 200) AS error
    FROM publication_run WHERE issue_date = '"'"'2026-11-28'"'"';
  SELECT left(generation_fingerprint, 12) AS fp, status, attempt_count, retryable, prompt_version, error_kind, left(error_message, 200) AS error
    FROM article_variant WHERE status <> '"'"'COMPLETED'"'"' ORDER BY updated_at DESC LIMIT 10;
  SELECT id, status, attempt_count, retryable, error_kind, left(error_message, 200) AS error
    FROM paper_analysis WHERE status = '"'"'FAILED'"'"' ORDER BY updated_at DESC LIMIT 10;"'
```

Karar:

| Durum | Yapılacak |
|---|---|
| Çalıştırma `attempt_count < 5`, varyant `attempt_count < 3`, `retryable=true` | `publication:status` `PREPARE` diyorsa (veya `WAIT` ise `at` zamanından sonra) `publication:prepare --user <u> --date 2026-11-28`. Beklenen: `READY`, `retry` yok; çalıştırmanın `attempt_count`'u bir artar, varyant satırı aynı kalır (`attempt_count` +1, `COMPLETED`). |
| Logdaki varyant kimliği (`Article variant c8312969b88e failed`) | `fp` sütunu logdaki 12 karakterle eşleşir. Yazılar seçim sırasıyla tek tek yazılır ve ilk hatada çalıştırma durur: bir varyantın `attempt_count`'u, çalıştırmanın değil **o varyantın** kaç kez yazıldığıdır. |
| Varyant `attempt_count = 3` (deneme hakkı bitti) | Çalıştırma her denemede aynı hatayla `WRITING`'de başarısız olur ve çalıştırma hakkını tüketir: **`publication:prepare` çalıştırmayın.** Aynı makale aynı düzey için seçildiği sürece sonraki tarihler de etkilenir. Elle SQL ile sıfırlamayın; operatör kararı gerekir (ayrı, denetimli bir değişiklik). |
| `publication:status` `MANUAL` | Çalıştırma hakkı bitmiş veya hata kalıcı: tarihi yeniden üretmeyin, yeni sayı yeni tarihtir (bkz. §0). |

article-v6'dan itibaren (§21): yeni yazı sürümü yeni parmak izi demektir, eski sürümde hakkı biten varyant yeni yazıyı engellemez. Eski sürümde deneme hakkını bitirmiş ama yeniden denenebilir bir çalıştırma, yeni sürümde **bir kez** yeni deneme hakkı alır; `publication:status` bunu `PREPARE` ve "starts a fresh attempt budget" olarak gösterir. Çalıştırmanın tamamladığı yazılar yeniden yazılmaz; reddedilen yazının hata mesajı sonraki denemeye düzeltme rehberi olarak verilir.


## 11. v1.2 güncellemesi (Geveze)

v1.2 şema değiştirmez (migration yok). Prompt sürümleri `article-v3` / `outlook-v3`, PDF şablonu `issue-print-v3` olur. Yayımlanmış sayılar ve PDF'leri değişmez.

**Ne zaman:** hazırlığı süren bir sayı yokken (ör. 08:00'den sonra veya akşam). Yarım kalmış bir çalıştırma güncellemeden sonra devam ederse, yeni prompt sürümü yeni parmak izi demektir: o sayının yazıları v3 ile yeniden yazılır (ücretli). Önce kontrol edin:

```bash
cd <papermorning-dizini>
docker compose exec -T server node dist/bootstrap/cli.js publication:status --user <okur> --date "$(TZ=Europe/Istanbul date +%F)" | jq '{state, next}'
```

`state` `READY` veya `NOT_STARTED` olmalı. Sonra §2'deki adımlar (yayımlanmış sayıların listesi → `issues-before.txt`, `pg_dump` + `/data` yedeği) ve:

```bash
git fetch origin && git checkout main && git pull --ff-only
git log --oneline -1                      # beklenen: v1.2 birleştirme commit'i
docker compose build server
docker compose up -d
docker compose logs --tail=80 server | grep -E "migrations|PDF template|Nest application successfully started"
```

Beklenen: `No migrations are pending`, `PDF template issue-print-v3; Chromium sandbox OFF (explicit, runtime container)`.

Doğrulama (hiçbiri Claude çağırmaz, e-posta göndermez):

```bash
docker compose exec -T server node dist/bootstrap/cli.js system:check | jq '{scheduler, mail, llm: {dailyBudgetUsd: .llm.dailyBudgetUsd}, pdf}'
docker compose exec -T server node dist/bootstrap/cli.js pdf:smoke | jq '{outcome, template, pages}'
docker compose exec -T server node dist/bootstrap/cli.js ops:status | jq '{scheduler, mail, llm}'
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT id, issue_date, status, content_hash, pdf_storage_key, pdf_sha256, pdf_size_bytes, published_at FROM issue ORDER BY issue_date, id"' > issues-after.txt
diff issues-before.txt issues-after.txt && echo "published issues unchanged"
```

Beklenen: `scheduler.enabledInServer: false`, `mail.enabled: false`, `dailyBudgetUsd: 2`, `pdf:smoke` `OK` ve `issue-print-v3`, `diff` çıktısız. 2026-11-26 ve 2026-11-28 sayıları aynen kalır.

## 12. Günlük durum: `ops:status`

Tek salt okunur komut; yazmaz, Claude çağırmaz, e-posta göndermez:

```bash
docker compose exec -T server node dist/bootstrap/cli.js ops:status | jq .
docker compose exec -T server node dist/bootstrap/cli.js ops:status --user <okur> | jq '.readers[0] | {issueDate, localTime, state: .today.state, next: .today.next, nextPreparationAt, nextDeliveryAt, latestReady, latestSent}'
```

| Alan | Anlamı |
|---|---|
| `scheduler.enabledInServer`, `mail.enabled` | Sunucunun gerçek ayarı (CLI kendi sürecinde zamanlayıcıyı hep kapatır; burada gösterilen sunucunun değeridir) |
| `llm` | UTC günü bütçesi: `spentUsd` (kesinleşen), `inFlightUsd` (süren çağrıların en kötü durum rezervasyonu), `remainingUsd`, `resetsAt` (UTC gece yarısı = 03:00 İstanbul) |
| `readers[].issueDate`, `localTime` | Okurun yerel "bugün"ü ve saati (sayı kimliği budur) |
| `readers[].preparationWindow` | Otomatik hazırlığın çalıştığı aralık (06:00 → 08:00 + geç pencere) |
| `readers[].nextPreparationAt`, `nextDeliveryAt` | Bir sonraki 06:00 ve 08:00'in UTC karşılığı (DST dahil) |
| `readers[].today` | `publication:status` ile aynı: `state`, `run` (deneme, hata, bir sonraki deneme), `delivery`, `next.action` (`NONE`/`PREPARE`/`WAIT`/`MANUAL`) |
| `readers[].latestReady`, `latestSent` | En son READY sayı ve en son gönderilen e-posta |
| `failures.analyses`, `articleVariants`, `outlooks` | Son başarısız üretimler: `attempts`/`maxAttempts`, `retryEligible` (yeniden denenecek mi: tekrar denenebilir, hak var, güncel prompt sürümü), hata türü ve kısaltılmış mesaj |
| `failures.deliveries` | `FAILED`/`UNKNOWN` teslimler ve sıradaki adım (`AUTOMATIC_RETRY`, `NONE`, `OPERATOR_RESOLVE`) |

Zamanlayıcı logları: `docker compose logs --since 24h server | grep -E "DailyPublicationScheduler|DeliveryService|Article variant|Outlook"` → `Issue <okur>/<tarih> READY (<id>)`, `Delivery <okur>/<tarih> SENT`, başarısızlıkta deneme numarası ve bir sonraki denemenin zamanı.

## 13. SMTP yapılandırması (Geveze)

Sağlayıcı seçimi operatöre aittir; kimlik bilgileri yalnızca Geveze'deki `.env` dosyasında durur (repo'ya, GitHub'a, sohbete veya loglara girmez). Kişisel pilot için önerilen: **Gmail + uygulama şifresi** (ücretsiz, günde yüzlerce ileti, TLS). Alan adınız varsa bir işlem e-postası sağlayıcısı (Brevo, Postmark, Amazon SES) teslim edilebilirlik için daha iyidir.

**A) Gmail (önerilen pilot):** Google hesabında 2 adımlı doğrulama açık olmalı → Hesap → Güvenlik → Uygulama şifreleri → "PaperMorning" adlı 16 karakterlik şifre. Gönderen adres o Gmail adresi olmalı (Gmail başka bir `From`'u yeniden yazar).

```dotenv
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=tls
SMTP_USER=<gmail-adresiniz>
SMTP_PASSWORD=<16 karakterlik uygulama şifresi, boşluksuz>
SMTP_FROM=PaperMorning <gmail-adresiniz>
SMTP_REPLY_TO=
SMTP_ALLOW_INSECURE=false
MAIL_ENABLED=false
```

**B) İşlem e-postası sağlayıcısı (ör. Brevo):** sağlayıcıda gönderen adresi/alan adını doğrulayın (SPF/DKIM). `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`, `SMTP_SECURE=starttls`, `SMTP_USER`/`SMTP_PASSWORD` sağlayıcının SMTP kimlik bilgileri, `SMTP_FROM` doğrulanmış gönderen. Postmark: `smtp.postmarkapp.com`, 587, `starttls`; Amazon SES: `email-smtp.<bölge>.amazonaws.com`, 587, `starttls`.

Kurulum:

```bash
cd <papermorning-dizini>
cp .env .env.bak-$(date +%F) && chmod 600 .env .env.bak-*
nano .env                      # yukarıdaki satırları girin; şifreyi komut satırına/geçmişe yazmayın
docker compose up -d           # .env değişince sunucu konteyneri yeniden oluşturulur
docker compose exec -T server node dist/bootstrap/cli.js system:check | jq '.mail'
docker compose exec -T server node dist/bootstrap/cli.js mail:verify | jq .; echo "exit=$?"
```

- `system:check` sırları yazmaz: yalnızca `smtpHostConfigured`, `authConfigured`, `fromConfigured`, `security`.
- `mail:verify` sunucuya bağlanır, TLS'i (sertifika doğrulamalı, en az TLS 1.2) ve AUTH'u dener, **ileti göndermez**; `MAIL_ENABLED=false` iken de çalışır. `exit=0` → hazır. `exit=1` → `error` alanı (şifresiz): `EAUTH` kimlik bilgisi, `ETIMEDOUT`/`ECONNECTION` port engeli (bazı sunucular 465/587 çıkışını kapatır), `ESOCKET`/sertifika TLS ayarı.
- `docker compose config` çıktısı sırları içerir; paylaşmayın.
- Üretimde düz metin SMTP (`SMTP_SECURE=none`) ve `SMTP_ALLOW_INSECURE=true` reddedilir.

## 14. Kontrollü test e-postası

**Adım 1 — sentetik ileti (okur ve sayı yok, veritabanı yazması yok):** `MAIL_ENABLED=true` gerekir; zamanlayıcı kapalı kaldığı sürece hiçbir şey otomatik gönderilmez.

```bash
sed -i 's/^MAIL_ENABLED=.*/MAIL_ENABLED=true/' .env && grep -E '^(MAIL_ENABLED|SCHEDULER_ENABLED)=' .env
docker compose up -d
docker compose exec -T server node dist/bootstrap/cli.js mail:test --to <kendi-adresiniz> | jq .; echo "exit=$?"
```

Beklenen: `outcome: "SENT"`, `messageId`, `attachment.sha256`, `databaseWrites: 0`. Posta kutusunda (spam dahil): konu `PaperMorning SMTP testi — çğıöşü ÇĞİÖŞÜ`, gövdede aynı harfler, ekte `PaperMorning-SMTP-testi.pdf` (her sayfada "PDF duman testi" etiketi ve Türkçe harfler). `--to` tek bir düz adres kabul eder; liste veya `İsim <adres>` reddedilir.

**Adım 2 — gerçek sayı, tek okur:** kendi hesabınızda günlük e-postayı açın ve READY bir sayıyı (ör. 2026-11-28) gönderin. Sayı ve PDF değişmez; yalnızca bir `email_delivery` kaydı oluşur.

```bash
curl -fsS -c jar -H 'Content-Type: application/json' \
  -d '{"identifier":"<okur>","password":"<şifre>"}' http://127.0.0.1:3000/api/auth/login >/dev/null
curl -fsS -b jar http://127.0.0.1:3000/api/preferences > prefs.json
jq '{language: .reader.language, timezone: .reader.timezone, dailyEmailEnabled: true, topics: [.topics[] | {topicKey, priority, knowledgeLevel}]}' prefs.json > prefs-on.json
curl -fsS -b jar -X PUT -H 'Content-Type: application/json' --data @prefs-on.json http://127.0.0.1:3000/api/preferences | jq '{reader}'
rm jar
docker compose exec -T server node dist/bootstrap/cli.js delivery:send --user <okur> --date 2026-11-28 | jq .; echo "exit=$?"
docker compose exec -T server node dist/bootstrap/cli.js delivery:send --user <okur> --date 2026-11-28 | jq '{outcome}'   # ALREADY_SENT
```

`timezone` `Europe/Istanbul` olmalı (`jq '.reader.timezone' prefs.json`). Beklenen: ilk gönderim `SENT` (exit 0), ikincisi `ALREADY_SENT`; posta kutusunda tek ileti, konu `PaperMorning · 28 Kasım 2026 — <kapak başlığı>`, ek `PaperMorning-2026-11-28.pdf`. Ekin SHA-256'sı `publication:status --user <okur> --date 2026-11-28 | jq -r .issue.pdf.sha256` ile aynı olmalı (`sha256sum PaperMorning-2026-11-28.pdf`).

`UNKNOWN` (exit 1) → otomatik tekrar yok; sağlayıcının gönderilenler/aktivite panelini kontrol edip `delivery:resolve --delivery <id> --as SENT|RETRY`. Test bitince zamanlayıcıyı açana kadar `MAIL_ENABLED=false` yapabilirsiniz (§16).

## 15. Kontrollü çok makaleli yayın (gerçek üretim)

Amaç: aynı alanda en az üç farklı çalışmalı bir sayıyı, zamanlayıcıyı açmadan, elle hazırlamak. Bu, o tarihin gerçek sayısıdır (yeni metin = yeni tarih); sonraki sabah zamanlayıcı hazır sayıyı yeniden üretmez.

**Maliyet tahmini** (Sonnet 5.5, $2/M girdi, $10/M çıktı): analiz ≈ $0.02, yazı ≈ $0.04–0.05, çok makaleli Ufuk Raporu ≈ $0.05–0.07, Haiku eleme ≈ $0.003/gün. 3 yeni makaleli sayı ≈ **$0.25–0.35**, 6 makaleli ≈ **$0.45–0.60**; her `VALIDATION_FAILED` yeniden denemesi bir yazı daha (≈ $0.05). $2 günlük bütçe yeterlidir ve aşılamaz. Gerçek değeri 2026-11-28'in maliyetiyle kalibre edin: `llm:usage --date 2026-11-28`. Pilot için sayı başına makale sayısını sınırlamak isterseniz `.env`'de `PUBLICATION_MAX_ARTICLES=4`.

```bash
D=2026-11-29                       # okurun henüz sayısı olmayan bir sonraki yerel tarihi
docker compose exec -T server node dist/bootstrap/cli.js ops:status --user <okur> | jq '{llm, today: .readers[0].today.state}'
docker compose exec -T server node dist/bootstrap/cli.js research:run --topics robotics --date $D | jq '.runs[] | {status, counts}'
docker compose exec -T server node dist/bootstrap/cli.js publication:prepare --user <okur> --date $D > prepare-$D.json; echo "exit=$?"
jq '{outcome, reason, issueId, retry}' prepare-$D.json
docker compose exec -T server node dist/bootstrap/cli.js llm:usage --date "$(date -u +%F)" | jq '.usage'
```

- `research:run` önce adayları bulur ve analiz eder (`counts.candidates`, `analyzed`, `reused`); `publication:prepare` bunu zaten yapar, önden çalıştırmak yalnızca aday sayısını görmek içindir. Daha önce bu okura yayımlanmış makaleler (ve aynı başlıklı ön baskı/dergi sürümleri) seçilmez. Son 7 günde 3'ten az uygun çalışma varsa sayı daha az makale içerir; bu bir hata değildir.
- `exit=1` → `publication:status --user <okur> --date $D | jq '{run, next}'`. Bir yazı başarısızsa tamamlanan yazılar ve analizler korunur; `next.at` sonrasında aynı `publication:prepare` komutu kaldığı yerden devam eder (yalnızca eksik yazı yeniden yazılır).

İnceleme (PDF'i §5'teki gibi indirin):

```bash
docker compose exec -T server node dist/bootstrap/cli.js publication:status --user <okur> --date $D | jq '{state, issue: .issue.id, pages: .issue.pdf}'
```

PDF kontrol listesi: kapakta "Bu sayıda" içindekiler listesi; her makale ayrı başlıkla ve kaynak kartıyla; yer imleri (bookmarks) her makaleye ve Ufuk Raporu'na gidiyor; "Özette belirtilmeyenler" kutuları; Ufuk Raporu'nda **İlişki/Uyuşma/Ayrışma** maddeleri en az iki makaleye atıf yapıyor, "Boşluk:" maddeleri belirsizliklerde, "alan uzlaştı" gibi genelleme yok; her atıf (P1, P2, …) bu sayının bir makalesine karşılık geliyor; özette olmayan bir konu "bu çalışmada ele alınmıyor" değil "özette ele alınmıyor" diye yazılmış.

## 16. Zamanlayıcının üretimde açılması (son prosedür)

**Önkoşullar:** §11 doğrulaması temiz; `mail:verify` exit 0; §14 iki adım da tamam; §15 sayısı READY ve incelendi; `ops:status` → `failures` içinde `retryEligible` bekleyen kritik bir kayıt yok; okurun `timezone`'u `Europe/Istanbul`; `.env`'de `LLM_DAILY_BUDGET_USD=2`, `SCHEDULER_PREPARE_LOCAL_TIME=06:00` (teslim 08:00 sabittir), `SCHEDULER_LATE_WINDOW_MINUTES=120`.

Kurallar (kodda sabit): hazırlık her dakika denetlenir ve yerel 06:00'dan 08:00 + geç pencereye (10:00) kadar otomatik çalışır; READY sayı yeniden hazırlanmaz; e-posta yalnızca READY ve doğrulanmış PDF'li sayı için, yalnızca açık abone okura, okur/gün başına en fazla bir kez gider. 08:00'de hazır değilse gecikme kaydedilir ve 10:00'a kadar hazır olursa geç gönderilir; 10:00'dan sonra o gün için otomatik hazırlık ve e-posta yoktur (sayı CLI ile web için hazırlanabilir). Kesinti sonrası: sunucu geri geldiğinde o günün penceresi açıksa kaldığı yerden devam eder; geçmiş günler otomatik telafi edilmez. Bütçe dolarsa Claude'a istek gitmez, deneme geri çekilmeyle en fazla `PUBLICATION_MAX_ATTEMPTS` kez yapılır. `UNKNOWN` teslim asla otomatik tekrarlanmaz.

**Aşama A — yalnızca hazırlık (1–2 gün):** okurun günlük e-postası kapalı (§14 adım 2'deki `jq`'da `dailyEmailEnabled: false`).

```bash
docker compose exec -T server node dist/bootstrap/cli.js scheduler:plan --at "$(date -u -d "$(TZ=Europe/Istanbul date -d 'tomorrow 06:00' --iso-8601=seconds)" +%FT%TZ)" | jq '.readers'
sed -i 's/^SCHEDULER_ENABLED=.*/SCHEDULER_ENABLED=true/' .env && grep -E '^(SCHEDULER_ENABLED|MAIL_ENABLED|LLM_DAILY_BUDGET_USD|SCHEDULER_PREPARE_LOCAL_TIME)=' .env
docker compose up -d
docker compose exec -T server node dist/bootstrap/cli.js ops:status | jq '{scheduler, readers: [.readers[] | {user, nextPreparationAt, nextDeliveryAt}]}'
```

Ertesi sabah ~06:30 ve ~08:05: `ops:status --user <okur>` → `today.state: READY`, `llm.spentUsd` beklenen aralıkta; loglarda `Issue <id>/<tarih> READY`.

**Aşama B — e-posta:** `MAIL_ENABLED=true` (`docker compose up -d`) ve okurun günlük e-postasını açın (§14 adım 2, `dailyEmailEnabled: true`). Ertesi gün 08:00'de tek e-posta beklenir; 08:05'te `ops:status` → `latestSent.issueDate` bugünün tarihi, loglarda `Delivery <okur>/<tarih> SENT`.

Zamanlayıcı tek sunucu sürecinde çalışır. Yanlışlıkla iki sunucu çalışsa bile hazırlık, render ve e-posta PostgreSQL claim'leriyle okur/gün başına bir kez yapılır (test edildi); yine de tek sunucu çalıştırın.

## 17. Geri alma ve acil durdurma

| Amaç | Komut | Etki |
|---|---|---|
| Bir okura e-postayı hemen durdur (yeniden başlatmasız) | §14 adım 2, `dailyEmailEnabled: false` | Bir sonraki dakikadan itibaren o okura gönderim yok |
| Tüm e-postayı durdur | `sed -i 's/^MAIL_ENABLED=.*/MAIL_ENABLED=false/' .env && docker compose up -d` | Teslimler `DISABLED`; hazırlık sürer |
| Zamanlayıcıyı durdur | `sed -i 's/^SCHEDULER_ENABLED=.*/SCHEDULER_ENABLED=false/' .env && docker compose up -d` | Otomatik hazırlık/e-posta yok; CLI çalışır |
| Tüm Claude harcamasını durdur | `sed -i 's/^LLM_DAILY_BUDGET_USD=.*/LLM_DAILY_BUDGET_USD=0/' .env && docker compose up -d` | Her istek bütçe kontrolünde reddedilir (`BUDGET_EXCEEDED`), ücret yok |
| Her şeyi durdur | `docker compose stop server` | Veritabanı ve PDF'ler korunur; yarım işler kira süresi dolunca devam eder |
| Belirsiz teslim | `delivery:resolve --delivery <id> --as SENT\|RETRY` | Operatör kararı; otomatik tekrar yok |

**Kod geri dönüşü (v1.2 → v1.1.x):** şema aynı olduğu için veritabanı geri dönüşü gerekmez; v1.2 ile üretilmiş sayılar eski kodla da okunur.

```bash
git log --oneline -3                       # v1.2 birleştirmesinden önceki commit (69f965a: PR #22 birleştirmesi)
git checkout 69f965a
docker compose build server && docker compose up -d
docker compose exec -T server node dist/bootstrap/cli.js system:check | jq '{scheduler, mail}'
```

Geri dönüşten sonra yeni sayılar yine v2 promptlarıyla yazılır; v3 ile yazılmış varyantlar yeniden kullanılmaz (parmak izi farklı). Yedekten geri yükleme yalnızca veri kaybında gerekir (`pg_restore` + `/data` arşivi, §2).

## 18. Bilinen sınırlar ve sonraki kilometre taşları

Sınırlar:

- Analiz yalnızca özete dayanır; yazılar bunu açıkça belirtir. Özetin söylemediği hiçbir şey hakkında hüküm verilmez, bu da bazı sınırların "özette belirtilmiyor" olarak kalması demektir.
- "Özette yok ≠ çalışmada yok" denetimi Türkçe ve kalıp tabanlıdır: farklı bir ifadeyi kaçırabilir veya nadiren meşru bir cümleyi reddedebilir (tekrar denenebilir `VALIDATION_FAILED`, bir yazı maliyeti). İngilizce iç analiz metni bu denetimden geçmez; okura giden metin geçer.
- Aynı çalışmanın tespiti normalize başlık eşitliğine dayanır (başlığı değişmiş sürümler ayrı sayılabilir); çeşitlilik yalnızca ilk yazara bakar.
- Sayıdaki makale sayısı araştırma bulgusuna bağlıdır; üç makale garanti edilemez.
- SMTP kabulü gelen kutusuna ulaşmanın kanıtı değildir; geri dönen (bounce) ileti takibi yoktur. SPF/DKIM sağlayıcı tarafında yapılandırılır.
- Bütçe günü UTC'dir (03:00 İstanbul). Rezervasyonlar en kötü durum maliyetiyle yapılır; gün sonunda gerçek harcama bütçenin biraz altında kalsa da yeni çağrı reddedilebilir.
- Zamanlayıcı çözünürlüğü bir dakikadır; 10:00'dan sonra o gün için otomatik iş yapılmaz.
- Türkçe sayı kelimeleri sayısal denetimde okunmaz; bilerek katı bırakılan birim belirsizlikleri §10'da.

Sonraki kilometre taşları (bu sürümde yok):

1. **Tam metin analizi:** açık erişimli PDF/HTML'den tam metin, `FULL_TEXT` kapsamı (şablon ve denetimler hazır: "Makalede belirtilmeyenler", tam metinde kapsam denetimi devre dışı).
2. **Geri bildirime dayalı kişiselleştirme:** mevcut `feedback` kayıtlarını konu önceliği ve seçim sıralamasına yansıtmak.
3. Bounce/şikâyet takibi ve teslim edilebilirlik raporu.

## 19. Çok makaleli gazete sayısı: kontrollü Geveze testi (article-v5)

Hat ve modeller: [docs/EDITORIAL.md](EDITORIAL.md). Bu sürüm teslim takvimini değiştirmez (yayın günlüktür, kapsam penceresi 7 gündür). Zamanlayıcı ve e-posta bu test için açılmaz; e-posta gönderilmez.

**Önkoşul:** v1.2 (#23) ve bu sürüm deploy edilmiş, hazırlığı süren sayı yok (§11). Yeni `.env` anahtarları isteğe bağlıdır; varsayılanlar: `PUBLICATION_MAX_ARTICLES=8`, `EDITION_COVERAGE_DAYS=7`, `EDITION_FULL_PAGE_MAX=3`, `EDITION_MIN_RELEVANCE=0.3`, `EDITION_MIN_SCORE=0.35`.

**Maliyet:** 8 makalelik bir sayı ≈ $0.30–0.35 (analizler önbellekteyse ≈ $0.16); her `VALIDATION_FAILED` yeniden denemesi ≈ $0.01–0.02. $2 günlük bütçe aşılamaz; sığmayan en düşük sıralı makaleler düşer.

```bash
cd <papermorning-dizini>
D=<okurun henüz sayısı olmayan yerel tarihi>
docker compose exec -T server node dist/bootstrap/cli.js ops:status --user <okur> | jq '{llm, today: .readers[0].today.state}'
docker compose exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
docker compose exec -T server node dist/bootstrap/cli.js research:run --topics <okurun konuları, virgülle> --date $D | jq '.runs[] | {runKey, status, counts}'
docker compose exec -T server node dist/bootstrap/cli.js publication:prepare --user <okur> --date $D > prepare-$D.json; echo "exit=$?"
jq '{outcome, reason, issueId, edition}' prepare-$D.json
docker compose logs --since 30m server | grep "Edition "
docker compose exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

Beklenen: `edition.articles` 5–8 makale (araştırma azsa daha az; zayıf makaleyle doldurulmaz), ilki `FULL_PAGE`, en fazla 3 `FULL_PAGE`, kalanı `HALF_PAGE`. Log satırı: `Edition <okur>/<tarih>: N article(s) (F full page) from C candidate(s); B below the floor; K dropped for budget`. `exit=1` ve `NO_ELIGIBLE_RESEARCH` → adaylar tabanın altında kaldı (mesaj sayıları verir); bu bir hata değil, editoryal karar.

İnceleme (salt okunur):

```bash
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT content->'"'"'frontPage'"'"' FROM issue WHERE id = '"'"'<issueId>'"'"'"' | jq .
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "SELECT jsonb_pretty(checkpoint->'"'"'selection'"'"') FROM publication_run WHERE issue_id = '"'"'<issueId>'"'"'"'
```

PDF'i §5'teki gibi indirin. Kontrol listesi: kapakta haftanın genel görünümü ve her makalenin teaser'ı; FULL_PAGE yazılar başlıksız akan paragraflar, "Rakamlarla" kutusundaki sayılar kaynakta geçiyor; HALF_PAGE yazılar "Kısa haberler"de; her makalede kaynak kartı ve ön baskı/hakemli etiketi; Ufuk Raporu'nda "Büyük resim", "Yükselen yönler" (Gözlem/Hipotez/Öngörü ve kanıt düzeyi), uyuşma/ayrışma, fırsatlar, "Belirsizlikler ve karşı argümanlar"; her atıf (P1…) bu sayının bir makalesi; "özette ele alınmıyor" kapsamı doğru.

Geri alma: §17 (kod geri dönüşü; şema değişmedi, v3 sayıları eski kodla da okunur — eski kod yeni alanları yok sayar).

## 20. Yayın adayı kurulumu

Yalnızca entegrasyon PR'ı onaylanıp main'e alındıktan sonra çalıştırın. Aşağıdaki akış mevcut sunucu kurulumunu ve yerel Compose override dosyasını kullanır. Şema migration'ı yoktur. Yayımlanmış sayı ve PDF'ler kaynak veritabanında ve özel depoda kalır. Komutlar zamanlayıcı veya e-postayı açmaz ve üretim çağrısı yapmaz.

```bash
ssh operator@paper-host.example
cd /path/to/papermorning
bash
set -euo pipefail
umask 077
read -r -p 'Kuruluma ait Compose override dosyası: ' COMPOSE_OVERRIDE
[[ -f "$COMPOSE_OVERRIDE" ]]
DC=(docker compose -p papermorning -f docker-compose.yml -f "$COMPOSE_OVERRIDE")
PREVIOUS_SHA=$(git rev-parse HEAD)
git diff --quiet
git diff --cached --quiet

# Onaylı PR birleştirme SHA'sını girin. Sonraki ilgisiz main değişiklikleri bu kuruluma girmez.
read -r -p 'Onaylı main SHA: ' RELEASE_SHA
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]]
git fetch origin main
git merge-base --is-ancestor "$RELEASE_SHA" origin/main
git switch --detach "$RELEASE_SHA"

# Bu kabul akışında hazırlık ve teslimat kapalı kalır. Çıktı sır içerdiği için basılmaz.
"${DC[@]}" config --format json | jq -e '
  .services.server.environment |
  .SCHEDULER_ENABLED == "false" and .MAIL_ENABLED == "false"
' >/dev/null
"${DC[@]}" build server
"${DC[@]}" run --rm --no-deps -T server node dist/bootstrap/cli.js pdf:smoke |
  jq -e '.outcome == "OK" and .template == "issue-print-v6"'

BACKUP=$(mktemp -d "$HOME/papermorning-rc.XXXXXX")
printf '%s\n' "$PREVIOUS_SHA" > "$BACKUP/previous-sha"
"${DC[@]}" stop server
"${DC[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$BACKUP/database.dump"
"${DC[@]}" run --rm --no-deps -T --entrypoint tar server -C /data -czf - . > "$BACKUP/private-data.tgz"
READY_SQL="SELECT id, issue_date, content_hash, pdf_storage_key, pdf_sha256, pdf_size_bytes, published_at FROM issue WHERE status = 'READY' ORDER BY id"
"${DC[@]}" exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"' _ "$READY_SQL" > "$BACKUP/ready-before.txt"

"${DC[@]}" up -d --no-deps server
API_ENDPOINT=$("${DC[@]}" port server 3000)
curl --retry 20 --retry-connrefused --retry-delay 2 -fsS "http://$API_ENDPOINT/api/health"
"${DC[@]}" exec -T server node dist/bootstrap/cli.js system:check | jq '{scheduler, mail, pdf}'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js ops:status | jq '{scheduler, mail}'
"${DC[@]}" exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"' _ "$READY_SQL" > "$BACKUP/ready-after.txt"
cmp "$BACKUP/ready-before.txt" "$BACKUP/ready-after.txt"
if [[ -s "$BACKUP/ready-after.txt" ]]; then
  ISSUE_ID=$(cut -d'|' -f1 "$BACKUP/ready-after.txt" | head -n1)
  "${DC[@]}" exec -T server node dist/bootstrap/cli.js issue:preview --issue "$ISSUE_ID" --out - > "$BACKUP/preview.pdf"
fi
printf 'Backup and verification: %s\n' "$BACKUP"
```

Kontrol başarısız olursa aynı oturumda `git switch --detach "$PREVIOUS_SHA"`, `"${DC[@]}" build server` ve `"${DC[@]}" up -d --no-deps server` ile önceki sunucuya dönün. Başka oturumdaysanız önceki SHA'yı yedekteki `previous-sha` dosyasından alın. Ardından sağlık ucunu yeniden kontrol edin. Bu sürüm için veri geri yüklemesi gerekmez. Devam kararı alındığında mevcut hazırlık ve teslimat saatleri korunur (varsayılan 06:00 ve 08:00, okurun yerel saati).

## 21. Uyarlanabilir kanıt (article-v6): kurulum ve 2026-11-29 sayısının devamı

Hat ve sınırlar: [docs/EVIDENCE.md](EVIDENCE.md). Bu sürüm bir migration içerir (`AdaptiveEvidence`: üç yeni tablo, `article_variant.coverage` genişler; mevcut satırlara dokunulmaz). Tam metin indirme **kapalı** gelir (`EVIDENCE_RETRIEVAL_ENABLED=false`); zamanlayıcı ve e-posta bu adımlarda açılmaz.

1. §20'deki gibi onaylı SHA'yı kurun (yedek, `READY` listesi öncesi/sonrası, `pdf:smoke`). Ek kontrol, ağ ve veritabanı olmadan PDF çıkarımı:

```bash
"${DC[@]}" run --rm --no-deps -T server node dist/bootstrap/cli.js evidence:smoke | jq -e '.outcome == "OK" and .network == false'
# Sunucu açılışta migration'ları uygular; AdaptiveEvidence "[X]" olmalı:
"${DC[@]}" exec -T server node node_modules/typeorm/cli.js migration:show -d dist/service/persistence/data-source.js | tail -n 2
```

2. Başarısız sayıyı okuyun (yazma yok, Claude yok):

```bash
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:status --user <okur> --date 2026-11-29 | jq '{state, next, run}'
"${DC[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "
  SELECT v.analysis_id, v.prompt_version, v.attempt_count, left(v.error_message, 240)
    FROM article_variant v WHERE v.status = '"'"'FAILED'"'"' AND v.error_kind = '"'"'VALIDATION_FAILED'"'"'
   ORDER BY v.updated_at DESC LIMIT 5;"'
```

Beklenen: `next.action` `PREPARE` (deneme hakkı v5'te bittiyse de; neden metni "fresh attempt budget") ya da `WAIT` (geri çekilme). `MANUAL` ise hata kalıcıdır; durun.

3. Reddedilen cümleleri gerçek özetlere karşı sınayın (Claude yok, yazma yok):

```bash
"${DC[@]}" exec -T server node dist/bootstrap/cli.js article:check --analysis <analysisId> \
  --text "Aday denklemlerin nörorejenerasyona uygulanabilirliği sınanmamış." | jq '{accepted, problems}'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js article:check --analysis <analysisId> \
  --text "Ampirik bulgu bildirilmiyor; çalışma açıkça deneysel değil, ileriye dönük." | jq '{accepted, problems}'
```

`accepted: true` → özet bu olumsuzluğu açıkça bildiriyor; `false` → özet sessiz, yeni deneme "özette belirtilmiyor" biçimine yönlendirilir. İki sonuç da elle müdahale gerektirmez.

4. (İsteğe bağlı) Açık erişim indirmesini kapalı anahtarla, tek makale için deneyin: Geveze'den arXiv'e bir istek, Claude yok:

```bash
"${DC[@]}" exec -T server node dist/bootstrap/cli.js evidence:inspect --analysis <analysisId> --fetch \
  | jq '{gaps, priorIssues, cached: .cached.document.status, selection: (.selection | {status, tokens, excerpts: [.excerpts[]? | {ref, section, page, tokens}]})}'
```

5. Karar sizin: indirmeyi açmak için sunucu ortamına `EVIDENCE_RETRIEVAL_ENABLED=true` ekleyip `"${DC[@]}" up -d --no-deps server`; açmadan da devam edilebilir (yalnızca geri bildirimle). Ardından **ücretli** devam (yalnızca başarısız yazı(lar) ve Ufuk Raporu yazılır; tamamlanmış yazılar ve seçim yeniden ödenmez; tahmini ≈ $0.05–0.10):

```bash
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:prepare --user <okur> --date 2026-11-29 > prepare-2026-11-29.json; echo "exit=$?"
jq '{outcome, reason, issueId}' prepare-2026-11-29.json
"${DC[@]}" logs --since 30m server | grep -E "Evidence |Edition |Article variant"
"${DC[@]}" exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
"${DC[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "
  SELECT status, count(*) FROM paper_document GROUP BY status;
  SELECT count(*), sum(char_count) FROM document_extraction;
  SELECT key, value->>'"'"'status'"'"', value->'"'"'gaps'"'"', left(value->>'"'"'reason'"'"', 120)
    FROM publication_run, jsonb_each(checkpoint->'"'"'evidence'"'"') WHERE issue_date = '"'"'2026-11-29'"'"';"'
```

PDF kontrolü: pasajlı makalede kaynak kartında "Özet ve seçilmiş tam metin bölümleri" ve "İncelenen bölümler: …, s. N"; "Okunan bölümlerde belirtilmeyenler"; özet kapsamlı makaleler önceki gibi.

Geri alma: önceki SHA'ya dönmek yeterlidir (§20). Yeni tablolar eski kodla okunmaz ve zarar vermez; `migration:revert` gerekmez. Pasajla yazılmış yazıların `coverage` değeri korunur (sütun daraltılmaz).


## 22. Kanıt yanlış pozitifi, makale çıkarma ve `--force` (2026-11-29 incelemesi)

- **Doğrulama düzeltmesi:** Kaynak kendini açıkça ileriye dönük/deneysel olmayan bir öneri olarak tanıtıyorsa ("The working edition is prospective rather than experimental.", "Prospective, nonclinical research proposals.") yazının bu nitelemeyi aktarması kabul edilir. Belirli bir deneyin veya uygulanabilirliğin sınanmadığı iddiaları yine reddedilir. Üretim cümlesi ve kaydı `apps/server/test/fixtures/production-2026-11-29.fixture.ts` içinde regresyon testidir; tam dışa aktarımla yerelde: `PM_REGRESSION_FILE=<dosya> npm run test:unit -- --runTestsByPath test/unit/publication/production-regression.spec.ts`.
- **Makale çıkarma:** Bir yazı sınırlı deneme hakkını (3) **doğrulama hatalarıyla** tüketirse ve geri kalan sayı mevcut kurallara uyuyorsa (en az bir makale, manşet tam sayfa) o makale sayıdan çıkarılır; `checkpoint.omitted` (neden, deneme sayısı) ve log kaydı tutulur, Ufuk Raporu ve düzen kalan makalelerden kurulur. Altyapı, bütçe veya kira hataları makale çıkarmaz. `publication:prepare` çıktısında `omitted` alanı.
- **`publication:prepare --force`:** yalnızca yeniden deneme bekleme süresini (back-off) atlar. Etkin kira, deneme sınırı, kalıcı hata, doğrulama ve günlük LLM bütçesi aynen geçerlidir. Ücretli bir denemedir; onay gerekir.

2026-11-29 sayısının devamı (onay ve deploy sonrası, veritabanı müdahalesi yok):

```bash
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:status --user "$READER_USERNAME" --date 2026-11-29 | jq '{state, next}'
read -r -p 'Analiz kimliği: ' ANALYSIS_ID
"${DC[@]}" exec -T server node dist/bootstrap/cli.js article:check --analysis "$ANALYSIS_ID" \
  --text "Özet ampirik bulgu bildirmiyor; yazarlar çalışma sürümünü deneysel değil, ileriye dönük olarak niteliyor." | jq '{accepted, problems}'
# Ücretli (yalnızca eksik yazılar ve Ufuk Raporu); --force yalnızca bekleme süresini atlar:
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:prepare --user "$READER_USERNAME" --date 2026-11-29 --force | jq '{outcome, reason, omitted, attempts}'
```

Seçim checkpoint'te korunur: 2026-11-29 sayısının seçimi değişmez. Editoryal puanlamadaki değişiklik (kanıtlanmış bulgusu olmayan öneriler ve bozuk üst veri daha düşük sıralanır) yalnızca yeni seçimleri etkiler.

## 23. Deneme hakkı bitmiş sayının kurtarılması (`publication:recover`)

Bir yazı kendi sınırlı deneme hakkını (3) **yazıya özgü** bir hatayla bitirdiğinde (`VALIDATION_FAILED`, `TRUNCATED`, `INVALID_OUTPUT`, `REFUSAL`) ve sayının geri kalanı kurallara uyduğunda (en az bir makale, manşet tam sayfa) o yazı sayıdan çıkarılır. Bütçe, hız sınırı, sağlayıcı kesintisi, yapılandırma, beklenmeyen hata veya kaybedilen kira hiçbir yazıyı çıkarmaz.

Çalıştırma hakkı (5/5) bu kural gelmeden bittiyse `publication:prepare --force` bile çalıştırmayı alamaz. Bunun için tek seferlik, denetimli kurtarma komutu kullanılır:

- **Kuru çalıştırma (varsayılan):** salt okunur. Çalıştırma durumu, deneme hakkı biten yazılar (hata türü, deneme sayısı, varyant parmak izi), kurtarılmış sayının sırası (ilk makale manşet; `FINISHED` yazılar yeniden yazılmaz), yürütülürse yapılacak Claude çağrısı sayısı ve bütçe. Veritabanına yazmaz, Claude çağırmaz.
- **`--execute`:** yalnızca `FAILED`, yeniden denenebilir, güncel yazı sürümünde hakkı bitmiş, daha önce kurtarılmamış ve kurtarılabilir (hakkı biten yazıya özgü bir yazı + kurallara uyan kalan sayı + yeterli bütçe) bir çalıştırmada. Kilitli tek bir talep (fencing) deneme sayacını **bir artırır** (ör. 6/5; sıfırlamaz) ve denetim kaydını `checkpoint.recovery` içine yazar. Ardından normal hazırlık çalışır: biten yazılar çıkarılır, tamamlanmış yazılar kullanılır, Ufuk Raporu ve düzen kalan makalelerden kurulur. Bütçe, doğrulama ve `READY` değişmezliği aynen geçerlidir. İkinci bir kurtarma reddedilir.
- Çıkış kodları: `READY` 0; `NOT_RECOVERABLE` 3 (bir şey yapılmadı; `refusals` nedenleri); `FAILED` 1.

2026-11-29 sayısının onay ve kurulum sonrası kurtarma örneği:

```bash
# 1. Salt okunur durum ve plan (yazma yok, Claude yok)
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:status --user "$READER_USERNAME" --date 2026-11-29 | jq '{state, next, run}'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:recover --user "$READER_USERNAME" --date 2026-11-29 \
  > recover-plan-2026-11-29.json; echo "exit=$?"
jq '{outcome, recoverable, refusals, run, exhausted: [.exhausted[] | {analysisId, errorKind, attempts, fingerprint: .fingerprint[0:12]}], kept, llmCallsIfExecuted, budget}' recover-plan-2026-11-29.json
# Beklenen: recoverable=true; exhausted[0].errorKind=TRUNCATED ve attempts=3;
# kept: kalan makaleler (ilki COVER/FULL_PAGE, tamamlanmışlar FINISHED); llmCallsIfExecuted: yazılacaklar + Ufuk Raporu.

# 2. Tek seferlik, ücretli kurtarma (yalnızca plan doğrulandıktan ve onaydan sonra)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:recover --user "$READER_USERNAME" --date 2026-11-29 \
  --execute --reason "2026-11-29: TRUNCATED article exhausted; operator recovery" > recover-2026-11-29.json; echo "exit=$?"
jq '{outcome, reason, issueId, attempts, omitted, recovery, edition}' recover-2026-11-29.json
"${DC[@]}" exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

Kuru çalıştırma `NOT_RECOVERABLE` derse `refusals` nedenini söyler (ör. hata yazıya özgü değil, kalan sayının tam sayfa manşeti yok, bütçe yetmiyor); bu durumda `--execute` da hiçbir şey yapmaz.

## 24. Yazı üretim ayarı gen-2 (article-v6+gen-2) ve tek makale denemesi

Üretimdeki `TRUNCATED` hataları (FULL_PAGE 4000, HALF_PAGE 2000 çıktı token'ında) görünür metinden değil, Claude Sonnet 5.5'in varsayılan `high` çaba ile çalışan gizli düşünmesinin aynı `max_tokens` sınırını tüketmesinden kaynaklandı. gen-2:

- Yazı çağrısı, model destekliyorsa `output_config.effort = "low"` gönderir. Araştırma analizi ve eleme ayarları değişmedi.
- Çıktı tavanı FULL_PAGE 6000, HALF_PAGE 3500 token. Kelime sınırları (300–450 / 150–220, üst 600 / 300) ve doğrulama aynıdır. Bütçe rezervasyonu gönderilen isteğin kendisinden hesaplanır.
- Her çağrı için log: `ARTICLE_WRITING <model>: max_tokens=… effort=… input_tokens=… output_tokens=… stop_reason=… visible_chars=…`. Anahtar, istem/yanıt içeriği veya düşünme metni loglanmaz.
- Yazar sürümü `article-v6+gen-2` (istem metni `article-v6` ile aynı). Parmak izine girer; çalıştırmanın `checkpoint.writerVersion` karşılaştırması da bunu kullanır. Bu nedenle gen-1'de hakkı biten çalıştırma, mevcut sürüm farkındalıklı yeniden silahlandırma ile **bir kez** yeni deneme hakkı alır. Tamamlanmış yazılar (checkpoint), önceki çıkarmalar, kanıt kararları ve seçim korunur.

Tek makale denemesi (`article:trial`): sayının checkpoint'teki seçiminden bir makaleyi, üretimdeki girdileriyle (biçim, düzey, kanıt, yeniden deneme geri bildirimi) dener. Varsayılan kuru çalıştırma Claude çağırmaz. `--execute` **bir** bütçeli çağrı yapar ve sonucu normal doğrulamadan geçirir. Varyant, sayı veya çalıştırma durumu yazılmaz (yalnızca `llm_usage` kaydı).

2026-11-29, FineDex (onay ve deploy sonrası):

```bash
# 1. Kuru çalıştırma: istek ayarı ve rezervasyon (yazma yok, Claude yok)
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js article:trial --user "$READER_USERNAME" --date 2026-11-29 --match FineDex \
  | jq '{outcome, analysisId, title, writerVersion, model, format, effort, maxTokens, bytes, feedbackIncluded, worstCaseUsd}'
# Beklenen: format=HALF_PAGE, effort=low, maxTokens=3500. Birden çok eşleşme olursa --analysis <id>.

# 2. Tek ücretli çağrı (onaydan sonra): durum yazmaz
"${DC[@]}" exec -T server node dist/bootstrap/cli.js article:trial --user "$READER_USERNAME" --date 2026-11-29 --match FineDex --execute \
  > finedex-trial.json; echo "exit=$?"
jq '{outcome, result}' finedex-trial.json
"${DC[@]}" logs --since 10m server 2>/dev/null | grep 'ARTICLE_WRITING' || true   # CLI logları stderr'de

# 3. Sayının devamı (ücretli, onaydan sonra): mevcut sürüm farkındalıklı yeniden silahlandırma
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:status --user "$READER_USERNAME" --date 2026-11-29 | jq '{state, next}'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:prepare --user "$READER_USERNAME" --date 2026-11-29 | jq '{outcome, reason, omitted, attempts, edition}'
```

Adım 1'de `outcome` `OK` değilse durun. Adım 2'de `result.outcome` `VALID` olmalı; `stopReason` `end_turn`, `outputTokens` 3500'ün belirgin altında olmalı.

## 25. Ufuk Raporu şeması outlook-v5 (şema 4) ve OUTLOOK reddinden devam

Sağlayıcı, outlook-v4 / şema 3 yanıt biçimini reddetti (HTTP 400 `invalid_request_error`: "The compiled grammar is too large…"; `REQUEST_REJECTED`, yeniden denenemez). outlook-v5 / şema 4:

- **Düz sözleşme:** sağlayıcıya giden şema düzdür. Bölüm etiketli tek tip bir `claims` listesi, iz etiketli tek tip bir `opportunities` listesi ve düz dizeler içerir. Enum ve null birleşimi yoktur. Ölçüler (`outlook:trial` çıktısındaki `schema`): nesne 12→3, enum 3→0, birleşim 3→0, bayt 3429→1392.
- **Aynı rapor, aynı denetimler:** yanıt deterministik olarak aynı `OutlookReportModel`'e dönüştürülür ve aynı denetimlerden geçer: atıf bütünlüğü, sayısal ve kapsam denetimi, çoklu çalışma sentezi. Bilinmeyen bölüm/iz veya tekrarlanan SYNTHESIS / WEEK_OVERVIEW yeniden denenebilir doğrulama hatasıdır.
- **Tek çağrı:** rapor başına tek Claude çağrısı yapılır, model destekliyorsa `medium` çaba ile. Yazı ayarı (`low`, 6000/3500) değişmedi.
- **Kalıcılık:** diğer HTTP 400'ler kalıcı kalır.

**Önemli:** CI'daki sahte sağlayıcı grameri derlemez. Testler yalnızca düzenlemeyi kanıtlar; Anthropic'in yeni şemayı kabul ettiğini kanıtlamaz. Gerçek kabul yalnızca `outlook:trial --execute` ile görülür.

**`publication:resume-outlook`:** yalnızca şu durumdaki yayımlanmamış sayı için geçerlidir:

- çalıştırma `FAILED`, yeniden denenemez, `REQUEST_REJECTED`, aşama `OUTLOOK` ve hata bu gramer reddi;
- kalan tüm makaleler yazılmış;
- red, eski bir outlook sözleşmesi ve tam bu makale kümesi için kayıtlı;
- daha önce bu yolla devam edilmemiş.

Kuru çalıştırma varsayılandır: yazma ve Claude çağrısı yoktur. `--execute` kilitli tek bir talep yapar: deneme sayacını bir artırır (sıfırlamaz), denetimi `checkpoint.outlookResume` içine yazar ve normal hazırlığı çalıştırır. Bu hazırlık yazıları yeniden kullanır, yalnızca raporu yazar ya da önbellekten alır. Bütçe, doğrulama, kilit ve READY değişmezliği aynen geçerlidir.

2026-11-29, onay ve deploy sonrası:

```bash
# 1. Salt okunur plan (yazma yok, Claude yok)
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{outcome, resumable, refusals, run, papers, rejected: (.rejected | {promptVersion, fingerprint: .fingerprint[0:12]}), current, articleCallsIfExecuted, outlookCallsIfExecuted, budget}'
# Beklenen: resumable=true, articleCallsIfExecuted=0, papers=P1..P4, rejected.promptVersion=outlook-v4

# 2. Gerçek sağlayıcı doğrulaması: 4 makale için TEK Ufuk Raporu çağrısı (ücretli, onaydan sonra).
#    Önce kuru çalıştırma; ardından --execute. Geçerli rapor paylaşılan önbelleğe yazılır ve 3. adım onu yeniden kullanır.
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:trial --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{outcome, contract, papers, model, effort, maxTokens, schema, worstCaseUsd, current}'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:trial --user "$READER_USERNAME" --date 2026-11-29 --execute \
  > outlook-trial-2026-11-29.json; echo "exit=$?"
jq '{outcome, result}' outlook-trial-2026-11-29.json
# Kabul: result.outcome=VALID, storedForReuse=true. Hata olursa result.outcome/error sağlayıcının yanıtıdır; 3. adıma geçmeyin.

# 3. Denetimli devam (yalnızca 2. adım VALID ise; Claude çağrısı yok, rapor önbellekten)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  --execute --reason "2026-11-29: outlook-v4 schema rejected by provider (grammar too large)" > resume-outlook-2026-11-29.json; echo "exit=$?"
jq '{outcome, reason, issueId, attempts, outlookResume, omitted, edition}' resume-outlook-2026-11-29.json
"${DC[@]}" exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

Not: 2. adım yeni sözleşmeyle de kalıcı bir red alırsa bu red kaydedilir ve `publication:resume-outlook` reddeder. Bu durumda yeni bir sürüm gerekir; kayıtlar elle değiştirilmez.

## 26. Ufuk Raporu atıf farkında doğrulama (doğrulama sözleşmesi citation-1)

Gerçek sağlayıcıyla yapılan outlook-v5 denemesi başarılı oldu: 15.678 girdi / 6.195 çıktı token, `end_turn`, şema 4, `medium` çaba. Ancak yerel doğrulama, P2'nin kendi özetinde açıkça yazanı aktaran bir cümleyi reddetti. Neden: bütün makalelerin özetleri birleştirilerek tek kaynak olarak denetleniyordu. İlgisiz deneysel bir makale ("results show …"), P2'nin "deneysel değil" beyanını geçersiz kılıyordu. Tersine, başka bir makalenin olumsuz beyanı ya da sayısı da yanlış bir iddiayı onaylayabiliyordu.

citation-1 ile:

- **İddia başına kaynak:** her iddia yalnızca atıf yaptığı (`paperKeys`) makalelerin kendi kaynağıyla denetlenir. Makaleler birleştirilmez; kapsam (yalnızca özet / tam metin) makale başına ayrı değerlendirilir.
- **Metinde anılan makale:** metinde geçen makale kimliği ("P2 yazarları …") atıflar arasında olmalıdır. Kimlik yalnızca daraltır, yeni bir makale eklemez; atıfta olmayan ya da bilinmeyen bir kimlik doğrulama hatasıdır.
- **Olumsuz iddialar:** bir olumsuz iddia, hakkında olduğu makalenin kendi açık beyanını ister. Birden çok makale hedefse her birinin bunu söylemesi gerekir. Atıfsız metinde (gelişme, sonraki adım, teaser, boşluklar) olumsuz iddia hiçbir kaynakla onaylanmaz. Bileşik cümlelerde her olumsuzluk ayrı değerlendirilir: desteklenen "deneysel bulgu içermiyor", yanındaki desteklenmeyen "hastalarda sınanmadı"yı onaylamaz. Bu kural yazı denetiminde de geçerlidir ve daha katıdır.
- **Sayılar ve bildirilmeyen durumlar:** sayılar atıf yapılan (ya da anılan) makaleden gelmelidir. Atıfsız metindeki sayılar sayının herhangi bir makalesinden gelebilir. Bildirilmeyen durumlar hakkındaki çıkarımlar makale başına denetlenir.
- **Yeniden deneme geri bildirimi:** rapor, yazılardaki sınırlı ve temizlenmiş geri bildirimi kullanır. Önceki doğrulama reddi (bu parmak izinin ya da aynı makaleler için havuz doğrulamalı outlook-v5'in reddi) bir sonraki denemeye düzeltme rehberi olarak eklenir. Zorunlu ek çağrı yoktur; bütçe rezervasyonu en büyük geri bildirimi içerir.
- **Sürüm:** doğrulama sözleşmesi `citation-1` güncel Ufuk Raporu parmak izine girer. İstem (`outlook-v5`), sağlayıcı şeması (4) ve `medium` çaba değişmedi. Önceki sözleşmelerin parmak izleri aynen kalır: eski outlook-v4 reddinin aranması çalışır, başarısız denemelerin kayıtları korunur.

Onay ve deploy sonrası (2026-11-29):

```bash
# 1. Salt okunur: plan hâlâ devam edilebilir mi? (yazma yok, Claude yok)
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{outcome, resumable, refusals, papers, rejected: .rejected.promptVersion, current, articleCallsIfExecuted, outlookCallsIfExecuted, budget}'
# Beklenen: resumable=true, articleCallsIfExecuted=0, rejected=outlook-v4, current.status=null (citation-1 için kayıt yok)

# 2. Kuru deneme: sözleşme ve geri bildirim (Claude yok)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:trial --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{outcome, contract, feedbackIncluded, papers, effort, maxTokens, schema, worstCaseUsd, current}'
# Beklenen: contract.validationVersion=citation-1, feedbackIncluded=true (outlook-v5 doğrulama reddinden), schema.enums=0

# 3. TEK ücretli Ufuk Raporu çağrısı (onaydan sonra); geçerli rapor önbelleğe yazılır
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:trial --user "$READER_USERNAME" --date 2026-11-29 --execute \
  > outlook-trial-citation-2026-11-29.json; echo "exit=$?"
jq '{outcome, result}' outlook-trial-citation-2026-11-29.json
# Yalnızca result.outcome=VALID ise devam edin. Aksi halde result.error yerel doğrulamanın veya sağlayıcının yanıtıdır.

# 4. Denetimli devam (Claude çağrısı yok: rapor önbellekten, yazılar yeniden kullanılır)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  --execute --reason "2026-11-29: citation-aware outlook validation (citation-1)" > resume-outlook-citation-2026-11-29.json; echo "exit=$?"
jq '{outcome, reason, issueId, attempts, outlookResume, omitted, edition}' resume-outlook-citation-2026-11-29.json

# Doğrulama (salt okunur): başarısız deneme geçmişi korunur
"${DC[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "
  SELECT left(fingerprint, 12), status, prompt_version, error_kind, attempt_count, updated_at
    FROM outlook_generation ORDER BY updated_at;"'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

## 27. Ufuk Raporu taslakları ve hedefli onarım (doğrulayıcı citation-1.r2)

citation-1 ile yapılan iki gerçek Ufuk Raporu üretimi sağlayıcıda tamamlandı (sonuncusu 16.016 girdi / 5.120 çıktı token, `end_turn`). Buna rağmen ikisi de yerelde tek bir cümle yüzünden reddedildi ve raporun tamamı atıldı.

**Tanı:**
- **"Okyanus koşullarının gerçekçiliği doğrulanmadıkça saha güveni sınırlı":** bir koşul cümlesidir. Kalıp, "doğrulan" + "madı" ekini bulgu sanıyordu ("doğrulanmadıkça" = doğrulanmadığı sürece). Cümle hangi alanda olursa olsun reddediliyordu.
- **"P2 ise deneysel bulgu içermiyor.":** P2'ye atıf yapan iddialarda zaten kabul ediliyordu; havuzlama yoktu. P2'ye atıf yapmayan bir iddiada farklı bir hata verirdi ("names P2 but cites …"). Kayıtlı hata mesajı ise yalnızca atıfsız alanlarda üretilir: gelişme (`direction`, `uncertainties`, `falsifiers`), sonraki adım, teaser ve boşluklar (`gap*`). Sağlayıcı çıktısı saklanmadığından kesin alan kaydedilemedi.

**Değişenler:**
- **Koşul ve öneri:** "-madıkça", "-mediyse", "-mamışsa", "-mıyorsa", "-madığında", "-madığı sürece/takdirde" ile öneri ve hipotezler ("sınanmalı", "test edilmesi gerekir") olumsuz bulgu sayılmaz. Bulgu biçimleri reddedilmeye devam eder: "doğrulanmadı", "-madığı için", "-madığı halde", "-madığını belirtiyor".
- **Açık atıf:** atıfsız bir alanda makaleyi adıyla anan cümle ("P2 ise …") o makalenin kendi açık beyanıyla denetlenir. Adsız olumsuzluk ("Çalışma deneysel bulgu içermiyor") ve kendi beyanı olmayan makaleler reddedilir. "P1 ve P2 …" gibi bağlı öznelerin her biri beyan etmelidir; bu, citation-1'deki bir açığı da kapatır.
- **Yapılandırılmış teşhis:** yapısal hata ilk hatada durur ve onarılamaz. Cümle düzeyindeki ihlaller sınırlı olarak toplanır (en fazla 20). Her ihlal kural kimliği, rapor ve yanıt yolu, atıflar, anılan makaleler, kanıt kapsamı ve kısa rehber taşır. Tek satırlık hata mesajının biçimi aynı kalır.
- **Taslaklar (`outlook_draft`):** her ayrıştırılmış sağlayıcı çıktısı doğrulamadan önce saklanır. Yazma işlemleri talep belirteciyle korunur. Deneme başına en fazla iki taslak yazılır, boyut ve saklama süresi sınırlıdır (30 gün). İstem, kimlik bilgisi veya akıl yürütme saklanmaz. Geçersiz taslak asla yayımlanmaz: yalnızca tümüyle doğrulanmış rapor `outlook_generation.report` alanına yazılır.
- **Hedefli onarım (`outlook-repair-1`):**
  - Yalnızca cümle düzeyinde hata varsa, tek ve küçük bir çağrı yalnızca hatalı alanları yeniden yazar. İstek yalnızca o alanları ve ilgili makalelerin kanıtını içerir.
  - Değiştirilebilecek yollar beyaz listededir. Beklenmeyen yol, atıf veya yapı değişikliği, bilinmeyen ya da atıfsız makale, kontrol karakteri ya da aşırı uzun metin yamanın tamamını reddettirir.
  - Uygulanan yamadan sonra raporun tamamı yeniden doğrulanır.
- **Maliyet:**
  - İlk seferde geçerli çıktı: 1 çağrı. Deneme başına en fazla 2 çağrı (üretim + 1 onarım). Önceki taslak onarılabilirse yalnızca 1 onarım çağrısı.
  - Mevcut validatörün kabul ettiği saklı taslak, çağrısız ve deneme harcamadan tamamlanır.
  - Bütçe denemeden önce kontrol edilir; yetersiz bütçe deneme harcamaz.
  - 3 deneme sınırı ve 2 $ günlük bütçe değişmedi.
- **Sürüm:** doğrulayıcı revizyonu `citation-1.r2` parmak izine girmez. Yalnızca kanıtlanmış yanlış pozitifler kaldırıldı, dolayısıyla deneme sayıları sıfırlanmadı. İstem, şema 4, `medium` çaba ve PDF düzeni aynıdır.

Yeni komutlar:
- `outlook:drafts` (salt okunur): üretim, taslaklar, teşhis ve planlanan eylem (`REUSE`, `REVALIDATE`, `REPAIR`, `GENERATE`, `EXHAUSTED`).
- `outlook:repair [--execute]`: yalnızca saklı taslağı yeniden doğrular ya da tek onarım çağrısı yapar; asla yeni üretim yapmaz.
- `outlook:trial --execute`: normal yol; bir deneme.

**Geri kazanım:** üretimdeki reddedilmiş çıktılar saklanmamıştı ve geri kazanılamaz. citation-1 üretiminde 2/3 deneme kullanıldı. Kalan tek deneme: **bir yeni üretim + en fazla bir hedefli onarım**.

Onay, deploy ve migration sonrası (2026-11-29):

```bash
# 0. Migration: OutlookDrafts "[X]" olmalı
"${DC[@]}" exec -T server node node_modules/typeorm/cli.js migration:show -d dist/service/persistence/data-source.js | tail -n 3

# 1. Salt okunur: deneme sayısı ve plan (Claude yok, yazma yok)
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:drafts --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{outcome, fingerprint, generation, plannedAction, plannedReason, callsIfExecuted, plannedWorstCaseUsd, inputBytes, drafts}'
# Beklenen: generation.status=FAILED, attempts=2, maxAttempts=3, drafts=[], plannedAction=GENERATE, callsIfExecuted={min:1,max:2}
# attempts=3 veya plannedAction=EXHAUSTED ise DURUN ve bildirin (ek deneme yok).

"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{outcome, resumable, refusals, current, articleCallsIfExecuted, outlookCallsIfExecuted, budget}'
# Beklenen: resumable=true, articleCallsIfExecuted=0, outlookCallsIfExecuted=2, current.plannedAction=GENERATE

"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:trial --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{contract, feedbackIncluded, plannedAction, callsIfExecuted, plannedWorstCaseUsd, current}'
# Beklenen: contract.validatorRevision=citation-1.r2, feedbackIncluded=true

# 2. TEK ücretli deneme (onaydan sonra): üretim + gerekirse tek onarım; geçerli rapor önbelleğe yazılır
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:trial --user "$READER_USERNAME" --date 2026-11-29 --execute \
  > outlook-trial-drafts-2026-11-29.json; echo "exit=$?"
jq '{outcome, result: (.result | {outcome, action, draftRevision, calls, repair, error})}' outlook-trial-drafts-2026-11-29.json
# Yalnızca result.outcome=VALID ise devam edin. Değilse DURUN: teşhis için 3. adım, resume YOK.

# 3. Taslakları inceleyin (salt okunur; tam taslak metni basılmaz)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js outlook:drafts --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{plannedAction, generation, drafts: [.drafts[] | {revision, parentRevision, kind, attempt, status, validatorRevision, usage, patchedPaths, violations: [.diagnostics.violations[]? | {rule, field, path, sentence, evidence}]}]}'
# Beklenen (VALID ise): plannedAction=REUSE, generation.status=COMPLETED

# 4. Denetimli devam: Claude çağrısı yok (rapor önbellekten, yazılar yeniden kullanılır)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  | jq '{resumable, outlookCallsIfExecuted, articleCallsIfExecuted}'    # beklenen: true, 0, 0
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-outlook --user "$READER_USERNAME" --date 2026-11-29 \
  --execute --reason "2026-11-29: persistent drafts and targeted repair (citation-1.r2)" \
  > resume-outlook-drafts-2026-11-29.json; echo "exit=$?"
jq '{outcome, reason, issueId, attempts, outlookResume, omitted}' resume-outlook-drafts-2026-11-29.json

# Doğrulama (salt okunur)
"${DC[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "
  SELECT left(g.fingerprint, 12), g.status, g.attempt_count, d.revision, d.kind, d.status, d.attempt, d.validator_revision
    FROM outlook_generation g LEFT JOIN outlook_draft d ON d.generation_id = g.id ORDER BY g.updated_at, d.revision;"'
"${DC[@]}" exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

Not: Bir taslak onarılabilir durumdaysa ve deneme hakkı kalmışsa, `outlook:repair --execute` yeni üretim yapmadan yalnızca tek bir onarım çağrısı yapar. Deneme hakkı bittiyse ve saklı taslak güncel doğrulayıcıdan geçiyorsa, aynı komut çağrısız tamamlar (`REVALIDATE`). Geri alma: önceki SHA'ya dönmek yeterlidir. `outlook_draft` tablosunu eski kod okumaz.

## 28. PDF dizgisi issue-print-v6 ve yalnızca dizgi kurtarma (`publication:resume-render`)

2026-11-29 sayısı (sayı 3) FROZEN durumda kaldı. Çalıştırma RENDERING aşamasında `PDF_RENDER_FAILED` ile durdu: "Content cannot fit its print slot: a2" (kalıcı, 2/5 deneme).

**Kök neden** (gerçek Chromium, üretim anlık görüntüsü; v5 dilimleri %76'ya kadar küçültülür):

| Dilim | Kullanılabilir | v5 kaynak kartı | v5 sonuç | v6 kaynak kartı | v6 sonuç |
|---|---|---|---|---|---|
| a1 (tam sayfa) | 259,9 mm | 44,7 mm | %80'de sığdı | 24,4 mm | %84'te sığdı |
| a2 (tam sayfa) | 259,9 mm | **182,1 mm** (başlık tek başına 157,7 mm) | %76'da 287,7 mm, **sığmadı** | 36,8 mm | %86'da sığdı |
| a3 (yarım sayfa) | 129,0 mm | 53,7 mm | %76'da 139,5 mm, **sığmadı** | 33,4 mm | %76'da 121 mm, sığdı |
| a4 (yarım sayfa) | 125,7 mm | 44,7 mm | %78'de sığdı | 24,4 mm | %84'te sığdı |

- **a2:** kaynağın "başlık" alanı 4.733 karakterlik bir özetti. Başlık 120 karaktere kısaltıldığında a2 sığıyor, yani asıl neden budur.
- **a3:** ayrıca kendi başına taşıyordu. Yedi "İncelenen bölümler" girdisi ve tam URL'leri ayrı satırlarda gösteren üç bağlantı vardı. v5 ilk sığmayan dilimde durduğu için bu ikinci taşma görünmedi; yalnızca başlığı düzeltmek yetmezdi.

**issue-print-v6:**
- **Kaynak üstverisi sınırları:** başlık 240 karakter, her yazar 60, ilk 6 yazar ("ve N yazar daha"), yayın yeri 100, bağlantı etiketi 60, görünen URL 72 (ortadan kısaltılır), en fazla 4 incelenen bölüm ("ve N bölüm daha"). Sınırlar Unicode grafem güvenlidir ve kelime sınırında keser. Kısaltma görünür biçimde işaretlenir. Bağlantılar tam URL'yi hedefler ve bağlantılar tek satırda akar. Dondurulmuş anlık görüntü ve API tam kaydı tutar. Makale metni, bulgular, sınırlar ve Ufuk Raporu kısaltılmaz.
- **Deterministik geri dönüş:** okunabilir alt sınır %76'dır (v5 ile aynı, düşürülmedi). Bu sınırda da sığmayan:
  - yarım sayfa kendi sayfasına alınır; eşi tek başına yarım sayfada kalır;
  - tam sayfa veya kapak sonraki sayfalara tam boyutta devam eder.
  
  Her karardan sonra belge yeniden ölçülür. Kırpma, `overflow: hidden` ya da metin atma yoktur; okuma sırası, başlıklar, kaynak bağlantıları ve sayfa numaraları korunur.
- **Üretim anlık görüntüsü v6 ile 7 sayfa:** kapak, a1, a2, a3+a4, Ufuk Raporu 3 sayfa. Geri dönüş gerekmedi.
- **Yayımlanmış sayılar:** saklı PDF'ler yeniden dizilmez; hash'leri değişmez.

**`publication:resume-render`:**
- **Kapsam:** yalnızca mevcut FROZEN anlık görüntüyü dizer, saklar, doğrular ve READY yapar. Araştırma, yazı, kanıt veya Ufuk Raporu hattı çalışmaz; Claude çağrısı yoktur.
- **Kuru çalıştırma (varsayılan):** gerçek bir ön dizgi yapar ve hiçbir şey yazmaz.
- **Koşullar:** FROZEN sayı; RENDERING'de `PDF_RENDER_FAILED` ile FAILED çalıştırma; etkin çalıştırma veya dizgi kirası yok; en fazla 2 kurtarma; başarılı ön dizgi.
- **Yürütme:** tek bir koruma belirteçli talep, bir deneme ekler (sıfırlamaz) ve denetim kaydını ekler (öncekiler ve kurtarılan hata korunur).
- **Değişmeyenler:** sayı kimliği, içerik hash'i, sayı numarası, varyantlar, çıkarılan makale kaydı ve Ufuk Raporu.
- **Hazır sayı:** READY sayıda sonuç idempotenttir ve hiçbir şey değişmez.

Onay ve birleştirme sonrası sunucuda (bu sürümde şema migration'ı yok; zamanlayıcı ve SMTP kapalı kalır):

```bash
ssh operator@paper-host.example
cd /path/to/papermorning
bash
set -euo pipefail
umask 077
read -r -p 'Kuruluma ait Compose override dosyası: ' COMPOSE_OVERRIDE
[[ -f "$COMPOSE_OVERRIDE" ]]
DC=(docker compose -p papermorning -f docker-compose.yml -f "$COMPOSE_OVERRIDE")
PREVIOUS_SHA=$(git rev-parse HEAD)
git diff --quiet && git diff --cached --quiet
read -r -p 'Onaylı main SHA: ' RELEASE_SHA
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]]
git fetch origin main
git merge-base --is-ancestor "$RELEASE_SHA" origin/main
git switch --detach "$RELEASE_SHA"
"${DC[@]}" config --format json | jq -e '.services.server.environment |
  .SCHEDULER_ENABLED == "false" and .MAIL_ENABLED == "false"' >/dev/null
"${DC[@]}" build server
"${DC[@]}" run --rm --no-deps -T server node dist/bootstrap/cli.js pdf:smoke |
  jq -e '.outcome == "OK" and .template == "issue-print-v6"'

BACKUP=$(mktemp -d "$HOME/papermorning-render.XXXXXX")
printf '%s\n' "$PREVIOUS_SHA" > "$BACKUP/previous-sha"
READY_SQL="SELECT id, issue_date, content_hash, pdf_storage_key, pdf_sha256, pdf_size_bytes, published_at FROM issue WHERE status = 'READY' ORDER BY id"
"${DC[@]}" exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"' _ "$READY_SQL" > "$BACKUP/ready-before.txt"
"${DC[@]}" stop server
"${DC[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$BACKUP/database.dump"
"${DC[@]}" up -d --no-deps server
API_ENDPOINT=$("${DC[@]}" port server 3000)
curl --retry 20 --retry-connrefused --retry-delay 2 -fsS "http://$API_ENDPOINT/api/health"
"${DC[@]}" exec -T server node dist/bootstrap/cli.js system:check | jq '{scheduler, mail, pdf}'

# 1. Görsel QA (salt okunur): dondurulmuş sayının v6 önizlemesi; hiçbir şey yazılmaz
read -r -p 'Sayı kimliği: ' ISSUE_ID
"${DC[@]}" exec -T server node dist/bootstrap/cli.js issue:preview \
  --issue "$ISSUE_ID" --out - > "$BACKUP/issue-3-preview-v6.pdf"

# 2. Kuru çalıştırma: ön dizgi, uygunluk, 0 çağrı
read -r -p 'Okur kullanıcı adı: ' READER_USERNAME
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-render --user "$READER_USERNAME" --date 2026-11-29 \
  | tee "$BACKUP/resume-render-plan.json" \
  | jq '{outcome, recoverable, refusals, issue, templateVersion, run, preflight: (.preflight | {outcome, pages, promoted, flowing, error}), articleCalls, outlookCalls, llmCalls}'
# Beklenen: outcome=OK, recoverable=true, issue.status=FROZEN, issue.issueNumber=3,
# templateVersion=issue-print-v6, preflight.outcome=OK (pages=7), articleCalls=outlookCalls=llmCalls=0

# 3. Tek denetimli yürütme (onaydan sonra)
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:resume-render --user "$READER_USERNAME" --date 2026-11-29 \
  --execute --reason "2026-11-29: issue-print-v6 render-only recovery" > "$BACKUP/resume-render.json"; echo "exit=$?"
jq '{outcome, reason, issueId, issueStatus, contentHash, pdfSha256, attempts, renderRecoveries, llmCalls}' "$BACKUP/resume-render.json"
# Beklenen: outcome=READY, issueId seçilen sayı kimliği, contentHash = 2. adımdaki issue.contentHash, attempts=3

# Doğrulama (salt okunur): eski READY sayılar değişmedi; yeni sayının PDF'i doğrulanmış
"${DC[@]}" exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"' _ "$READY_SQL" > "$BACKUP/ready-after.txt"
diff <(grep -Fv -- "$ISSUE_ID" "$BACKUP/ready-after.txt") "$BACKUP/ready-before.txt"
"${DC[@]}" exec -T server node dist/bootstrap/cli.js publication:status --user "$READER_USERNAME" --date 2026-11-29 | jq
"${DC[@]}" exec -T server node dist/bootstrap/cli.js llm:usage | jq '.usage'
```

Geri alma: önceki SHA'ya dönmek yeterlidir; şema değişmedi. READY olmuş bir sayı ve PDF'i geri alınmaz ve değişmez. Kurtarma başarısız olursa sayı FROZEN kalır ve hata ile denetim kaydı çalıştırmada görünür. İkinci bir kurtarma yalnızca yeni bir kuru çalıştırma ile mümkündür (en fazla 2).

## 29. Monorepo geçişi (npm workspaces): kurulum etkileri

Depo tek monorepo oldu: sunucu `apps/server` altına taşındı (`@papermorning/server`). Web istemcisi `apps/web`, üretilen API istemcisi `packages/api-client`, API sözleşmesi `contracts/openapi.json`. Kökte tek `package.json` ve tek `package-lock.json` vardır. İş mantığı, şema, migration ve yayımlanmış sayılar değişmedi.

**Değişmeyenler:**
- Compose projesi (`-p papermorning`), servis adları (`server`, `postgres`), isimli volume'ler (`postgres-data`, `papermorning-data`), veritabanı ayarları ve özel PDF deposu (`/data`).
- İmajın çalışma düzeni aynıdır: `/app/dist`, `/app/node_modules`. Bu yüzden `"${DC[@]}" exec -T server node dist/bootstrap/cli.js …` komutları ve açılıştaki migration komutu aynen çalışır.
- `.env` depo kökünde kalır.
- Host'ta kökten `npm run cli -- …`, `npm run build`, `npm test` çalışmaya devam eder (sunucu çalışma alanına yönlendirilir).

**Değişenler:**
- `docker-compose.yml`, imajı depo kökü bağlamıyla `apps/server/Dockerfile` üzerinden kurar.
- Kurulumun yerel Compose override dosyası bir `build:` anahtarı tanımlıyorsa kaldırılmalı ya da aynı bağlam ve Dockerfile'a çevrilmelidir. Aşağıdaki kontrol bunu doğrular.
- İlk kurulum tüm katmanları yeniden oluşturur.

```bash
# §20 akışında, build'den önce:
"${DC[@]}" config --format json | jq -e '
  .services.server.build.dockerfile == "apps/server/Dockerfile" and
  (.services.server.build.context | endswith("/papermorning"))
' >/dev/null
"${DC[@]}" config --format json | jq -r '.volumes | keys[]'    # postgres-data, papermorning-data
"${DC[@]}" build server
"${DC[@]}" run --rm --no-deps -T server node dist/bootstrap/cli.js pdf:smoke | jq -e '.outcome == "OK"'
```

**API belgeleri:** `API_DOCS_ENABLED` üretimde varsayılan olarak kapalıdır (`/api/docs` ve `/api/openapi.json` 404 döner). Kanonik sözleşme depodaki `contracts/openapi.json` dosyasıdır. Açmak gerekirse yalnızca güvenilir ağda ve bilinçli olarak `.env` içinde `API_DOCS_ENABLED=true` ayarlayın. Belge kimlik doğrulaması istemez, ancak sır içermez. `system:check` çıktısındaki `apiDocs.enabled` alanı geçerli durumu gösterir.

Geri alma: önceki SHA'ya dönüp yeniden kurmak yeterlidir. Veri ve volume'ler etkilenmez.
