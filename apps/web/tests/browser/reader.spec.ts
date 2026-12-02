import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { articlePath, issuePath, outlookPath } from '../../src/lib/routes';
import { alice, bob, current, historical } from '../fixtures';
import { fixtureApi, storedPdf } from './fixture-api';

async function login(page: Page, identifier = alice.username) {
  await page.getByLabel('Kullanıcı adı veya e-posta').fill(identifier);
  await page.getByLabel('Şifre', { exact: true }).fill('dogru-parola');
  await page.getByRole('button', { name: 'Giriş yap', exact: true }).click();
}

async function logout(page: Page) {
  await page.getByLabel('Okur hesabı').click();
  await page.getByRole('button', { name: 'Çıkış yap', exact: true }).click();
  await expect(page).toHaveURL('/login');
}

async function noOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
}

async function capture(page: Page, info: TestInfo, label: string) {
  await noOverflow(page);
  const output = process.env.PM_SCREENSHOT_DIR;
  if (output) {
    await mkdir(output, { recursive: true });
    await page.screenshot({
      path: join(output, `${info.project.name}-${label}.png`),
      fullPage: true,
      animations: 'disabled',
    });
  }
}

const lead = current.content.articles[0];
const third = current.content.articles[2];

test('steps through a private rehearsal, follows live progress and denies another reader', async ({
  page,
}, info) => {
  const { state } = await fixtureApi(page);
  await page.goto('/sunum/akis');
  await login(page);
  await expect(page.getByRole('heading', { name: lead.source.title })).toBeVisible();
  await page.getByRole('button', { name: 'Sonraki adım' }).click();
  await expect(
    page.getByText(`Yayımlanan seçkide ${current.content.articles.length} araştırma var.`),
  ).toBeVisible();
  await page.getByRole('button', { name: '5 Ufuk Raporu' }).click();
  await expect(page.getByText(current.content.outlook.synthesis.statement)).toBeVisible();
  await noOverflow(page);

  state.studio = {
    status: 'RUNNING',
    currentStep: 0,
    date: current.issueDate,
    updatedAt: new Date().toISOString(),
    research: [
      {
        topic: 'Robotik',
        stage: 'SCREENING',
        status: 'RUNNING',
        discovered: 12,
        screened: 0,
        accepted: 0,
        analyzed: 0,
        reused: 0,
      },
    ],
    discoveredTitle: lead.source.title,
    selected: null,
    written: null,
    outlook: null,
    issueId: null,
  };
  await page.reload();
  await expect(page.getByText('12 bulundu')).toBeVisible();
  await page.getByRole('button', { name: 'Görünümü sabitle' }).click();
  state.studio = {
    ...state.studio,
    currentStep: 2,
    analysis: {
      title: lead.source.title,
      output: 'Araştırmanın kayıtlı analiz özeti.',
      model: 'claude-sonnet',
    },
  };
  await expect(page.getByRole('heading', { name: 'Hangi araştırmayı bulduk?' })).toBeVisible();
  await page.getByRole('button', { name: 'Canlı adımı takip et' }).click();
  await expect(page.getByText('Araştırmanın kayıtlı analiz özeti.')).toBeVisible();
  await capture(page, info, 'studio-live-analysis');

  await page.goto('/');
  await logout(page);
  await page.goto('/sunum/akis');
  await login(page, bob.username);
  await expect(page.getByRole('heading', { name: 'Sayfa bulunamadı' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bir sayının yolculuğu' })).toHaveCount(0);
});

test('captures every reader screen and follows issue navigation', async ({ page }, info) => {
  await fixtureApi(page);
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Giriş yap' })).toBeVisible();
  await capture(page, info, '01-login');

  await page.getByRole('link', { name: 'Hesap oluşturun' }).click();
  await expect(page.getByLabel('E-posta adresi')).toBeVisible();
  await capture(page, info, '02-registration');
  await page.getByRole('link', { name: 'Giriş yapın' }).click();

  await login(page);
  await expect(page.getByRole('link', { name: 'Kapak dosyasını oku' })).toBeVisible();
  await expect(page.getByText('28 Kasım 2026', { exact: true }).first()).toBeVisible();
  await capture(page, info, '03-latest-edition');
  await page.getByRole('link', { name: 'Araştırmalar', exact: true }).click();
  await expect(page).toHaveURL('/#arastirma-gundemi');
  await expect(page.locator('#arastirma-gundemi')).toBeFocused();

  await page.getByRole('link', { name: 'Kapak dosyasını oku' }).click();
  await expect(page.getByRole('heading', { name: lead.headline, exact: true })).toBeVisible();
  await expect(
    page.getByText('Kanıt kapsamı · Özet ve seçilmiş tam metin pasajları'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bulgular', exact: true })).toHaveCount(1);
  await capture(page, info, '04-article');
  await page.getByText('Kaynak künyesinin tamamı', { exact: true }).click();
  await expect(page.locator('.source-details dd').first()).toContainText('Tam künye sonu');
  await expect(page.getByRole('link', { name: 'Özgün özet' })).toHaveAttribute(
    'href',
    /^https:\/\//,
  );
  await noOverflow(page);

  await page
    .getByRole('navigation', { name: 'Ana menü' })
    .getByRole('link', { name: 'Ufuk Raporu' })
    .click();
  await expect(page.getByRole('heading', { name: 'Ufuk Raporu', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Akademik Araştırma Fırsatları' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sektörel Uygulama Fırsatları' })).toBeVisible();
  await expect(
    page.getByText(current.content.outlook.insufficientEvidence.industry!),
  ).toBeVisible();
  await capture(page, info, '05-outlook');
  await page
    .getByRole('link', { name: `P3 · ${third.headline}` })
    .first()
    .click();
  await expect(page).toHaveURL(articlePath(current.id, third.key));
  await expect(page.getByRole('heading', { name: third.headline, exact: true })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Ana menü' })
    .getByRole('link', { name: 'Arşiv' })
    .click();
  await expect(page.getByRole('heading', { name: 'Arşiv', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: historical.content.cover.headline }),
  ).toBeVisible();
  await capture(page, info, '06-archive');
  await page.getByLabel('Yayın ayı').selectOption('2026-10');
  await expect(page.getByRole('link', { name: 'Sayıyı aç' })).toHaveCount(1);
  await page.getByRole('link', { name: 'Sayıyı aç' }).click();
  await expect(page).toHaveURL(issuePath(historical.id));
  await page.getByRole('link', { name: 'Kapak dosyasını oku' }).click();
  await expect(page.getByRole('heading', { name: 'Özetten çıkan bulgular' })).toBeVisible();
  await expect(page.getByText('Tarihsel sayı içeriği. <em>Kaynak metni</em>')).toBeVisible();
  await expect(page.locator('.article-text em')).toHaveCount(0);

  await page
    .getByRole('navigation', { name: 'Ana menü' })
    .getByRole('link', { name: 'Tercihler' })
    .click();
  await expect(page.getByLabel('Robotik bilgi düzeyi')).toBeVisible();
  await capture(page, info, '07-preferences');
});

test('registers a new reader and opens their first issue after a reload', async ({
  page,
  context,
}) => {
  const { state, preferences } = await fixtureApi(page);
  await page.goto('/register');
  await page.getByRole('button', { name: 'Hesap oluştur', exact: true }).click();
  await expect(page.getByText('En az 3 karakter girin.')).toBeVisible();
  await page.getByLabel('Kullanıcı adı', { exact: true }).fill('deneme-okur');
  await page.getByLabel('E-posta adresi', { exact: true }).fill('deneme@example.test');
  await page.getByLabel('Şifre', { exact: true }).fill('dogru-parola');
  await page.getByLabel('Şifreyi göster').click();
  await expect(page.getByLabel('Şifre', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByLabel('Şifreyi gizle').click();
  await page.getByRole('button', { name: 'Hesap oluştur', exact: true }).click();
  await expect(page).toHaveURL('/settings');
  await expect(
    page.getByRole('heading', { name: 'Okuma tercihlerinizi belirleyin' }),
  ).toBeVisible();
  const [cookie] = await context.cookies(new URL('/api/me', page.url()).href);
  expect(cookie).toMatchObject({
    name: 'pm_session',
    httpOnly: true,
    sameSite: 'Strict',
    path: '/api',
  });
  expect(
    await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]),
  ).toEqual([0, 0, '']);

  await page.reload();
  await expect(page.getByLabel('Saat dilimi', { exact: true })).toHaveValue('Europe/Istanbul');
  await page
    .getByRole('navigation', { name: 'Ana menü' })
    .getByRole('link', { name: 'Arşiv' })
    .click();
  await expect(page.getByRole('heading', { name: 'Arşiviniz henüz boş' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Ana menü' })
    .getByRole('link', { name: 'Son Sayı' })
    .click();
  await expect(page.getByRole('heading', { name: 'İlk sayınız henüz yayımlanmadı' })).toBeVisible();
  await page.getByRole('link', { name: 'Araştırma konularını seç' }).click();
  const start = page.getByRole('button', { name: 'Kaydet ve ilk sayımı hazırla' });
  await start.click();
  await expect(page.getByText('İlk sayınız için en az bir araştırma konusu seçin.')).toBeVisible();
  await page.getByLabel('Radyo frekansı (RF)', { exact: true }).check();
  await page.getByLabel('Kontrol sistemleri', { exact: true }).check();
  await start.click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'İlk sayınız hazırlanıyor' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'İlk sayınız hazırlanıyor' })).toBeVisible();
  expect(state.firstIssueStarts).toBe(1);
  const saved = [...preferences.values()].find(({ reader }) => reader.userId !== alice.id);
  expect(saved?.topics.map(({ topicKey }) => topicKey)).toEqual([
    'radio-frequency',
    'control-systems',
  ]);
  expect(saved?.reader.dailyEmailEnabled).toBe(false);
  state.firstIssueReady = true;
  await expect(page.getByRole('link', { name: 'Kapak dosyasını oku' })).toBeVisible();
  await page.getByRole('link', { name: 'Kapak dosyasını oku' }).click();
  await expect(page.getByRole('heading', { name: lead.headline, exact: true })).toBeVisible();
});

test('restores an intended route through expiry and isolates accounts and logout', async ({
  page,
  context,
}) => {
  const { state } = await fixtureApi(page);
  const article = articlePath(current.id, lead.key);
  await page.goto(`${article}#bolum-findings`);
  await expect(page).toHaveURL('/login');
  await page.getByLabel('Kullanıcı adı veya e-posta').fill(alice.email);
  await page.getByLabel('Şifre', { exact: true }).fill('hatali-parola');
  await page.getByRole('button', { name: 'Giriş yap', exact: true }).click();
  await expect(page.getByText('Kullanıcı adı, e-posta adresi veya şifre hatalı.')).toBeVisible();
  await login(page, alice.email);
  await expect(page).toHaveURL(`${article}#bolum-findings`);
  await expect(page.getByRole('heading', { name: lead.headline, exact: true })).toBeVisible();

  state.expired = true;
  await page.getByRole('button', { name: 'Faydalı', exact: true }).click();
  await expect(page).toHaveURL('/login');
  await expect(page.getByText(/Oturumunuz sona erdi/)).toBeVisible();
  await login(page, bob.username);
  await expect(page.getByRole('heading', { name: 'Bu sayı bulunamadı' })).toBeVisible();
  await expect(page.getByRole('heading', { name: lead.headline, exact: true })).toHaveCount(0);

  await logout(page);
  expect(await context.cookies(new URL('/api/me', page.url()).href)).toEqual([]);
  await page.goto('/archive');
  await expect(page).toHaveURL('/login');
});

test('persists article, report and independent preferences while preserving email', async ({
  page,
}) => {
  const { preferences } = await fixtureApi(page);
  await page.goto(articlePath(current.id, lead.key));
  await login(page);
  const helpful = page.getByRole('button', { name: 'Faydalı', exact: true });
  await helpful.click();
  await expect(helpful).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(helpful).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('navigation', { name: 'Ana menü' })
    .getByRole('link', { name: 'Ufuk Raporu' })
    .click();
  await expect(page).toHaveURL(outlookPath(current.id));
  const notHelpful = page.getByRole('button', { name: 'Faydalı değil', exact: true });
  await notHelpful.click();
  await expect(notHelpful).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(notHelpful).toHaveAttribute('aria-pressed', 'true');

  const nav = page.getByRole('navigation', { name: 'Ana menü' });
  await nav.getByRole('link', { name: 'Tercihler' }).click();
  await page.getByLabel('Robotik önceliği').selectOption('LOW');
  await page.getByLabel('Robotik bilgi düzeyi').selectOption('ADVANCED');
  await page.getByLabel('Tıp', { exact: true }).check();
  await expect(page.getByLabel('Tıp önceliği')).toHaveValue('MEDIUM');
  for (const topic of [
    'Radyo frekansı (RF)',
    'Havacılık ve uzay',
    'Makine öğrenmesi (ML)',
    'Doğal dil işleme (NLP)',
    'Bilgisayarlı görü',
    'Uydu sistemleri ve uzaktan algılama',
  ]) {
    await page.getByLabel(topic, { exact: true }).check();
  }
  await page.getByLabel('Radyo frekansı (RF) önceliği').selectOption('HIGH');
  await expect(page.getByText(/Sayıdaki yazı adedi/)).toBeVisible();

  await nav.getByRole('link', { name: 'Arşiv' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Düzenlemeye dön' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.getByLabel('Saat dilimi', { exact: true }).fill('Zaman/Bilinmiyor');
  await page.getByRole('button', { name: 'Tercihleri kaydet' }).click();
  await expect(page.getByText(/Geçerli bir saat dilimi girin/)).toBeVisible();
  const persisted = preferences.get(alice.id)!;
  preferences.set(alice.id, {
    ...persisted,
    reader: { ...persisted.reader, dailyEmailEnabled: false },
  });
  await page.getByLabel('Saat dilimi', { exact: true }).fill('UTC');
  await page.getByRole('button', { name: 'Tercihleri kaydet' }).click();
  await expect(page.getByText('Tercihler kaydedildi.')).toBeVisible();
  expect(preferences.get(alice.id)?.reader.dailyEmailEnabled).toBe(false);
  await page.reload();
  await expect(page.getByLabel('Robotik önceliği')).toHaveValue('LOW');
  await expect(page.getByLabel('Robotik bilgi düzeyi')).toHaveValue('ADVANCED');
  await expect(page.getByLabel('Saat dilimi', { exact: true })).toHaveValue('UTC');
  await expect(page.getByLabel('Tıp', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Radyo frekansı (RF) önceliği')).toHaveValue('HIGH');
  await expect(page.getByLabel('Doğal dil işleme (NLP)', { exact: true })).toBeChecked();
  await expect(
    page.getByLabel('Uydu sistemleri ve uzaktan algılama', { exact: true }),
  ).toBeChecked();
  await expect(page.getByLabel('Sinyal işleme', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('Sayı başına en fazla yazı')).toHaveCount(0);
});

test('recovers from session, archive and PDF errors and downloads stored bytes', async ({
  page,
}) => {
  const { state } = await fixtureApi(page);
  state.sessionFailure = true;
  await page.goto('/archive');
  await expect(page.getByRole('heading', { name: 'Oturum kontrol edilemedi' })).toBeVisible();
  state.sessionFailure = false;
  await page.getByRole('button', { name: 'Yeniden dene' }).click();
  await expect(page).toHaveURL('/login');
  state.issueFailure = true;
  await login(page);
  await expect(page.getByRole('heading', { name: 'Arşiv yüklenemedi' })).toBeVisible();
  state.issueFailure = false;
  await page.getByRole('button', { name: 'Yeniden dene' }).click();
  await expect(page.getByRole('link', { name: 'Sayıyı aç' })).toHaveCount(2);

  const button = page.getByRole('button', { name: 'Baskı PDF’ini indir' }).first();
  state.pdfFailure = true;
  await button.click();
  await expect(page.getByText('PDF indirilemedi. Yeniden deneyin.')).toBeVisible();
  state.pdfFailure = false;
  const pendingDownload = page.waitForEvent('download');
  await button.click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe('PaperMorning-2026-11-28.pdf');
  expect(await readFile((await download.path())!)).toEqual(storedPdf);
});

test('fits a tablet viewport', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Tablet boyutu masaüstü tarayıcıda ölçülür.');
  await fixtureApi(page);
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Giriş yap' })).toBeVisible();
  await noOverflow(page);
  await login(page);
  await expect(page.getByRole('link', { name: 'Kapak dosyasını oku' })).toBeVisible();
  await noOverflow(page);
  await page.getByRole('link', { name: 'Kapak dosyasını oku' }).click();
  await expect(page.getByRole('heading', { name: lead.headline, exact: true })).toBeVisible();
  await noOverflow(page);
});
