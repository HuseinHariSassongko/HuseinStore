import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 3300 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loket-e2e-'));
const ADMIN = { email: 'admin@loketgame.id', password: 'admin12345' };

const results = [];
const pageCopy = [];
const consoleErrors = [];

function check(name, cond, detail = '') {
  results.push({ name, ok: Boolean(cond), detail: detail ? String(detail) : '' });
  const tag = cond ? 'PASS' : 'FAIL';
  console.log(`${tag}  ${name}${!cond && detail ? `  -- ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(base + '/');
      if (res.ok) return true;
    } catch {
      /* not ready yet */
    }
    await sleep(200);
  }
  return false;
}

const server = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DB_PATH: path.join(tmpDir, 'e2e.db'),
    ADMIN_EMAIL: ADMIN.email,
    ADMIN_PASSWORD: ADMIN.password,
    ADMIN_NAME: 'Admin Toko',
    NODE_ENV: 'test',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});

let serverErr = '';
server.stderr.on('data', (chunk) => {
  serverErr += chunk.toString();
});
server.stdout.on('data', () => {});

let browser = null;
let fatal = '';
const buyer = { name: 'Uji Pembeli', email: `uji.${Date.now()}@contoh.id`, password: 'rahasia12345' };

function watch(page, label) {
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (/^Failed to load resource: the server responded with a status of \d+/.test(text)) return;
    consoleErrors.push(`[${label}] console: ${text}`);
  });
  page.on('pageerror', (err) => consoleErrors.push(`[${label}] pageerror: ${err.message}`));
  return page;
}

async function snap(page) {
  try {
    pageCopy.push(await page.locator('body').innerText());
  } catch {
    /* page may be navigating */
  }
}

async function goto(page, url) {
  const res = await page.goto(base + url, { waitUntil: 'load' });
  await snap(page);
  return res;
}

async function waitNav(page) {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await snap(page);
}

async function clickWait(page, selector, urlPattern) {
  const waiting = urlPattern ? page.waitForURL(urlPattern, { timeout: 10000 }).catch(() => null) : null;
  await page.click(selector);
  if (waiting) await waiting;
  await waitNav(page);
}

async function step(label, fn) {
  try {
    await fn();
  } catch (err) {
    check(label, false, `exception: ${String(err && err.message ? err.message : err).split('\n')[0]}`);
  }
}

async function noOverflow(page, label) {
  const m = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  check(`tidak ada overflow horizontal: ${label}`, m.sw <= m.iw + 1, `scrollWidth=${m.sw}, innerWidth=${m.iw}`);
}

async function minTargets(page, label) {
  const small = await page.evaluate(() => {
    const out = [];
    document
      .querySelectorAll('a.button, button.button, .chip, .theme-toggle, .nav-toggle, .footer-links a, .subnav a, .link-button, .breadcrumb a')
      .forEach((el) => {
        const r = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        if (r.width === 0 || r.height === 0 || style.display === 'none' || style.visibility === 'hidden') return;
        if (el.closest('[hidden]')) return;
        if (r.height < 43.5) out.push(`${el.className || el.tagName}:${Math.round(r.height)}`);
      });
    return out;
  });
  check(`target sentuh minimal 44px: ${label}`, small.length === 0, small.slice(0, 8).join(', '));
}

async function readStats(page) {
  return page.evaluate(() => {
    const out = {};
    document.querySelectorAll('.stat-card').forEach((card) => {
      const label = card.querySelector('.stat-label');
      const value = card.querySelector('.stat-value');
      if (label && value) out[label.textContent.trim()] = value.textContent.trim();
    });
    return out;
  });
}

async function placeOrder(page, { accountId, serverId, index = 0 }) {
  await page.locator('label.nominal').nth(index).click();
  const checked = await page.locator('input[name="item_id"]').nth(index).isChecked();
  if (!checked) throw new Error('radio nominal tidak terpilih setelah klik label');
  await page.fill('#account_id', accountId);
  if (serverId !== undefined) await page.fill('#server_id', serverId);
  await clickWait(page, 'button:has-text("Buat pesanan")', /\/orders\/\d+/);
  const m = /\/orders\/(\d+)/.exec(page.url());
  if (!m) throw new Error(`URL bukan halaman pesanan: ${page.url()}`);
  return Number(m[1]);
}

async function orderCode(page) {
  const kicker = await page.locator('.order-head .kicker').innerText();
  return kicker.replace(/^Pesanan\s+/, '').trim();
}

async function statusText(page) {
  return (await page.locator('.order-head .status').innerText()).trim();
}

async function headerLogout(page) {
  if (page.viewportSize() && page.viewportSize().width <= 860) {
    const expanded = await page.locator('[data-nav-toggle]').getAttribute('aria-expanded');
    if (expanded !== 'true') await page.click('[data-nav-toggle]');
  }
  await clickWait(page, '#primary-nav .link-button', /ok=logout/);
}

