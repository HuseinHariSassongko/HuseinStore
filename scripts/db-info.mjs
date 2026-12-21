import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { rupiah, formatDate } from '../src/format.js';
import { STATUS_ORDER, statusMeta } from '../src/status.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.DB_PATH ? path.resolve(root, process.env.DB_PATH) : path.join(root, 'data', 'app.db');

if (!fs.existsSync(dbPath)) {
  console.error(`Basis data belum ada: ${dbPath}`);
  console.error('Jalankan "npm start" sekali agar basis data dan data contoh dibuat otomatis.');
  process.exit(1);
}

const db = new DatabaseSync(dbPath, { readOnly: true });

function scalar(sql) {
  const row = db.prepare(sql).get();
  return row ? Number(Object.values(row)[0]) : 0;
}

function pad(value, width) {
  return String(value).padEnd(width, ' ');
}

function heading(text) {
  console.log(`\n${text}`);
  console.log('-'.repeat(text.length));
}

function printTable(columns, rows) {
  if (rows.length === 0) {
    console.log('  (tidak ada data)');
    return;
  }
  const widths = columns.map((col) => Math.max(col.label.length, ...rows.map((r) => String(r[col.key] ?? '').length)));
  console.log('  ' + columns.map((col, i) => pad(col.label, widths[i])).join('  '));
  console.log('  ' + widths.map((w) => '-'.repeat(w)).join('  '));
  for (const row of rows) {
    console.log('  ' + columns.map((col, i) => pad(row[col.key] ?? '', widths[i])).join('  '));
  }
}

const tables = new Set(
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r.name)
);

console.log(`Husen Store: ringkasan basis data`);
console.log(`Berkas : ${dbPath}`);
console.log(`Ukuran : ${(fs.statSync(dbPath).size / 1024).toFixed(1)} KB`);

const userTotal = tables.has('users') ? scalar('SELECT COUNT(*) FROM users') : 0;
const adminTotal = tables.has('users') ? scalar("SELECT COUNT(*) FROM users WHERE role = 'admin'") : 0;
const buyerTotal = userTotal - adminTotal;
const gameTotal = tables.has('games') ? scalar('SELECT COUNT(*) FROM games') : 0;
const gameActive = tables.has('games') ? scalar('SELECT COUNT(*) FROM games WHERE active = 1') : 0;
const itemTotal = tables.has('items') ? scalar('SELECT COUNT(*) FROM items') : 0;
const itemActive = tables.has('items') ? scalar('SELECT COUNT(*) FROM items WHERE active = 1') : 0;
const orderTotal = tables.has('orders') ? scalar('SELECT COUNT(*) FROM orders') : 0;
const revenue = tables.has('orders') ? scalar("SELECT COALESCE(SUM(price), 0) FROM orders WHERE status = 'completed'") : 0;
const sessionTotal = tables.has('sessions') ? scalar('SELECT COUNT(*) FROM sessions') : 0;

heading('Ringkasan');
console.log(`  Pengguna        : ${userTotal} (${adminTotal} admin, ${buyerTotal} pembeli)`);
console.log(`  Game            : ${gameTotal} (${gameActive} aktif)`);
console.log(`  Nominal         : ${itemTotal} (${itemActive} aktif)`);
console.log(`  Pesanan         : ${orderTotal}`);
console.log(`  Omzet selesai   : ${rupiah(revenue)}`);
console.log(`  Sesi aktif      : ${sessionTotal}`);

if (tables.has('orders')) {
  heading('Pesanan per status');
  const countRows = db.prepare('SELECT status, COUNT(*) AS n, COALESCE(SUM(price), 0) AS total FROM orders GROUP BY status').all();
  const byStatus = new Map(countRows.map((r) => [r.status, r]));
  const statusRows = STATUS_ORDER.map((status) => {
    const row = byStatus.get(status) || { status, n: 0, total: 0 };
    return {
      status: statusMeta(status).label,
      jumlah: Number(row.n),
      nilai: rupiah(row.total),
    };
  });
  const extra = countRows.filter((r) => !STATUS_ORDER.includes(r.status));
  for (const row of extra) {
    statusRows.push({ status: row.status, jumlah: Number(row.n), nilai: rupiah(row.total) });
  }
  printTable(
    [
      { key: 'status', label: 'Status' },
      { key: 'jumlah', label: 'Jumlah' },
      { key: 'nilai', label: 'Nilai' },
    ],
    statusRows
  );
}

