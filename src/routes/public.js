import express from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db, tx, getPaymentSettings } from '../db.js';
import { config } from '../config.js';
import { cleanText, escapeLike, isEmail, toId } from '../format.js';
import { ERR } from '../messages.js';
import { ACTIVE_STATUSES } from '../status.js';
import {
  clearLoginFailures,
  createSession,
  currentTokenHash,
  destroySession,
  dropOtherSessions,
  homeFor,
  isLoginLimited,
  recordLoginFailure,
  requireAuth,
  safeNext,
} from '../auth.js';

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('husen-store-dummy-password', 10);
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function genOrderCode() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let code = 'HS-';
    for (let i = 0; i < 6; i += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    const exists = db.prepare('SELECT id FROM orders WHERE code = ?').get(code);
    if (!exists) return code;
  }
  return 'HS-' + Date.now().toString(36).toUpperCase();
}

function renderGame(req, res, game, opts = {}) {
  const items = db
    .prepare('SELECT * FROM items WHERE game_id = ? AND active = 1 ORDER BY sort_order ASC, price ASC')
    .all(game.id);
  let selectedId = Number(opts.itemId) || 0;
  if (!items.some((it) => Number(it.id) === selectedId)) {
    selectedId = items.length ? Number(items[0].id) : 0;
  }
  const flash = opts.formError ? null : (opts.flash ?? res.locals.flash ?? null);
  res.status(opts.status || 200).render('game', {
    title: `${game.name} | Top up ${game.currency_label} di ${config.storeName}`,
    game,
    items,
    selectedId,
    form: { accountId: opts.accountId || '', serverId: opts.serverId || '' },
    errors: opts.errors || {},
    formError: opts.formError || '',
    flash,
  });
}

router.get('/', (req, res) => {
  const q = cleanText(req.query.q, 60);
  const rawCategory = cleanText(req.query.category, 40);
  const categories = db
    .prepare(
      `SELECT g.category AS category, COUNT(DISTINCT g.id) AS n
       FROM games g JOIN items i ON i.game_id = g.id AND i.active = 1
       WHERE g.active = 1
       GROUP BY g.category
       ORDER BY g.category COLLATE NOCASE ASC`
    )
    .all();
  const category = categories.some((c) => c.category === rawCategory) ? rawCategory : '';

  const where = ['g.active = 1'];
  const params = [];
  if (category) {
    where.push('g.category = ?');
    params.push(category);
  }
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push(
      `(g.name LIKE ? ESCAPE '\\' OR g.publisher LIKE ? ESCAPE '\\' OR g.currency_label LIKE ? ESCAPE '\\' OR g.category LIKE ? ESCAPE '\\')`
    );
    params.push(like, like, like, like);
  }

  const games = db
    .prepare(
      `SELECT g.*, MIN(i.price) AS min_price, COUNT(i.id) AS item_count
       FROM games g JOIN items i ON i.game_id = g.id AND i.active = 1
       WHERE ${where.join(' AND ')}
       GROUP BY g.id
       ORDER BY g.sort_order ASC, g.name COLLATE NOCASE ASC`
    )
    .all(...params);

  const totalGames = Number(
    db
      .prepare(
        `SELECT COUNT(DISTINCT g.id) AS n
         FROM games g JOIN items i ON i.game_id = g.id AND i.active = 1
         WHERE g.active = 1`
      )
      .get().n
  );

  res.render('home', {
    title: `${config.storeName} | Top up game lewat transfer`,
    q,
    category,
    categories,
    games,
    totalGames,
    hasFilter: Boolean(q || category),
  });
});

router.get('/game/:slug', (req, res, next) => {
  const game = db.prepare('SELECT * FROM games WHERE slug = ? AND active = 1').get(req.params.slug);
  if (!game) return next();
  renderGame(req, res, game);
});