async function main() {
  const ready = await waitForServer();
  if (!ready) {
    console.error('Server tidak siap. stderr:', serverErr);
    process.exitCode = 1;
    return;
  }

  browser = await chromium.launch({ headless: true });

  const buyerCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = watch(await buyerCtx.newPage(), 'buyer');

  let gameHref = '';
  let gameSlug = '';
  let order1 = null;
  let order2 = null;
  let order3 = null;
  let order4 = null;
  let order1Code = '';
  let order3Code = '';

  await step('beranda & pencarian', async () => {
    const res = await goto(page, '/');
    check('beranda merespons 200', res.status() === 200, `status=${res.status()}`);
    check('judul utama tampil', await page.locator('h1.display').isVisible());
    check('nama toko baru tampil di header', (await page.locator('.brand-word').innerText()).trim() === 'Husen Store');
    check('judul halaman memakai nama toko baru', (await page.title()).startsWith('Husen Store'), await page.title());
    check('nama toko baru tampil di footer', (await page.locator('.footer-name').innerText()).trim() === 'Husen Store');
    const heroText = (await page.locator('h1.display').innerText()).replace(/\s+/g, ' ').trim();
    check('judul utama memakai teks baru', heroText === 'Isi saldo game, lanjut main tanpa jeda.', heroText);
    const cards = await page.locator('.game-card').count();
    check('katalog menampilkan 7 game contoh', cards === 7, `jumlah=${cards}`);
    check('catatan data contoh tampil di katalog', (await page.locator('.section-note').innerText()).includes('data contoh'));
    await page.locator('#katalog').scrollIntoViewIfNeeded();
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('.game-cover-img')).every((img) => img.complete && img.naturalWidth > 0),
      { timeout: 8000 }
    ).catch(() => {});
    const coverInfo = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('.game-cover-img'));
      return {
        count: imgs.length,
        loaded: imgs.filter((img) => img.complete && img.naturalWidth > 0).length,
        fallbacks: document.querySelectorAll('.game-cover-fallback').length,
        allLocal: imgs.every((img) => (img.getAttribute('src') || '').startsWith('/static/img/games/')),
      };
    });
    check('tujuh kartu katalog memakai logo game', coverInfo.count === 7 && coverInfo.loaded === 7 && coverInfo.fallbacks === 0 && coverInfo.allLocal, JSON.stringify(coverInfo));
    const coverFiles = ['mobile-legends.webp', 'free-fire.webp', 'pubg-mobile.jpg', 'genshin-impact.webp', 'valorant.webp', 'honkai-star-rail.webp', 'roblox.webp'];
    const coverStatuses = [];
    for (const file of coverFiles) {
      const r = await fetch(`${base}/static/img/games/${file}`);
      coverStatuses.push(`${file}:${r.status}:${(r.headers.get('content-type') || '').includes('image/')}`);
    }
    check('tujuh berkas logo game dapat dimuat', coverStatuses.every((s) => s.endsWith(':200:true')), coverStatuses.join(' '));
    check('tema awal terang', (await page.getAttribute('html', 'data-theme')) === 'light');
    const assetLinks = await page.evaluate(() => ({
      css: document.querySelector('link[rel="stylesheet"]') ? document.querySelector('link[rel="stylesheet"]').getAttribute('href') : '',
      js: Array.prototype.map.call(document.querySelectorAll('script[src]'), (el) => el.getAttribute('src')).join(' '),
    }));
    check('aset statis memakai versi cache', /^\/static\/css\/app\.css\?v=.+/.test(assetLinks.css) && assetLinks.js.includes('/static/js/theme.js?v=') && assetLinks.js.includes('/static/js/app.js?v='), JSON.stringify(assetLinks));
    await noOverflow(page, 'beranda desktop');
    await minTargets(page, 'beranda desktop');
    const videoInfo = await page.evaluate(async () => {
      const v = document.querySelector('[data-bg-video]');
      if (!v) return { missing: true };
      if (v.readyState < 2) {
        await new Promise((resolve) => {
          const done = () => resolve();
          v.addEventListener('loadeddata', done, { once: true });
          setTimeout(done, 8000);
        });
      }
      return {
        src: v.currentSrc || (v.querySelector('source') ? v.querySelector('source').src : ''),
        muted: v.muted,
        loop: v.loop,
        inline: v.playsInline,
        w: v.videoWidth,
        h: v.videoHeight,
        paused: v.paused,
        fit: getComputedStyle(v).objectFit,
        fixed: getComputedStyle(document.querySelector('.bg-scene')).position,
      };
    });
    check('video latar tampil dan berjalan', !videoInfo.missing && videoInfo.src.endsWith('/static/video/background.mp4') && videoInfo.w > 0 && videoInfo.h > 0 && !videoInfo.paused, JSON.stringify(videoInfo));
    check('video latar tanpa suara, berulang, dan inline', videoInfo.muted && videoInfo.loop && videoInfo.inline, JSON.stringify(videoInfo));
    check('video latar memenuhi layar', videoInfo.fit === 'cover' && videoInfo.fixed === 'fixed', `${videoInfo.fit} / ${videoInfo.fixed}`);
    const sceneStyle = await page.evaluate(() => ({
      veil: getComputedStyle(document.querySelector('.bg-veil')).backgroundColor,
      veilOpacity: Number(getComputedStyle(document.querySelector('.bg-veil')).opacity),
      filter: getComputedStyle(document.querySelector('.bg-video')).filter,
    }));
    check('selubung video memakai warna tema terang', sceneStyle.veil === 'rgb(245, 245, 242)' && sceneStyle.filter.includes('grayscale(1)') && sceneStyle.veilOpacity >= 0.75, JSON.stringify(sceneStyle));

    await page.click('[data-theme-toggle]');
    check('toggle tema mengubah ke gelap', (await page.getAttribute('html', 'data-theme')) === 'dark');
    check('preferensi tema tersimpan', (await page.evaluate(() => localStorage.getItem('lg-theme'))) === 'dark');
    check('meta theme-color ikut berubah', (await page.getAttribute('meta[name="theme-color"]', 'content')) === '#080808');
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const darkSceneBg = await page.evaluate(() => getComputedStyle(document.querySelector('.bg-scene')).backgroundColor);
    check('latar mode gelap diterapkan', darkBg === 'rgba(0, 0, 0, 0)' && darkSceneBg === 'rgb(8, 8, 8)', `${darkBg} / ${darkSceneBg}`);
    const darkIsNeutral = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      const hex = (name) => s.getPropertyValue(name).trim();
      return { accent: hex('--accent'), ink: hex('--ink'), bg: hex('--bg') };
    });
    check('palet mode gelap hitam putih tanpa aksen warna', /^#f5f5f0$/i.test(darkIsNeutral.accent) && /^#080808$/i.test(darkIsNeutral.bg), JSON.stringify(darkIsNeutral));
    const darkVeil = await page.evaluate(() => getComputedStyle(document.querySelector('.bg-veil')).backgroundColor);
    check('selubung video mengikuti tema gelap', darkVeil === 'rgb(8, 8, 8)', darkVeil);
    check('label tombol tema sesuai mode gelap', (await page.getAttribute('[data-theme-toggle]', 'aria-label')) === 'Ganti ke mode terang');
    await page.reload({ waitUntil: 'load' });
    check('tema gelap bertahan setelah muat ulang', (await page.getAttribute('html', 'data-theme')) === 'dark');
    await page.click('[data-theme-toggle]');
    const lightBg = await page.evaluate(() => getComputedStyle(document.querySelector('.bg-scene')).backgroundColor);
    const lightIsNeutral = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return { accent: s.getPropertyValue('--accent').trim(), bg: s.getPropertyValue('--bg').trim() };
    });
    check('toggle tema kembali ke terang', (await page.getAttribute('html', 'data-theme')) === 'light' && lightBg === 'rgb(245, 245, 242)', lightBg);
    check('palet mode terang hitam putih tanpa aksen warna', /^#0b0b0b$/i.test(lightIsNeutral.accent) && /^#f5f5f2$/i.test(lightIsNeutral.bg), JSON.stringify(lightIsNeutral));

    gameHref = await page.locator('.game-card').first().getAttribute('href');
    gameSlug = gameHref.split('/').pop();

    await page.fill('#search-q', 'Legends');
    await clickWait(page, '.search button[type="submit"]');
    const found = await page.locator('.game-card').count();
    const foundText = found === 1 ? await page.locator('.game-card').innerText() : '';
    check('pencarian "Legends" menyaring katalog', found === 1 && foundText.includes('Mobile Legends'), `hasil=${found}`);

    await page.fill('#search-q', 'zzzz');
    await clickWait(page, '.search button[type="submit"]', /[?&]q=zzzz/);
    check('pencarian kosong menampilkan empty state', await page.locator('.empty-title:has-text("Tidak ada game yang cocok")').isVisible());
    await clickWait(page, '.empty a.button', /\/$/);
    check('tombol lihat semua game memulihkan katalog', (await page.locator('.game-card').count()) === 7);

    const chip = page.locator('.chips a.chip:not(.is-active)').first();
    const chipText = (await chip.innerText()).trim();
    const chipCount = Number((await chip.locator('.chip-count').innerText()).trim());
    const chipHref = await chip.getAttribute('href');
    await clickWait(page, `.chips a.chip[href="${chipHref}"]`, /category=/);
    const filtered = await page.locator('.game-card').count();
    check(`filter kategori "${chipText.split(' ')[0]}" sesuai jumlah chip`, filtered === chipCount, `tampil=${filtered}, chip=${chipCount}`);
    await clickWait(page, '.chips a.chip:first-child', /\/$/);
  });

  await step('registrasi pembeli', async () => {
    await goto(page, '/login?err=login_required');
    check('pesan masuk dulu tampil dari parameter query', (await page.locator('.flash-err').innerText()).includes('Masuk dulu untuk melanjutkan'));
    await goto(page, gameHref);
    check('halaman game menampilkan ajakan masuk', await page.locator('.login-callout').isVisible());
    const detailCover = await page.evaluate(() => {
      const img = document.querySelector('.game-cover-lg .game-cover-img');
      return img ? { src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0, width: img.naturalWidth } : null;
    });
    check('halaman game memakai logo game', Boolean(detailCover && detailCover.loaded && detailCover.src.includes('/static/img/games/')), JSON.stringify(detailCover));
    await clickWait(page, '.login-callout a.button-primary', /\/login/);
    check('tombol masuk membawa parameter next', page.url().includes(`next=${encodeURIComponent(gameHref)}`), page.url());
    await clickWait(page, '.auth-alt a', /\/register/);
    await page.fill('#name', buyer.name);
    await page.fill('#email', buyer.email);
    await page.fill('#password', buyer.password);
    await page.fill('#confirm_password', buyer.password);
    await clickWait(page, 'button:has-text("Buat akun")', /\/game\//);
    check('registrasi mengembalikan ke halaman game', page.url().endsWith(gameHref), page.url());
    check('header menampilkan status masuk', await page.locator('#primary-nav a:has-text("Pesanan saya")').isVisible());
    check('registrasi tidak menampilkan pesan error', (await page.locator('.flash-err').count()) === 0);
  });

  await step('form pesanan: validasi & ringkasan', async () => {
    const radios = page.locator('input[name="item_id"]');
    const names = await radios.evaluateAll((els) => els.map((el) => el.dataset.itemName));
    const prices = await radios.evaluateAll((els) => els.map((el) => el.dataset.itemPrice));
    check('nominal tersedia minimal 2 pilihan', names.length >= 2, `jumlah=${names.length}`);
    const initialItem = (await page.locator('[data-summary-item]').innerText()).trim();
    check('ringkasan awal mengikuti nominal terpilih', initialItem === names[0], `ringkasan="${initialItem}", opsi="${names[0]}"`);
    await page.locator('label.nominal').nth(1).click();
    check('ringkasan nominal ikut berubah saat pilihan diganti', (await page.locator('[data-summary-item]').innerText()).trim() === names[1]);
    check('ringkasan harga ikut berubah saat pilihan diganti', (await page.locator('[data-summary-price]').innerText()).trim() === prices[1]);
    check('radio terpilih berpindah', await radios.nth(1).isChecked());

    const hasServer = (await page.locator('#server_id').count()) > 0;
    await page.fill('#account_id', '   ');
    if (hasServer) await page.fill('#server_id', '1234');
    await clickWait(page, 'button:has-text("Buat pesanan")');
    check('validasi server menampilkan pesan error', await page.locator('#err-account').isVisible());
    check('pesan error formulir tampil', (await page.locator('.form-error').innerText()).includes('Periksa kembali'));
    check('isian nominal bertahan setelah error', await radios.nth(1).isChecked());
    check('URL tetap di alur halaman game setelah error', new URL(page.url()).pathname.startsWith(gameHref), page.url());
  });

  await step('pesanan 1: buat, bayar, lapor', async () => {
    const hasServer = (await page.locator('#server_id').count()) > 0;
    await page.fill('#account_id', '987654321');
    if (hasServer) await page.fill('#server_id', '1234');
    await clickWait(page, 'button:has-text("Buat pesanan")', /\/orders\/\d+/);
    order1 = Number(/\/orders\/(\d+)/.exec(page.url())[1]);
    check('pesanan dibuat dan diarahkan ke halaman pembayaran', page.url().includes(`/orders/${order1}?ok=order_created`), page.url());
    check('flash pesanan dibuat tampil', await page.locator('.flash-ok').isVisible());
    order1Code = await orderCode(page);
    check('kode pesanan berawalan HS-', /^HS-[A-Z0-9]{6}$/.test(order1Code), order1Code);
    check('status awal menunggu pembayaran', (await statusText(page)) === 'Menunggu pembayaran', await statusText(page));
    const pay = await page.locator('.pay-card').innerText();
    check('instruksi transfer menampilkan data rekening contoh', pay.includes('Bank Contoh') && pay.includes('0000000000') && pay.includes('Nama Pemilik Toko'));
    check('peringatan rekening contoh tampil', await page.locator('.pay-card .notice-warn').isVisible());
    check('total tagihan tampil', pay.includes('Rp'));
    check('riwayat status punya 1 entri', (await page.locator('.timeline-item').count()) === 1);
    await noOverflow(page, 'detail pesanan desktop');
    await minTargets(page, 'detail pesanan desktop');

    await clickWait(page, 'button:has-text("Saya sudah transfer")', /ok=paid_reported/);
    check('status berubah menjadi menunggu verifikasi', (await statusText(page)) === 'Menunggu verifikasi', await statusText(page));
    check('kartu status menunggu verifikasi tampil', await page.locator('.state-card:has-text("Menunggu verifikasi admin")').isVisible());
    check('riwayat status bertambah menjadi 2 entri', (await page.locator('.timeline-item').count()) === 2);
    check('flash laporan terkirim tampil', await page.locator('.flash-ok').isVisible());
  });

  await step('pesanan 2: dialog konfirmasi batal', async () => {
    await goto(page, gameHref);
    const hasServer = (await page.locator('#server_id').count()) > 0;
    order2 = await placeOrder(page, { accountId: '111222333', serverId: hasServer ? '12' : undefined, index: 0 });
    check('pesanan kedua dibuat', page.url().includes(`/orders/${order2}`));
    await page.click('button:has-text("Batalkan pesanan")');
    check('dialog konfirmasi terbuka', await page.locator('#confirm-dialog').isVisible());
    check('judul dialog sesuai data-confirm-title', (await page.locator('#confirm-title').innerText()).trim() === 'Batalkan pesanan');
    check('pesan dialog sesuai data-confirm', (await page.locator('[data-confirm-message]').innerText()).includes('Batalkan pesanan ini'));
    await page.click('#confirm-dialog button[value="cancel"]');
    check('tombol batal menutup dialog', !(await page.locator('#confirm-dialog').isVisible()));
    check('status tetap menunggu pembayaran setelah batal', (await statusText(page)) === 'Menunggu pembayaran', await statusText(page));
    await page.click('button:has-text("Batalkan pesanan")');
    await clickWait(page, '[data-confirm-accept]', new RegExp(`/orders/${order2}\\?ok=order_cancelled`));
    check('konfirmasi meneruskan pembatalan', (await statusText(page)) === 'Dibatalkan', await statusText(page));
    check('flash pembatalan tampil', await page.locator('.flash-ok').isVisible());
  });

  await step('pesanan 3: siap ditolak admin', async () => {
    await goto(page, gameHref);
    const hasServer = (await page.locator('#server_id').count()) > 0;
    order3 = await placeOrder(page, { accountId: '555666777', serverId: hasServer ? '77' : undefined, index: 1 });
    order3Code = await orderCode(page);
    await clickWait(page, 'button:has-text("Saya sudah transfer")', /ok=paid_reported/);
    check('pesanan ketiga menunggu verifikasi', (await statusText(page)) === 'Menunggu verifikasi');
  });

  await step('pembeli tidak bisa membuka panel admin', async () => {
    const res = await goto(page, '/admin');
    check('akses /admin oleh pembeli ditolak 403', res.status() === 403, `status=${res.status()}`);
    check('halaman admin tidak dirender untuk pembeli', !(await page.locator('body').innerText()).includes('Ringkasan toko'));
  });

  await step('dashboard & akun pembeli', async () => {
    await goto(page, '/dashboard');
    check('dashboard menampilkan 3 pesanan', (await page.locator('.order-row').count()) === 3, `jumlah=${await page.locator('.order-row').count()}`);
    const dash = await page.locator('.order-list').innerText();
    check('dashboard memuat kode pesanan dan status', dash.includes(order1Code) && dash.includes('Menunggu verifikasi') && dash.includes('Dibatalkan'));
    await noOverflow(page, 'dashboard desktop');

    await goto(page, '/account');
    await page.fill('#name', 'Uji Pembeli Baru');
    await clickWait(page, 'form[action="/account/profile"] button[type="submit"]', /ok=profile_updated/);
    check('nama profil tersimpan', (await page.inputValue('#name')) === 'Uji Pembeli Baru');
    check('flash profil tampil', await page.locator('.flash-ok').isVisible());

    await page.fill('#current_password', buyer.password);
    await page.fill('#new_password', 'rahasiaBaru123');
    await page.fill('#confirm_new_password', 'rahasiaBaru123');
    await clickWait(page, 'form[action="/account/password"] button[type="submit"]', /ok=password_updated/);
    check('flash ganti kata sandi tampil', await page.locator('.flash-ok').isVisible());
  });

  await step('keluar & masuk ulang dengan kata sandi baru', async () => {
    await goto(page, '/account');
    await clickWait(page, '#primary-nav .link-button', /ok=logout/);
    check('keluar mengarah ke beranda dengan flash', await page.locator('.flash-ok').isVisible() && (await page.locator('#primary-nav a:has-text("Masuk")').isVisible()));
    await goto(page, '/login');
    await page.fill('#email', buyer.email);
    await page.fill('#password', buyer.password);
    await clickWait(page, 'button:has-text("Masuk")');
    check('kata sandi lama ditolak', (await page.locator('.flash-err').isVisible()) && page.url().endsWith('/login'));
    await page.fill('#email', buyer.email);
    await page.fill('#password', 'rahasiaBaru123');
    await clickWait(page, 'button:has-text("Masuk")', /\/dashboard/);
    buyer.password = 'rahasiaBaru123';
    check('kata sandi baru berhasil untuk masuk', page.url().endsWith('/dashboard'));
  });

  const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const admin = watch(await adminCtx.newPage(), 'admin');

  await step('admin: login & ringkasan', async () => {
    await goto(admin, '/login');
    await admin.fill('#email', ADMIN.email);
    await admin.fill('#password', ADMIN.password);
    await clickWait(admin, 'button:has-text("Masuk")', /\/admin$/);
    check('admin diarahkan ke panel admin', admin.url().endsWith('/admin'));
    check('judul ringkasan toko tampil', (await admin.locator('h1').innerText()).includes('Ringkasan toko'));
    check('peringatan kata sandi bawaan tampil', await admin.locator('.notice-warn:has-text("Kata sandi admin masih bawaan")').isVisible());
    const stats = await readStats(admin);
    check('kartu statistik lengkap (7 kartu)', Object.keys(stats).length === 7, JSON.stringify(stats));
    check('focal "Menunggu verifikasi" bernilai 2', stats['Menunggu verifikasi'] === '2', stats['Menunggu verifikasi']);
    check('kartu "Belum dibayar" tersedia', stats['Belum dibayar'] === '0', stats['Belum dibayar']);
    const span = await admin.evaluate(() => getComputedStyle(document.querySelector('.stat-focal')).gridColumnStart);
    check('kartu focal membentang 2 kolom di desktop', span === 'span 2', span);
    await noOverflow(admin, 'ringkasan admin desktop');
    await minTargets(admin, 'ringkasan admin desktop');
  });

  await step('admin: daftar & filter pesanan', async () => {
    await goto(admin, '/admin/orders');
    check('daftar pesanan memuat 3 baris', (await admin.locator('.table tbody tr').count()) === 3, `baris=${await admin.locator('.table tbody tr').count()}`);
    await clickWait(admin, '.chips a.chip:has-text("Menunggu verifikasi")', /status=awaiting_verification/);
    check('filter menunggu verifikasi menampilkan 2 pesanan', (await admin.locator('.table tbody tr').count()) === 2);
    const searchUrl = await admin.locator('.chips a.chip.is-active').getAttribute('href');
    await admin.fill('#order-q', order1Code);
    await clickWait(admin, 'form.search-compact button[type="submit"]', /[?&]q=/);
    check('pencarian kode pesanan dengan filter status', (await admin.locator('.table tbody tr').count()) === 1 && (await admin.locator('.table').innerText()).includes(order1Code), `baris=${await admin.locator('.table tbody tr').count()}`);
    await clickWait(admin, 'form.search-compact a:has-text("Reset")', /\/admin\/orders$/);
    check('reset pencarian memulihkan daftar', (await admin.locator('.table tbody tr').count()) === 3, `href=${searchUrl}`);
  });

  await step('admin: verifikasi lalu selesaikan pesanan', async () => {
    await goto(admin, '/admin/orders');
    await clickWait(admin, `.table a:has-text("${order1Code}")`, new RegExp(`/admin/orders/${order1}$`));
    check('detail pesanan admin terbuka', (await admin.locator('h2:has-text("Verifikasi pembayaran")').isVisible()));
    check('peringatan rekening contoh tampil di detail admin', await admin.locator('.pay-card .notice-warn').isVisible());
    await clickWait(admin, 'button:has-text("Verifikasi pembayaran")', /ok=order_verified/);
    check('verifikasi mengubah status menjadi diproses', (await statusText(admin)) === 'Diproses', await statusText(admin));
    check('form proses pesanan tampil', await admin.locator('h2:has-text("Proses pesanan")').isVisible());
    await clickWait(admin, 'button:has-text("Tandai selesai")', /ok=order_completed/);
    check('tandai selesai mengubah status menjadi selesai', (await statusText(admin)) === 'Selesai', await statusText(admin));
    check('riwayat status selesai punya 4 entri', (await admin.locator('.timeline-item').count()) === 4, `entri=${await admin.locator('.timeline-item').count()}`);
    check('opsi tolak hilang setelah selesai', (await admin.locator('details.disclosure').count()) === 0);
  });

  await step('admin: tolak pesanan dengan alasan', async () => {
    await goto(admin, '/admin/orders');
    await clickWait(admin, `.table a:has-text("${order3Code}")`, new RegExp(`/admin/orders/${order3}$`));
    await admin.locator('details.disclosure > summary').click();
    check('panel tolak terbuka', await admin.locator('#reason').isVisible());
    await admin.fill('#reason', 'Dana transfer tidak ditemukan di mutasi rekening.');
    await admin.click('details.disclosure button[type="submit"]');
    check('dialog konfirmasi tolak terbuka', await admin.locator('#confirm-dialog').isVisible());
    check('judul dialog tolak sesuai', (await admin.locator('#confirm-title').innerText()).trim() === 'Tolak pesanan');
    await clickWait(admin, '[data-confirm-accept]', /ok=order_rejected/);
    check('penolakan mengubah status menjadi ditolak', (await statusText(admin)) === 'Ditolak', await statusText(admin));
    check('alasan penolakan tersimpan', (await admin.locator('.state-bad').innerText()).includes('Dana transfer tidak ditemukan'));
    check('flash penolakan tampil', await admin.locator('.flash-ok').isVisible());
  });

  await step('pembeli melihat alasan penolakan & halaman admin pengguna', async () => {
    await goto(page, `/orders/${order3}`);
    check('pembeli melihat status ditolak dan alasannya', (await statusText(page)) === 'Ditolak' && (await page.locator('.reject-reason').innerText()).includes('Dana transfer tidak ditemukan'));
    await goto(admin, '/admin/users');
    const body = await admin.locator('.table').innerText();
    check('daftar pengguna memuat pembeli dan admin', body.includes(buyer.email) && body.includes(ADMIN.email), 'pengguna tidak lengkap');
    check('daftar pengguna tidak memuat hash sandi', !body.includes('$2') && !body.toLowerCase().includes('password_hash'));
    check('pengguna menampilkan peran', body.includes('Admin') && body.includes('Pembeli'));
  });

  await step('admin: katalog game dan nominal CRUD', async () => {
    await goto(admin, '/admin/games');
    await clickWait(admin, 'a:has-text("Tambah game")', /\/admin\/games\/new$/);
    await admin.fill('#name', 'Game Uji Otomatis');
    await admin.fill('#publisher', 'Studio Uji');
    await admin.fill('#category', 'RPG');
    await admin.fill('#currency_label', 'Koin');
    await admin.fill('#sort_order', '50');
    await admin.fill('#description', 'Game contoh untuk menguji alur katalog dan nominal.');
    await clickWait(admin, 'button:has-text("Simpan & kelola nominal")', /\/admin\/games\/\d+\?ok=game_created/);
    const gameAdminUrl = new URL(admin.url()).pathname;
    check('game baru tersimpan dan membuka halaman kelola', /\/admin\/games\/\d+$/.test(gameAdminUrl), admin.url());
    check('slug game baru terbentuk', (await admin.locator('.kicker').innerText()).includes('game-uji-otomatis'), await admin.locator('.kicker').innerText());
    check('empty state nominal tampil', await admin.locator('.empty-title:has-text("Belum ada nominal")').isVisible());

    await admin.fill('#new-item-name', '100 Koin');
    await admin.fill('#new-item-price', '15000');
    await clickWait(admin, 'form.inline-form button[type="submit"]');
    const itemText = await admin.locator('.item-row').first().innerText();
    check('nominal baru tampil di daftar', itemText.includes('100 Koin') && /Rp\s?15\.000/.test(itemText), itemText.replace(/\n/g, ' | '));
    const publicUrl = '/game/game-uji-otomatis';
    const res = await goto(admin, publicUrl);
    check('game baru tampil di halaman publik', res.status() === 200 && (await admin.locator('h1').innerText()).includes('Game Uji Otomatis'));
    check('nominal baru tampil di halaman publik', (await admin.locator('label.nominal').innerText()).includes('100 Koin'));

    await goto(admin, gameAdminUrl);
    await clickWait(admin, 'button:has-text("Nonaktifkan game")', /ok=game_updated|ok=game_toggled|ok=game_saved/);
    check('game bisa dinonaktifkan', (await admin.locator('.page-actions .status').innerText()).includes('Nonaktif'), await admin.locator('.page-actions .status').innerText());
    const hidden = await goto(admin, publicUrl);
    check('game nonaktif tidak bisa diakses publik (404)', hidden.status() === 404, `status=${hidden.status()}`);
    await goto(admin, gameAdminUrl);
    await clickWait(admin, 'button:has-text("Aktifkan game")');
    check('game bisa diaktifkan kembali', (await admin.locator('.page-actions .status').innerText()).includes('Aktif'));

    await clickWait(admin, '.item-row-actions button:has-text("Nonaktifkan")');
    check('nominal bisa dinonaktifkan', (await admin.locator('.item-meta').innerText()).includes('Nonaktif'));
    await goto(admin, publicUrl);
    check('game tanpa nominal aktif menampilkan empty state', await admin.locator('.empty-title:has-text("Nominal belum tersedia")').isVisible());
    await goto(admin, gameAdminUrl);
    await clickWait(admin, '.item-row-actions button:has-text("Aktifkan")');
    check('nominal bisa diaktifkan kembali', (await admin.locator('.item-meta').innerText()).includes('Aktif'));

    await admin.click('.item-row-actions button:has-text("Hapus")');
    check('dialog hapus nominal terbuka', await admin.locator('#confirm-dialog').isVisible());
    await clickWait(admin, '[data-confirm-accept]');
    check('nominal terhapus', (await admin.locator('.item-row').count()) === 0 && (await admin.locator('.empty-title:has-text("Belum ada nominal")').isVisible()));

    await goto(admin, gameAdminUrl);
    await admin.click('.page-actions button:has-text("Hapus game")');
    check('dialog hapus game terbuka', await admin.locator('#confirm-dialog').isVisible());
    await clickWait(admin, '[data-confirm-accept]', /\/admin\/games$/);
    check('game uji terhapus dari katalog admin', !(await admin.locator('.table').innerText()).includes('Game Uji Otomatis'));
  });

  await step('admin: pengaturan pembayaran', async () => {
    await goto(admin, '/admin/settings');
    check('peringatan rekening contoh tampil di pengaturan', await admin.locator('.notice-warn:has-text("Rekening ini masih data contoh")').isVisible());
    await admin.fill('#bank_name', 'Bank Uji');
    await admin.fill('#account_number', '1234567890');
    await admin.fill('#account_holder', 'Toko Uji');
    await admin.fill('#note', 'Cantumkan kode pesanan di berita transfer.');
    await clickWait(admin, 'button:has-text("Simpan pengaturan")', /ok=settings_saved/);
    check('pengaturan tersimpan', await admin.locator('.flash-ok').isVisible());
    check('peringatan rekening contoh hilang setelah disimpan', (await admin.locator('.notice-warn').count()) === 0);
    check('nilai pengaturan bertahan', (await admin.inputValue('#bank_name')) === 'Bank Uji' && (await admin.inputValue('#account_number')) === '1234567890');
  });

  await step('pembeli: pesanan baru memakai rekening toko', async () => {
    await goto(page, gameHref);
    check('form pesanan pembeli tidak lagi menampilkan peringatan rekening contoh', (await page.locator('.notice-warn').count()) === 0);
    const hasServer = (await page.locator('#server_id').count()) > 0;
    order4 = await placeOrder(page, { accountId: '444555666', serverId: hasServer ? '88' : undefined, index: 1 });
    const pay = await page.locator('.pay-card').innerText();
    check('rekening baru tampil di instruksi transfer', pay.includes('Bank Uji') && pay.includes('1234567890') && pay.includes('Toko Uji'));
    check('catatan transfer dari pengaturan tampil', pay.includes('Cantumkan kode pesanan di berita transfer.'));
    check('peringatan rekening contoh tidak muncul di pesanan baru', (await page.locator('.pay-card .notice-warn').count()) === 0);
    check('status pesanan keempat menunggu pembayaran', (await statusText(page)) === 'Menunggu pembayaran', await statusText(page));
  });

  await step('admin: ringkasan akhir sesuai data nyata', async () => {
    await goto(admin, '/admin');
    const stats = await readStats(admin);
    check('ringkasan akhir: belum dibayar 1', stats['Belum dibayar'] === '1', stats['Belum dibayar']);
    check('ringkasan akhir: menunggu verifikasi 0', stats['Menunggu verifikasi'] === '0', stats['Menunggu verifikasi']);
    check('ringkasan akhir: selesai 1', stats['Selesai'] === '1', stats['Selesai']);
    check('ringkasan akhir: pengguna terdaftar 2', stats['Pengguna terdaftar'] === '2', stats['Pengguna terdaftar']);
    check('ringkasan akhir: game aktif kembali 7', stats['Game aktif'] === '7', stats['Game aktif']);
    const revenue = stats['Omzet selesai'] || '';
    check('omzet selesai berupa rupiah', /^Rp\s?[\d.]+$/.test(revenue), revenue);
    await goto(admin, '/admin/orders?status=completed');
    check('daftar selesai memuat pesanan pertama', (await admin.locator('.table').innerText()).includes(order1Code));
  });

  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
  const mobile = watch(await mobileCtx.newPage(), 'mobile');

  await step('mobile: navigasi, tema, dan halaman publik', async () => {
    await goto(mobile, '/');
    await noOverflow(mobile, 'beranda 390px');
    await minTargets(mobile, 'beranda 390px');
    const navVisibleBefore = await mobile.locator('#primary-nav').isVisible();
    check('menu navigasi tersembunyi di mobile', !navVisibleBefore);
    await mobile.click('[data-nav-toggle]');
    check('tombol menu membuka navigasi', (await mobile.locator('#primary-nav').isVisible()) && (await mobile.getAttribute('[data-nav-toggle]', 'aria-expanded')) === 'true');
    await mobile.keyboard.press('Escape');
    check('Escape menutup navigasi', !(await mobile.locator('#primary-nav').isVisible()) && (await mobile.getAttribute('[data-nav-toggle]', 'aria-expanded')) === 'false');
    const focused = await mobile.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-nav-toggle'));
    check('fokus kembali ke tombol menu setelah Escape', focused);
    await mobile.click('[data-theme-toggle]');
    check('toggle tema berfungsi di mobile', (await mobile.getAttribute('html', 'data-theme')) === 'dark');
    await mobile.click('[data-nav-toggle]');
    await clickWait(mobile, '#primary-nav a:has-text("Masuk")', /\/login$/);
    await mobile.fill('#email', ADMIN.email);
    await mobile.fill('#password', ADMIN.password);
    await clickWait(mobile, 'button:has-text("Masuk")', /\/admin$/);
    check('login admin berhasil di mobile', mobile.url().endsWith('/admin'));
    await noOverflow(mobile, 'ringkasan admin 390px');
    const cols = await mobile.evaluate(() => getComputedStyle(document.querySelector('.stat-grid')).gridTemplateColumns.split(' ').length);
    check('grid statistik menjadi 1 kolom di mobile', cols === 1, `kolom=${cols}`);
  });

  await step('mobile: tabel admin & halaman pesanan', async () => {
    await goto(mobile, '/admin/orders');
    await noOverflow(mobile, 'daftar pesanan admin 390px');
    await minTargets(mobile, 'daftar pesanan admin 390px');
    const theadHidden = await mobile.evaluate(() => {
      const r = document.querySelector('.table thead').getBoundingClientRect();
      return r.width <= 1 && r.height <= 1;
    });
    check('header tabel disembunyikan saat tabel bertumpuk', theadHidden);
    const labelShown = await mobile.evaluate(() => {
      const td = document.querySelector('.table td[data-label]');
      return td ? getComputedStyle(td, '::before').content : '';
    });
    check('label sel tabel tampil lewat data-label', labelShown.includes('Pesanan'), labelShown);
    await goto(mobile, '/admin/orders');
    const pendingRow = mobile.locator('.table tbody tr', { hasText: order1Code });
    check('tabel mobile tetap memuat pesanan selesai', (await pendingRow.count()) === 1);
    await goto(mobile, `/admin/orders/${order4}`);
    await noOverflow(mobile, 'detail pesanan admin 390px');
    await goto(mobile, '/admin/games');
    await noOverflow(mobile, 'katalog admin 390px');
    await goto(mobile, '/admin/settings');
    await noOverflow(mobile, 'pengaturan admin 390px');
    await goto(mobile, '/admin/users');
    await noOverflow(mobile, 'pengguna admin 390px');

    await goto(mobile, '/');
    await headerLogout(mobile);
    check('keluar dari admin di mobile', mobile.url().includes('ok=logout'));
    await goto(mobile, '/login');
    await mobile.fill('#email', buyer.email);
    await mobile.fill('#password', buyer.password);
    await clickWait(mobile, 'button:has-text("Masuk")', /\/dashboard/);
    check('login pembeli di mobile berhasil', mobile.url().endsWith('/dashboard'));
    await noOverflow(mobile, 'dashboard 390px');
    await goto(mobile, `/orders/${order4}`);
    await noOverflow(mobile, 'detail pesanan pembeli 390px');
    await minTargets(mobile, 'detail pesanan pembeli 390px');
    check('instruksi transfer mobile memakai rekening toko', (await mobile.locator('.pay-card').innerText()).includes('Bank Uji'));
  });

  await step('prefers-reduced-motion mematikan animasi latar', async () => {
    const rmCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', colorScheme: 'light' });
    const rm = watch(await rmCtx.newPage(), 'reduced');
    await goto(rm, '/');
    const rmState = await rm.evaluate(async () => {
      const v = document.querySelector('[data-bg-video]');
      if (!v) return { missing: true };
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { paused: v.paused, display: getComputedStyle(v).display };
    });
    check('video latar nonaktif saat reduced motion', !rmState.missing && rmState.paused && rmState.display === 'none', JSON.stringify(rmState));
    await rmCtx.close();
  });

  await step('pemeriksaan akhir lintas halaman', async () => {
    check('tidak ada error konsol atau error halaman', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' || '));
    const allCopy = pageCopy.join('\n');
    check('salinan halaman tidak memakai em dash', !allCopy.includes('\u2014'), 'ditemukan karakter em dash');
    check('salinan halaman memuat penanda data contoh', allCopy.includes('data contoh'));
  });
}

try {
  await main();
} catch (err) {
  fatal = String(err && err.stack ? err.stack : err);
  console.error('FATAL', fatal);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  await sleep(300);
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup errors on Windows locks */
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\nRingkasan: ${results.length - failed.length}/${results.length} lulus, ${failed.length} gagal.`);
if (failed.length > 0) {
  console.log('Gagal:');
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` -- ${f.detail}` : ''}`);
}
if (serverErr.trim() && fatal) console.log('Server stderr:\n' + serverErr.trim());
if (!results.length && fatal) process.exitCode = 1;
else process.exitCode = failed.length > 0 || Boolean(fatal) ? 1 : 0;
