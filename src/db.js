import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA foreign_keys = ON;');
if (config.dbPath !== ':memory:') {
  db.exec('PRAGMA journal_mode = WAL;');
}
db.exec('PRAGMA busy_timeout = 3000;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  publisher TEXT NOT NULL,
  category TEXT NOT NULL,
  currency_label TEXT NOT NULL,
  description TEXT NOT NULL,
  requires_server INTEGER NOT NULL DEFAULT 0,
  server_label TEXT NOT NULL DEFAULT 'Server',
  server_hint TEXT NOT NULL DEFAULT '',
  account_hint TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  game_id INTEGER NOT NULL REFERENCES games(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  game_name TEXT NOT NULL,
  item_name TEXT NOT NULL,
  price INTEGER NOT NULL,
  account_id TEXT NOT NULL,
  server_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'awaiting_verification', 'processing', 'completed', 'rejected', 'cancelled')),
  reject_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_game ON items(game_id);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`;

db.exec(SCHEMA);

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

export function getPaymentSettings() {
  return {
    bankName: getSetting('payment_bank', ''),
    accountNumber: getSetting('payment_account', ''),
    accountHolder: getSetting('payment_holder', ''),
    note: getSetting('payment_note', ''),
    isSample: getSetting('payment_sample', '1') === '1',
  };
}

const SEED_GAMES = [
  {
    slug: 'mobile-legends',
    name: 'Mobile Legends: Bang Bang',
    publisher: 'Moonton',
    category: 'MOBA',
    currencyLabel: 'Diamond',
    description:
      'Isi Diamond untuk akun Mobile Legends: Bang Bang. Siapkan User ID dan Zone ID sebelum memesan.',
    requiresServer: 1,
    serverLabel: 'Zone ID',
    serverHint: 'Contoh: 1234',
    accountHint: 'User ID Mobile Legends, contoh: 1234567890',
    sortOrder: 1,
    items: [
      ['86 Diamond', 22000],
      ['172 Diamond', 44000],
      ['257 Diamond', 65000],
      ['706 Diamond', 175000],
    ],
  },
  {
    slug: 'free-fire',
    name: 'Free Fire',
    publisher: 'Garena',
    category: 'Battle Royale',
    currencyLabel: 'Diamond',
    description: 'Isi Diamond untuk akun Free Fire. Cukup masukkan Player ID saat memesan.',
    requiresServer: 0,
    serverLabel: 'Server',
    serverHint: '',
    accountHint: 'Player ID Free Fire, contoh: 1234567890',
    sortOrder: 2,
    items: [
      ['70 Diamond', 10000],
      ['140 Diamond', 20000],
      ['355 Diamond', 50000],
      ['720 Diamond', 100000],
    ],
  },
  {
    slug: 'pubg-mobile',
    name: 'PUBG Mobile',
    publisher: 'Level Infinite',
    category: 'Battle Royale',
    currencyLabel: 'UC',
    description: 'Isi UC untuk akun PUBG Mobile. Masukkan Character ID saat memesan.',
    requiresServer: 0,
    serverLabel: 'Server',
    serverHint: '',
    accountHint: 'Character ID, contoh: 51234567890',
    sortOrder: 3,
    items: [
      ['60 UC', 15000],
      ['325 UC', 75000],
      ['660 UC', 150000],
    ],
  },
  {
    slug: 'genshin-impact',
    name: 'Genshin Impact',
    publisher: 'HoYoverse',
    category: 'RPG',
    currencyLabel: 'Genesis Crystal',
    description:
      'Isi Genesis Crystal untuk akun Genshin Impact. Pilih server yang sesuai dengan akunmu.',
    requiresServer: 1,
    serverLabel: 'Server',
    serverHint: 'Contoh: Asia',
    accountHint: 'UID Genshin Impact, contoh: 812345678',
    sortOrder: 4,
    items: [
      ['60 Genesis Crystal', 16000],
      ['330 Genesis Crystal', 79000],
      ['1090 Genesis Crystal', 249000],
    ],
  },
  {
    slug: 'valorant',
    name: 'Valorant',
    publisher: 'Riot Games',
    category: 'FPS',
    currencyLabel: 'Valorant Points',
    description: 'Isi Valorant Points untuk akun Riot. Masukkan Riot ID lengkap dengan tag.',
    requiresServer: 0,
    serverLabel: 'Server',
    serverHint: '',
    accountHint: 'Riot ID, contoh: NamaKamu#TAG',
    sortOrder: 5,
    items: [
      ['475 Valorant Points', 50000],
      ['1000 Valorant Points', 100000],
      ['2050 Valorant Points', 200000],
    ],
  },
  {
    slug: 'honkai-star-rail',
    name: 'Honkai: Star Rail',
    publisher: 'HoYoverse',
    category: 'RPG',
    currencyLabel: 'Oneiric Shard',
    description:
      'Isi Oneiric Shard untuk akun Honkai: Star Rail. Pilih server yang sesuai dengan akunmu.',
    requiresServer: 1,
    serverLabel: 'Server',
    serverHint: 'Contoh: Asia',
    accountHint: 'UID Honkai: Star Rail, contoh: 812345678',
    sortOrder: 6,
    items: [
      ['60 Oneiric Shard', 16000],
      ['330 Oneiric Shard', 79000],
      ['1090 Oneiric Shard', 249000],
    ],
  },
  {
    slug: 'roblox',
    name: 'Roblox',
    publisher: 'Roblox Corporation',
    category: 'Sandbox',
    currencyLabel: 'Robux',
    description: 'Isi Robux untuk akun Roblox. Masukkan username Roblox saat memesan.',
    requiresServer: 0,
    serverLabel: 'Server',
    serverHint: '',
    accountHint: 'Username Roblox, contoh: NamaKamu',
    sortOrder: 7,
    items: [
      ['80 Robux', 15000],
      ['400 Robux', 65000],
      ['800 Robux', 125000],
    ],
  },
];

const DEFAULT_SETTINGS = {
  payment_bank: 'Bank Contoh',
  payment_account: '0000000000',
  payment_holder: 'Nama Pemilik Toko',
  payment_note: 'Sertakan kode pesanan di berita transfer agar admin mudah mencocokkan pembayaran.',
  payment_sample: '1',
};

function seedSettings() {
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }
}

function seedGames() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM games').get().n;
  if (Number(count) > 0) return;
  const insertGame = db.prepare(
    `INSERT INTO games (slug, name, publisher, category, currency_label, description, requires_server, server_label, server_hint, account_hint, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertItem = db.prepare('INSERT INTO items (game_id, name, price, sort_order) VALUES (?, ?, ?, ?)');
  for (const g of SEED_GAMES) {
    const info = insertGame.run(
      g.slug,
      g.name,
      g.publisher,
      g.category,
      g.currencyLabel,
      g.description,
      g.requiresServer,
      g.serverLabel,
      g.serverHint,
      g.accountHint,
      g.sortOrder
    );
    const gameId = Number(info.lastInsertRowid);
    g.items.forEach(([itemName, price], index) => {
      insertItem.run(gameId, itemName, price, index + 1);
    });
  }
}

function seedAdmin() {
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (admin) return;
  const existing = db.prepare('SELECT id, role FROM users WHERE email = ?').get(config.adminEmail);
  if (existing) {
    if (existing.role !== 'admin') {
      db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existing.id);
      console.log(`[seed] Akun ${config.adminEmail} dipromosikan menjadi admin.`);
    }
    return;
  }
  const hash = bcrypt.hashSync(config.adminPassword, 10);
  db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')").run(
    config.adminName,
    config.adminEmail,
    hash
  );
  console.log(`[seed] Akun admin dibuat: ${config.adminEmail} (kata sandi dari ADMIN_PASSWORD atau bawaan, lihat README).`);
}

seedSettings();
seedGames();
seedAdmin();

export function purgeExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
}
