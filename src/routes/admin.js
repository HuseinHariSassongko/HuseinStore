import express from 'express';
import bcrypt from 'bcryptjs';
import { db, tx, getPaymentSettings, setSetting } from '../db.js';
import { config } from '../config.js';
import { cleanMultiline, cleanText, escapeLike, slugify, toId } from '../format.js';
import { ERR } from '../messages.js';
import { STATUS_ORDER } from '../status.js';
import { requireAdmin, safeNext } from '../auth.js';

const router = express.Router();
router.use(requireAdmin);

const DEFAULT_ADMIN_PASSWORD = 'admin12345';

function withQuery(url, key, value) {
  try {
    const parsed = new URL(url, 'http://local');
    parsed.searchParams.set(key, value);
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return '/admin';
  }
}

function notFound(res, message, backHref = '/admin', backLabel = 'Kembali ke panel admin') {
  return res.status(404).render('error', {
    title: 'Data tidak ditemukan',
    code: '404',
    heading: 'Data tidak ditemukan',
    message,
    backHref,
    backLabel,
  });
}

router.get('/', (req, res) => {
  const countRows = db.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all();
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0]));
  for (const row of countRows) counts[row.status] = Number(row.n);
  const revenue = Number(
    db.prepare("SELECT COALESCE(SUM(price), 0) AS total FROM orders WHERE status = 'completed'").get().total
  );
  const totalOrders = Number(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n);
  const activeGames = Number(db.prepare('SELECT COUNT(*) AS n FROM games WHERE active = 1').get().n);
  const userCount = Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
  const recentOrders = db
    .prepare(
      `SELECT o.*, u.name AS user_name, u.email AS user_email
       FROM orders o JOIN users u ON u.id = o.user_id
       ORDER BY o.id DESC LIMIT 6`
    )
    .all();
  const me = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  const usingDefaultPassword = me ? bcrypt.compareSync(DEFAULT_ADMIN_PASSWORD, me.password_hash) : false;

  res.render('admin/overview', {
    title: `Ringkasan Admin | ${config.storeName}`,
    counts,
    revenue,
    totalOrders,
    activeGames,
    userCount,
    recentOrders,
    usingDefaultPassword,
  });
});

