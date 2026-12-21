import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  rootDir,
  storeName: 'Husen Store',
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '127.0.0.1',
  dbPath:
    process.env.DB_PATH ||
    (process.env.VERCEL
      ? path.join(os.tmpdir(), 'husen-store.db')
      : path.join(rootDir, 'data', 'app.db')),
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@loketgame.id').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || 'admin12345',
  adminName: process.env.ADMIN_NAME || 'Admin Toko',
  sessionDays: 7,
  isProd: process.env.NODE_ENV === 'production',
};
