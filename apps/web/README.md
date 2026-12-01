# PaperMorning web okuru

`apps/web` bir React ve Vite uygulamasıdır. Tarayıcı aynı kökendeki API'ye, kökteki
`contracts/openapi.json` dosyasından üretilen `@papermorning/api-client` üzerinden ulaşır.
Yayımlanmış web sayısı ve indirilen PDF aynı dondurulmuş içeriği kullanır.

## Mac’te Geveze ile önizleme

Depo kökünde `./start.sh` çalıştırın ve `http://localhost:4179` adresini açın.
Varsayılan SSH hedefi `deploy@geveze` takma adıdır. Başka bir SSH hedefi için
`./start.sh kullanıcı@sunucu` kullanın. Betik, Geveze’deki 3187 numaralı
PaperMorning API portunu Mac’te yalnızca loopback üzerindeki 43187 portuna
yönlendirir. Varsayılan hedefle uygun bir tünel zaten açıksa onu kullanır.

Başka terminalde açık bir tünelle yalnız web arayüzünü başlatmak için
`./apps/web/start.sh` kullanın. Web portu doluysa
`PAPERMORNING_WEB_PORT=4180 ./start.sh` ile başka port seçin. Gerekirse
`PAPERMORNING_TUNNEL_PORT` ve `PAPERMORNING_REMOTE_PORT` değerlerini belirtin.
Başka bir SSH hedefi için mevcut tünel portu doluysa yeni bir yerel port seçin.
Ctrl+C, web önizlemesini ve betiğin bu çalıştırmada açtığı tüneli kapatır.

## Yerel geliştirme

Depo kökünde Node 22.18+ ve npm 10+ kullanın. Sunucuya ait mevcut yerel ayarları
`.env` dosyasına alın. E-posta ve zamanlayıcı yerel doğrulamada kapalı kalır.

```sh
npm ci
docker compose up -d postgres
npm run build -w @papermorning/server
npm run migration:run
npm run start:dev
```

Ayrı bir terminalde aşağıdaki komutu çalıştırın ve Vite'ın bildirdiği localhost
adresini açın.

```sh
npm run web:dev -- --host localhost
```

Vite, `/api` isteklerini varsayılan olarak `http://127.0.0.1:3000` adresine iletir.
Sunucu başka bir yerel porttaysa `PAPERMORNING_API=http://127.0.0.1:3187 npm run web:dev`
komutunu kullanın. Bu değer tarayıcı paketine girmez. `npm run web:build`,
`apps/web/dist` dizinine yazar.

## Araştırma konuları ve sayı boyutu

Okurlar Tercihler sayfasında araştırma konularını ayrı ayrı seçip her konunun
önceliğini ve bilgi düzeyini belirler. Sayıdaki yazı adedi otomatik belirlenir.
Editör, seçili konulardaki yeni araştırmaları yayın ölçütlerine göre değerlendirir
ve öngörülen maliyeti mevcut bütçeye sığdırır. Yayımlanmış sayılar arşivde korunur.

`PUBLICATION_MAX_ARTICLES` kurulum tavanıdır ve 1–15 arası değer alır.
Varsayılan tavan 15'tir.

Yeni okur kayıt sonrası en az bir konu seçip **Kaydet ve ilk sayımı hazırla**
düğmesini kullanabilir. İlk sayı, günlük hazırlık saati ve e-posta tercihinden
bağımsız olarak başlatılır. Son Sayı ekranı sunucudaki hazırlığı takip eder ve
dergi hazır olduğunda kapağı açar.

## Oturum ve CSRF

- Tarayıcı oturumu, varsayılan adı `pm_session` olan, `/api` yoluyla sınırlı,
  `HttpOnly`, `SameSite=Strict` ve üretimde `Secure` çerezle taşınır. Oturum
  başlangıcından itibaren üç saat geçerlidir. Süre dolduğunda giriş tekrarlanır.
- Okur verileri bellekteki TanStack Query istemcisinde oturum başına saklanır.
  Çıkış ve hesap değişiminde bekleyen sorgular iptal edilir ve eski önbellek silinir.
  Sekmeler arası bildirim yalnızca oturum değişikliğini bildirir. Parola, çerez,
  sayı, tercih ve geri bildirim tarayıcının kalıcı deposuna yazılmaz.