router.post('/game/:slug/orders', (req, res, next) => {
  const game = db.prepare('SELECT * FROM games WHERE slug = ? AND active = 1').get(req.params.slug);
  if (!game) return next();
  if (!req.user) {
    return res.redirect(`/login?next=${encodeURIComponent('/game/' + game.slug)}&err=login_required`);
  }

  const items = db
    .prepare('SELECT * FROM items WHERE game_id = ? AND active = 1 ORDER BY sort_order ASC, price ASC')
    .all(game.id);
  const itemId = toId(req.body.item_id);
  const item = items.find((it) => Number(it.id) === itemId);
  const accountId = cleanText(req.body.account_id, 80);
  const serverId = cleanText(req.body.server_id, 40);
  const errors = {};

  if (!item) errors.item = 'Pilih nominal yang tersedia.';
  if (accountId.length < 3 || accountId.length > 64) {
    errors.account = 'Isi ID akun 3 sampai 64 karakter.';
  }
  if (Number(game.requires_server) === 1 && (serverId.length < 1 || serverId.length > 40)) {
    errors.server = `Isi ${game.server_label} 1 sampai 40 karakter.`;
  }
  if (Object.keys(errors).length > 0) {
    return renderGame(req, res, game, {
      status: 422,
      itemId: itemId || 0,
      accountId,
      serverId,
      errors,
      formError: 'Periksa kembali isian yang ditandai.',
    });
  }

  const code = genOrderCode();
  const orderId = tx(() => {
    const info = db
      .prepare(
        `INSERT INTO orders (code, user_id, game_id, item_id, game_name, item_name, price, account_id, server_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        code,
        req.user.id,
        game.id,
        item.id,
        game.name,
        item.name,
        Number(item.price),
        accountId,
        Number(game.requires_server) === 1 ? serverId : ''
      );
    const id = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(
      id,
      'pending',
      'Pesanan dibuat. Menunggu pembayaran.'
    );
    return id;
  });

  res.redirect(`/orders/${orderId}?ok=order_created`);
});

function loginView(res, status, { next = '', email = '', flash = null } = {}) {
  return res.status(status).render('login', {
    title: `Masuk | ${config.storeName}`,
    next,
    email,
    flash: flash || res.locals.flash || null,
  });
}

router.get('/login', (req, res) => {
  const next = safeNext(req.query.next);
  if (req.user) return res.redirect(next || homeFor(req.user));
  loginView(res, 200, { next });
});

router.post('/login', (req, res) => {
  const email = cleanText(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next);

  if (isLoginLimited(req, email)) {
    return loginView(res, 429, { next, email, flash: { type: 'err', text: ERR.rate_limited } });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const passwordOk = user
    ? bcrypt.compareSync(password, user.password_hash)
    : bcrypt.compareSync(password, DUMMY_HASH);

  if (!user || !passwordOk) {
    recordLoginFailure(req, email);
    return loginView(res, 401, { next, email, flash: { type: 'err', text: ERR.invalid_credentials } });
  }

  clearLoginFailures(req, email);
  createSession(Number(user.id), res);
  res.redirect(next || homeFor(user));
});

function registerView(res, status, { next = '', name = '', email = '', flash = null } = {}) {
  return res.status(status).render('register', {
    title: `Buat akun | ${config.storeName}`,
    next,
    values: { name, email },
    flash: flash || res.locals.flash || null,
  });
}

router.get('/register', (req, res) => {
  const next = safeNext(req.query.next);
  if (req.user) return res.redirect(next || homeFor(req.user));
  registerView(res, 200, { next });
});

router.post('/register', (req, res) => {
  const name = cleanText(req.body.name, 60);
  const email = cleanText(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const next = safeNext(req.body.next);

  const fail = (text, status = 422) =>
    registerView(res, status, { next, name, email, flash: { type: 'err', text } });

  if (name.length < 2 || name.length > 60) return fail(ERR.name_invalid);
  if (!isEmail(email)) return fail(ERR.email_invalid);
  if (password.length < 8 || password.length > 72) return fail('Kata sandi harus 8 sampai 72 karakter.');
  if (password !== confirm) return fail(ERR.password_mismatch);

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) return fail(ERR.email_taken, 409);

  let userId;
  try {
    const info = db
      .prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'user')")
      .run(name, email, bcrypt.hashSync(password, 10));
    userId = Number(info.lastInsertRowid);
  } catch (err) {
    if (String(err && err.message).includes('UNIQUE')) return fail(ERR.email_taken, 409);
    throw err;
  }

  createSession(userId, res);
  res.redirect(next || '/dashboard?ok=registered');
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/?ok=logout');
});

router.get('/dashboard', requireAuth, (req, res) => {
  if (req.user.role === 'admin') return res.redirect('/admin');
  const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  const activeCount = orders.filter((o) => ACTIVE_STATUSES.includes(o.status)).length;
  const completedCount = orders.filter((o) => o.status === 'completed').length;
  res.render('dashboard', {
    title: `Pesanan Saya | ${config.storeName}`,
    orders,
    activeCount,
    completedCount,
  });
});

function ownOrder(req, res) {
  const id = toId(req.params.id);
  const order = id ? db.prepare('SELECT * FROM orders WHERE id = ?').get(id) : null;
  if (!order) {
    res.status(404).render('error', {
      title: 'Pesanan tidak ditemukan',
      code: '404',
      heading: 'Pesanan tidak ditemukan',
      message: 'Pesanan itu tidak ada atau bukan milik akunmu.',
      backHref: '/dashboard',
      backLabel: 'Kembali ke pesanan saya',
    });
    return null;
  }
  if (Number(order.user_id) !== Number(req.user.id)) {
    res.status(403).render('error', {
      title: 'Akses ditolak',
      code: '403',
      heading: 'Pesanan ini milik akun lain',
      message: 'Kamu hanya bisa membuka pesanan dari akunmu sendiri.',
      backHref: '/dashboard',
      backLabel: 'Kembali ke pesanan saya',
    });
    return null;
  }
  return order;
}

router.get('/orders/:id', requireAuth, (req, res) => {
  const id = toId(req.params.id);
  const order = id ? db.prepare('SELECT * FROM orders WHERE id = ?').get(id) : null;
  if (!order) {
    return res.status(404).render('error', {
      title: 'Pesanan tidak ditemukan',
      code: '404',
      heading: 'Pesanan tidak ditemukan',
      message: 'Kode atau nomor pesanan itu tidak ada.',
      backHref: req.user.role === 'admin' ? '/admin/orders' : '/dashboard',
      backLabel: req.user.role === 'admin' ? 'Kembali ke daftar pesanan' : 'Kembali ke pesanan saya',
    });
  }
  const isOwner = Number(order.user_id) === Number(req.user.id);
  const isAdmin = req.user.role === 'admin';
  if (!isOwner && !isAdmin) {
    return res.status(403).render('error', {
      title: 'Akses ditolak',
      code: '403',
      heading: 'Pesanan ini milik akun lain',
      message: 'Kamu hanya bisa membuka pesanan dari akunmu sendiri.',
      backHref: '/dashboard',
      backLabel: 'Kembali ke pesanan saya',
    });
  }
  const events = db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id ASC').all(order.id);
  const payment = getPaymentSettings();
  const gameRow = db.prepare('SELECT slug FROM games WHERE id = ?').get(order.game_id);
  res.render('order', {
    title: `Pesanan ${order.code} | ${config.storeName}`,
    order,
    events,
    payment,
    isAdminView: isAdmin && !isOwner,
    gameSlug: gameRow ? gameRow.slug : '',
  });
});

router.post('/orders/:id/paid', requireAuth, (req, res) => {
  const order = ownOrder(req, res);
  if (!order) return;
  const changed = tx(() => {
    const info = db
      .prepare("UPDATE orders SET status = 'awaiting_verification', updated_at = datetime('now') WHERE id = ? AND status = 'pending'")
      .run(order.id);
    if (Number(info.changes) !== 1) return false;
    db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(
      order.id,
      'awaiting_verification',
      'Pembeli melaporkan sudah melakukan transfer.'
    );
    return true;
  });
  if (!changed) return res.redirect(`/orders/${order.id}?err=order_state`);
  res.redirect(`/orders/${order.id}?ok=paid_reported`);
});

router.post('/orders/:id/cancel', requireAuth, (req, res) => {
  const order = ownOrder(req, res);
  if (!order) return;
  const changed = tx(() => {
    const info = db
      .prepare("UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ? AND status = 'pending'")
      .run(order.id);
    if (Number(info.changes) !== 1) return false;
    db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(
      order.id,
      'cancelled',
      'Pesanan dibatalkan oleh pembeli sebelum membayar.'
    );
    return true;
  });
  if (!changed) return res.redirect(`/orders/${order.id}?err=order_state`);
  res.redirect(`/orders/${order.id}?ok=order_cancelled`);
});

function accountView(res, status, { userId, flash = null, nameValue = '' } = {}) {
  const user = db.prepare('SELECT id, name, email, role, created_at FROM users WHERE id = ?').get(userId);
  res.status(status).render('account', {
    title: `Akun Saya | ${config.storeName}`,
    account: user,
    flash: flash || res.locals.flash || null,
    nameValue: nameValue || user.name,
  });
}

router.get('/account', requireAuth, (req, res) => {
  accountView(res, 200, { userId: req.user.id });
});

router.post('/account/profile', requireAuth, (req, res) => {
  const name = cleanText(req.body.name, 80);
  if (name.length < 2 || name.length > 60) {
    return accountView(res, 422, {
      userId: req.user.id,
      nameValue: name,
      flash: { type: 'err', text: ERR.name_invalid },
    });
  }
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  res.redirect('/account?ok=profile_updated');
});

router.post('/account/password', requireAuth, (req, res) => {
  const currentPassword = String(req.body.current_password || '');
  const newPassword = String(req.body.new_password || '');
  const confirmPassword = String(req.body.confirm_password || '');
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  const fail = (text) =>
    accountView(res, 422, {
      userId: req.user.id,
      nameValue: req.user.name,
      flash: { type: 'err', text },
    });

  if (!row || !bcrypt.compareSync(currentPassword, row.password_hash)) return fail(ERR.password_wrong);
  if (newPassword.length < 8 || newPassword.length > 72) return fail('Kata sandi baru harus 8 sampai 72 karakter.');
  if (newPassword !== confirmPassword) return fail(ERR.password_mismatch);

  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    bcrypt.hashSync(newPassword, 10),
    req.user.id
  );
  dropOtherSessions(req.user.id, currentTokenHash(req));
  res.redirect('/account?ok=password_updated');
});

export default router;