if (tables.has('games') && tables.has('items')) {
  heading('Katalog game');
  const games = db
    .prepare(
      `SELECT g.name, g.category, g.active,
        (SELECT COUNT(*) FROM items i WHERE i.game_id = g.id) AS item_count,
        (SELECT COUNT(*) FROM items i WHERE i.game_id = g.id AND i.active = 1) AS item_active,
        (SELECT MIN(price) FROM items i WHERE i.game_id = g.id AND i.active = 1) AS min_price
       FROM games g
       ORDER BY g.sort_order ASC, g.name COLLATE NOCASE ASC`
    )
    .all();
  printTable(
    [
      { key: 'name', label: 'Game' },
      { key: 'category', label: 'Kategori' },
      { key: 'status', label: 'Status' },
      { key: 'items', label: 'Nominal' },
      { key: 'min', label: 'Mulai' },
    ],
    games.map((g) => ({
      name: g.name,
      category: g.category,
      status: Number(g.active) === 1 ? 'Aktif' : 'Nonaktif',
      items: `${g.item_active}/${g.item_count} aktif`,
      min: g.min_price ? rupiah(g.min_price) : '-',
    }))
  );
}

if (tables.has('orders') && tables.has('users')) {
  heading('Pesanan terbaru');
  const orders = db
    .prepare(
      `SELECT o.code, o.game_name, o.item_name, o.price, o.status, o.created_at, u.name AS buyer
       FROM orders o JOIN users u ON u.id = o.user_id
       ORDER BY o.id DESC LIMIT 8`
    )
    .all();
  printTable(
    [
      { key: 'code', label: 'Kode' },
      { key: 'buyer', label: 'Pembeli' },
      { key: 'item', label: 'Item' },
      { key: 'price', label: 'Total' },
      { key: 'status', label: 'Status' },
      { key: 'created', label: 'Dibuat' },
    ],
    orders.map((o) => ({
      code: o.code,
      buyer: o.buyer,
      item: `${o.game_name} / ${o.item_name}`,
      price: rupiah(o.price),
      status: statusMeta(o.status).label,
      created: formatDate(o.created_at),
    }))
  );
  const recentEvents = tables.has('order_events')
    ? db
        .prepare(
          `SELECT e.created_at, e.status, e.note, o.code
           FROM order_events e JOIN orders o ON o.id = e.order_id
           ORDER BY e.id DESC LIMIT 5`
        )
        .all()
    : [];
  if (recentEvents.length > 0) {
    heading('Aktivitas status terakhir');
    for (const e of recentEvents) {
      console.log(`  ${formatDate(e.created_at)}  ${e.code}  [${statusMeta(e.status).label}]  ${e.note}`);
    }
  }
}

if (tables.has('users')) {
  heading('Pengguna');
  const users = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.created_at,
        (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS order_count
       FROM users u ORDER BY u.id ASC`
    )
    .all();
  printTable(
    [
      { key: 'id', label: 'ID' },
      { key: 'name', label: 'Nama' },
      { key: 'email', label: 'Email' },
      { key: 'role', label: 'Peran' },
      { key: 'orders', label: 'Pesanan' },
      { key: 'joined', label: 'Bergabung' },
    ],
    users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role === 'admin' ? 'Admin' : 'Pembeli',
      orders: u.order_count,
      joined: formatDate(u.created_at),
    }))
  );
}

if (tables.has('settings')) {
  heading('Pengaturan');
  const map = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
  const sample = map.payment_sample === '1';
  console.log(`  Bank        : ${map.payment_bank || '(kosong)'}`);
  console.log(`  Rekening    : ${map.payment_account || '(kosong)'}`);
  console.log(`  Atas nama   : ${map.payment_holder || '(kosong)'}`);
  console.log(`  Catatan     : ${map.payment_note || '(kosong)'}`);
  console.log(`  Sumber data : ${sample ? 'MASIH CONTOH, ganti di Panel admin > Pengaturan' : 'Sudah diatur admin'}`);
}

db.close();