- Tercihler kaydedilirken mevcut e-posta seçimi sunucuda korunur.
- Çerezli yazma istekleri ile tarayıcı giriş, kayıt ve çıkış isteklerinde
  sunucu kaynak kökenini denetler. Aynı köken veya açıkça yapılandırılmış bir köken
  kabul edilir. Origin göndermeyen ve tarayıcı tarafından `cross-site` olarak
  işaretlenen istekler reddedilir. Ayrı bir tarayıcı CORS listesi gerekmez.
- HTTPS sonlandırıcısı özgün `Host` başlığını korur ve `X-Forwarded-Proto` ile
  `X-Real-IP` başlıklarını kendisi belirler. Sunucuda `TRUST_PROXY=true` ve
  `AUTH_COOKIE_SECURE=true` kullanılır. API yanıtları `private, no-store` ile
  iletilir. Yayımlanan PDF, kimlik doğrulamasından ve sahiplik kontrolünden sonra
  sunucunun sakladığı baytlar olarak indirilir.

## Doğrulama

```sh
npm run lint
npm run typecheck
npm run test:unit
npm run web:test
npx playwright install --only-shell chromium
npm run web:test:browser
npm run build
npm run openapi:check
npm run api-client:check
npm run check:boundaries
```

Sunucunun veritabanı testleri için depo README'sindeki atılabilir PostgreSQL
kurulumunu kullanın. Tarayıcı senaryoları test ağına izole edilmiş API yanıtlarıyla
çalışır. Tam sayfa masaüstü ve mobil görsellerini almak için `PM_SCREENSHOT_DIR`
değerini mutlak bir dizine ayarlayıp `npm run web:test:browser` çalıştırın.

## Geveze kurulumu

Bu komutlar onaylı sürüm ana dala alındıktan sonra Geveze'de çalıştırılır. İlk
kurulumda mevcut HTTPS sonlandırıcısında PaperMorning için bir alan adı ve
sertifika hazır olmalıdır. Aşağıdaki nginx `location` bloğunu mevcut HTTPS
sanal sunucusuna ekleyin.

```nginx
location / {
    proxy_pass http://127.0.0.1:3188;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Real-IP $remote_addr;
}
```

Mevcut `.env` dosyasında `WEB_PORT=3188`, `AUTH_COOKIE_SECURE=true`,
`TRUST_PROXY=true`, `SCHEDULER_ENABLED=false` ve `MAIL_ENABLED=false`
olduğunu doğrulayın. HTTPS ana makine adını `PUBLIC_BASE_URL` değerine yazın.
Gerekirse [Geveze yedekleme işlemi](../../docs/OPERATIONS.md#20-geveze-yayın-adayı-kurulumu)
ile veritabanını ve özel PDF arşivini birlikte yedekleyin.

```bash
ssh deploy@geveze
cd /home/deploy/dev-asd/papermorning
bash
set -euo pipefail
umask 077
DC=(docker compose -p papermorning -f docker-compose.yml -f docker-compose.geveze.yml)
git diff --quiet
git diff --cached --quiet
git rev-parse HEAD
read -r -p 'Onaylı main SHA: ' RELEASE_SHA
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]]
git fetch origin main
git merge-base --is-ancestor "$RELEASE_SHA" origin/main
git switch --detach "$RELEASE_SHA"
"${DC[@]}" config --format json | jq -e '
  (.services.server.build.dockerfile == "apps/server/Dockerfile") and
  (.services.web.build.dockerfile == "apps/web/Dockerfile") and
  (.services.web.ports | any(.host_ip == "127.0.0.1" and (.published | tostring) == "3188")) and
  (.services.server.environment |
    .AUTH_COOKIE_SECURE == "true" and .TRUST_PROXY == "true" and
    .SCHEDULER_ENABLED == "false" and .MAIL_ENABLED == "false")
' >/dev/null
"${DC[@]}" build server web
"${DC[@]}" up -d --no-deps server web
curl --retry 20 --retry-connrefused --retry-delay 2 -fsS http://localhost:3188/api/health
sudo nginx -t
sudo systemctl reload nginx
read -r -p 'PaperMorning HTTPS adresi: ' PAPER_URL
[[ "$PAPER_URL" == https://* ]]
curl -fsS "${PAPER_URL%/}/api/health"
curl -fsS "${PAPER_URL%/}/archive" >/dev/null
```

Tarayıcıda mevcut okur hesabıyla giriş yapın. Arşivden 29 Kasım 2026 sayısını
açıp yazıları, Ufuk Raporu atıflarını ve saklanmış baskı PDF'ini kontrol edin.
Container işlemleri mevcut Compose proje adıyla çalışır. PostgreSQL ve PDF
birimleri yerinde kalır.
