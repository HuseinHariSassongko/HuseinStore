import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { attachUser, cookiesMiddleware, csrfMiddleware } from './auth.js';
import { purgeExpiredSessions } from './db.js';
import { flashFromQuery } from './messages.js';
import { formatDate, initials, rupiah } from './format.js';
import { STATUS_ORDER, statusMeta } from './status.js';
import publicRoutes from './routes/public.js';
import adminRoutes from './routes/admin.js';

const app = express();
const coversDir = path.join(config.rootDir, 'public', 'img', 'games');
const coverSlugs = new Set();
const coverImageMap = new Map();
if (fs.existsSync(coversDir)) {
  for (const name of fs.readdirSync(coversDir)) {
    const svg = /^(.+)\.svg$/i.exec(name);
    const raster = /^(.+)\.(webp|jpe?g|png)$/i.exec(name);
    if (svg) coverSlugs.add(svg[1]);
    if (raster && !coverImageMap.has(raster[1])) coverImageMap.set(raster[1], `/static/img/games/${name}`);
  }
}

const assetVersion = ['css/app.css', 'js/theme.js', 'js/app.js']
  .map((file) => {
    try {
      return Math.floor(fs.statSync(path.join(config.rootDir, 'public', file)).mtimeMs).toString(36);
    } catch {
      return '0';
    }
  })
  .join('.');

app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(config.rootDir, 'src', 'views'));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'"
  );
  next();
});

app.use(
  '/static',
  express.static(path.join(config.rootDir, 'public'), {
    maxAge: config.isProd ? '7d' : 0,
    etag: true,
    index: false,
  })
);

app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(cookiesMiddleware);
app.use(attachUser);

function qs(params) {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    sp.set(key, String(value));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

app.use((req, res, next) => {
  res.locals.currentPath = req.path;
  res.locals.flash = flashFromQuery(req.query);
  res.locals.storeName = config.storeName;
  res.locals.assetVer = assetVersion;
  res.locals.year = new Date().getFullYear();
  res.locals.rupiah = rupiah;
  res.locals.formatDate = formatDate;
  res.locals.initials = initials;
  res.locals.hasCover = (slug) => coverSlugs.has(String(slug));
  res.locals.coverImage = (slug) => coverImageMap.get(String(slug)) || '';
  res.locals.statusMeta = statusMeta;
  res.locals.statusOrder = STATUS_ORDER;
  res.locals.qs = qs;
  next();
});

app.use(csrfMiddleware);

app.use('/', publicRoutes);
app.use('/admin', adminRoutes);

app.use((req, res) => {
  res.status(404).render('error', {
    title: `Halaman tidak ditemukan | ${config.storeName}`,
    code: '404',
    heading: 'Halaman tidak ditemukan',
    message: 'Alamat yang kamu buka tidak ada atau sudah dipindahkan.',
    backHref: '/',
    backLabel: 'Kembali ke beranda',
  });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[error]', err && err.stack ? err.stack : err);
  if (res.headersSent) return;
  try {
    res.status(500).render('error', {
      title: `Terjadi kesalahan | ${config.storeName}`,
      code: '500',
      heading: 'Ada yang salah di server',
      message: 'Coba muat ulang halaman sebentar lagi. Jika masih gagal, hubungi admin toko.',
      backHref: '/',
      backLabel: 'Kembali ke beranda',
    });
  } catch {
    res.status(500).type('text/plain').send('Terjadi kesalahan di server.');
  }
});

purgeExpiredSessions();
const cleanupTimer = setInterval(purgeExpiredSessions, 60 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

export { app };