router.get('/orders', (req, res) => {
  const status = STATUS_ORDER.includes(req.query.status) ? req.query.status : '';
  const q = cleanText(req.query.q, 60);
  const requestedPage = toId(req.query.page) || 1;
  const perPage = 12;

  const where = [];
  const params = [];
  if (status) {
    where.push('o.status = ?');
    params.push(status);
  }
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push(
      `(o.code LIKE ? ESCAPE '\\' OR o.game_name LIKE ? ESCAPE '\\' OR o.item_name LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`
    );
    params.push(like, like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = Number(
    db
      .prepare(`SELECT COUNT(*) AS n FROM orders o JOIN users u ON u.id = o.user_id ${whereSql}`)
      .get(...params).n
  );
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(requestedPage, totalPages);
  const orders = db
    .prepare(
      `SELECT o.*, u.name AS user_name, u.email AS user_email
       FROM orders o JOIN users u ON u.id = o.user_id
       ${whereSql}
       ORDER BY o.id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, perPage, (page - 1) * perPage);

  const countRows = db.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all();
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0]));
  for (const row of countRows) counts[row.status] = Number(row.n);

  res.render('admin/orders', {
    title: `Pesanan | Admin ${config.storeName}`,
    orders,
    status,
    q,
    page,
    totalPages,
    total,
    counts,
  });
});

router.get('/orders/:id', (req, res) => {
  const id = toId(req.params.id);
  const order = id
    ? db
        .prepare(
          `SELECT o.*, u.name AS user_name, u.email AS user_email, u.created_at AS buyer_since
           FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
        )
        .get(id)
    : null;
  if (!order) return notFound(res, 'Pesanan itu tidak ada di daftar.', '/admin/orders', 'Kembali ke daftar pesanan');
  const events = db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id ASC').all(order.id);
  const payment = getPaymentSettings();
  res.render('admin/order', {
    title: `Pesanan ${order.code} | Admin ${config.storeName}`,
    order,
    events,
    payment,
  });
});

function transitionOrder(req, res, { from, to, note, okCode, requireReason = false }) {
  const id = toId(req.params.id);
  const order = id ? db.prepare('SELECT * FROM orders WHERE id = ?').get(id) : null;
  if (!order) return notFound(res, 'Pesanan itu tidak ada di daftar.', '/admin/orders', 'Kembali ke daftar pesanan');

  let reason = '';
  if (requireReason) {
    reason = cleanText(req.body.reason, 200);
    if (reason.length < 3 || reason.length > 200) {
      return res.redirect(`/admin/orders/${order.id}?err=reject_reason`);
    }
  }

  const fromList = Array.isArray(from) ? from : [from];
  const placeholders = fromList.map(() => '?').join(', ');
  const changed = tx(() => {
    const info = db
      .prepare(
        `UPDATE orders SET status = ?, reject_reason = ?, updated_at = datetime('now')
         WHERE id = ? AND status IN (${placeholders})`
      )
      .run(to, reason, order.id, ...fromList);
    if (Number(info.changes) !== 1) return false;
    const eventNote = requireReason ? `Ditolak admin. Alasan: ${reason}` : note;
    db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(order.id, to, eventNote);
    return true;
  });

  if (!changed) return res.redirect(`/admin/orders/${order.id}?err=order_state`);
  res.redirect(`/admin/orders/${order.id}?ok=${okCode}`);
}

router.post('/orders/:id/verify', (req, res) =>
  transitionOrder(req, res, {
    from: 'awaiting_verification',
    to: 'processing',
    note: 'Pembayaran diverifikasi admin. Pesanan siap diproses.',
    okCode: 'order_verified',
  })
);

router.post('/orders/:id/complete', (req, res) =>
  transitionOrder(req, res, {
    from: 'processing',
    to: 'completed',
    note: 'Pesanan selesai diproses dan nominal sudah dikirim ke akun pembeli.',
    okCode: 'order_completed',
  })
);

router.post('/orders/:id/reject', (req, res) =>
  transitionOrder(req, res, {
    from: ['awaiting_verification', 'processing'],
    to: 'rejected',
    note: '',
    okCode: 'order_rejected',
    requireReason: true,
  })
);

function emptyGame() {
  return {
    name: '',
    publisher: '',
    category: '',
    currency_label: '',
    description: '',
    requires_server: 0,
    server_label: 'Server',
    server_hint: '',
    account_hint: '',
    sort_order: 0,
  };
}

function validateGame(body) {
  const values = {
    name: cleanText(body.name, 80),
    publisher: cleanText(body.publisher, 80),
    category: cleanText(body.category, 40),
    currency_label: cleanText(body.currency_label, 40),
    description: cleanMultiline(body.description, 500),
    requires_server: body.requires_server === '1' || body.requires_server === 'on' ? 1 : 0,
    server_label: cleanText(body.server_label, 30) || 'Server',
    server_hint: cleanText(body.server_hint, 80),
    account_hint: cleanText(body.account_hint, 100),
    sort_order: Number.isFinite(Number(body.sort_order))
      ? Math.min(999, Math.max(0, Math.trunc(Number(body.sort_order))))
      : 0,
  };
  const ok =
    values.name.length >= 2 &&
    values.name.length <= 80 &&
    values.publisher.length >= 2 &&
    values.publisher.length <= 80 &&
    values.category.length >= 2 &&
    values.category.length <= 40 &&
    values.currency_label.length >= 2 &&
    values.currency_label.length <= 40 &&
    values.description.length >= 10 &&
    values.description.length <= 500;
  return { values, ok };
}

function loadGame(req, res) {
  const id = toId(req.params.id);
  const game = id ? db.prepare('SELECT * FROM games WHERE id = ?').get(id) : null;
  if (!game) {
    notFound(res, 'Game itu tidak ada di katalog.', '/admin/games', 'Kembali ke katalog admin');
    return null;
  }
  return game;
}

function loadItem(req, res) {
  const id = toId(req.params.id);
  const item = id ? db.prepare('SELECT * FROM items WHERE id = ?').get(id) : null;
  if (!item) {
    notFound(res, 'Nominal itu tidak ada di katalog.', '/admin/games', 'Kembali ke katalog admin');
    return null;
  }
  return item;
}

function itemsForGame(gameId) {
  return db
    .prepare(
      `SELECT i.*, (SELECT COUNT(*) FROM orders o WHERE o.item_id = i.id) AS order_count
       FROM items i WHERE i.game_id = ? ORDER BY i.sort_order ASC, i.price ASC`
    )
    .all(gameId);
}

router.get('/games', (req, res) => {
  const games = db
    .prepare(
      `SELECT g.*,
        (SELECT COUNT(*) FROM items i WHERE i.game_id = g.id) AS item_count,
        (SELECT COUNT(*) FROM items i WHERE i.game_id = g.id AND i.active = 1) AS active_item_count,
        (SELECT MIN(price) FROM items i WHERE i.game_id = g.id AND i.active = 1) AS min_price
       FROM games g
       ORDER BY g.active DESC, g.sort_order ASC, g.name COLLATE NOCASE ASC`
    )
    .all();
  res.render('admin/games', {
    title: `Katalog Game | Admin ${config.storeName}`,
    games,
  });
});

router.get('/games/new', (req, res) => {
  res.render('admin/game-new', {
    title: `Tambah Game | Admin ${config.storeName}`,
    values: emptyGame(),
  });
});

router.post('/games', (req, res) => {
  const { values, ok } = validateGame(req.body);
  if (!ok) {
    return res.status(422).render('admin/game-new', {
      title: `Tambah Game | Admin ${config.storeName}`,
      values,
      flash: { type: 'err', text: ERR.game_invalid },
    });
  }
  const base = slugify(values.name);
  let slug = base;
  let suffix = 2;
  while (db.prepare('SELECT id FROM games WHERE slug = ?').get(slug)) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  const info = db
    .prepare(
      `INSERT INTO games (slug, name, publisher, category, currency_label, description, requires_server, server_label, server_hint, account_hint, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      slug,
      values.name,
      values.publisher,
      values.category,
      values.currency_label,
      values.description,
      values.requires_server,
      values.server_label,
      values.server_hint,
      values.account_hint,
      values.sort_order
    );
  res.redirect(`/admin/games/${Number(info.lastInsertRowid)}?ok=game_created`);
});

router.get('/games/:id', (req, res) => {
  const game = loadGame(req, res);
  if (!game) return;
  res.render('admin/game-edit', {
    title: `Kelola ${game.name} | Admin ${config.storeName}`,
    game,
    values: game,
    items: itemsForGame(game.id),
  });
});

router.post('/games/:id', (req, res) => {
  const game = loadGame(req, res);
  if (!game) return;
  const { values, ok } = validateGame(req.body);
  if (!ok) {
    return res.status(422).render('admin/game-edit', {
      title: `Kelola ${game.name} | Admin ${config.storeName}`,
      game,
      values: { ...game, ...values },
      items: itemsForGame(game.id),
      flash: { type: 'err', text: ERR.game_invalid },
    });
  }
  db.prepare(
    `UPDATE games SET name = ?, publisher = ?, category = ?, currency_label = ?, description = ?,
       requires_server = ?, server_label = ?, server_hint = ?, account_hint = ?, sort_order = ?,
       updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    values.name,
    values.publisher,
    values.category,
    values.currency_label,
    values.description,
    values.requires_server,
    values.server_label,
    values.server_hint,
    values.account_hint,
    values.sort_order,
    game.id
  );
  res.redirect(`/admin/games/${game.id}?ok=game_updated`);
});

router.post('/games/:id/toggle', (req, res) => {
  const game = loadGame(req, res);
  if (!game) return;
  const next = Number(game.active) === 1 ? 0 : 1;
  db.prepare("UPDATE games SET active = ?, updated_at = datetime('now') WHERE id = ?").run(next, game.id);
  const back = safeNext(req.body.back) || '/admin/games';
  res.redirect(withQuery(back, 'ok', next === 1 ? 'game_activated' : 'game_deactivated'));
});

router.post('/games/:id/delete', (req, res) => {
  const game = loadGame(req, res);
  if (!game) return;
  const orderCount = Number(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE game_id = ?').get(game.id).n);
  if (orderCount > 0) return res.redirect(`/admin/games/${game.id}?err=game_has_orders`);
  db.prepare('DELETE FROM games WHERE id = ?').run(game.id);
  res.redirect('/admin/games?ok=game_deleted');
});

router.post('/games/:id/items', (req, res) => {
  const game = loadGame(req, res);
  if (!game) return;
  const name = cleanText(req.body.name, 60);
  const price = Number(req.body.price);
  if (name.length < 2 || name.length > 60 || !Number.isInteger(price) || price < 1000 || price > 100000000) {
    return res.redirect(`/admin/games/${game.id}?err=item_invalid#nominal`);
  }
  const maxSort = Number(
    db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM items WHERE game_id = ?').get(game.id).m
  );
  db.prepare('INSERT INTO items (game_id, name, price, sort_order) VALUES (?, ?, ?, ?)').run(
    game.id,
    name,
    price,
    maxSort + 1
  );
  res.redirect(`/admin/games/${game.id}?ok=item_created#nominal`);
});

router.post('/items/:id', (req, res) => {
  const item = loadItem(req, res);
  if (!item) return;
  const name = cleanText(req.body.name, 60);
  const price = Number(req.body.price);
  const gameId = Number(item.game_id);
  if (name.length < 2 || name.length > 60 || !Number.isInteger(price) || price < 1000 || price > 100000000) {
    return res.redirect(`/admin/games/${gameId}?err=item_invalid#item-${item.id}`);
  }
  db.prepare('UPDATE items SET name = ?, price = ? WHERE id = ?').run(name, price, item.id);
  res.redirect(`/admin/games/${gameId}?ok=item_updated#item-${item.id}`);
});

router.post('/items/:id/toggle', (req, res) => {
  const item = loadItem(req, res);
  if (!item) return;
  const next = Number(item.active) === 1 ? 0 : 1;
  db.prepare('UPDATE items SET active = ? WHERE id = ?').run(next, item.id);
  const back = safeNext(req.body.back) || `/admin/games/${item.game_id}`;
  res.redirect(withQuery(back, 'ok', next === 1 ? 'item_activated' : 'item_deactivated') + `#item-${item.id}`);
});

router.post('/items/:id/delete', (req, res) => {
  const item = loadItem(req, res);
  if (!item) return;
  const gameId = Number(item.game_id);
  const used = Number(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE item_id = ?').get(item.id).n);
  if (used > 0) return res.redirect(`/admin/games/${gameId}?err=item_has_orders#item-${item.id}`);
  db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
  res.redirect(`/admin/games/${gameId}?ok=item_deleted#nominal`);
});

router.get('/settings', (req, res) => {
  res.render('admin/settings', {
    title: `Pengaturan Pembayaran | Admin ${config.storeName}`,
    payment: getPaymentSettings(),
  });
});

router.post('/settings', (req, res) => {
  const bankName = cleanText(req.body.bank_name, 60);
  const accountNumber = cleanText(req.body.account_number, 40);
  const accountHolder = cleanText(req.body.account_holder, 80);
  const note = cleanMultiline(req.body.note, 300);
  const ok =
    bankName.length >= 2 &&
    bankName.length <= 60 &&
    /^[0-9][0-9 .+\-]{3,39}$/.test(accountNumber) &&
    accountHolder.length >= 2 &&
    accountHolder.length <= 80 &&
    note.length <= 300;
  if (!ok) {
    return res.status(422).render('admin/settings', {
      title: `Pengaturan Pembayaran | Admin ${config.storeName}`,
      payment: { bankName, accountNumber, accountHolder, note, isSample: getPaymentSettings().isSample },
      flash: { type: 'err', text: ERR.settings_invalid },
    });
  }
  const stillSample = /contoh/i.test(bankName) || accountNumber.replace(/\D/g, '') === '0000000000';
  tx(() => {
    setSetting('payment_bank', bankName);
    setSetting('payment_account', accountNumber);
    setSetting('payment_holder', accountHolder);
    setSetting('payment_note', note);
    setSetting('payment_sample', stillSample ? '1' : '0');
  });
  res.redirect('/admin/settings?ok=settings_saved');
});

router.get('/users', (req, res) => {
  const users = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.created_at,
        (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS order_count
       FROM users u ORDER BY u.id DESC`
    )
    .all();
  res.render('admin/users', {
    title: `Pengguna | Admin ${config.storeName}`,
    users,
  });
});

export default router;
