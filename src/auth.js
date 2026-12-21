import crypto from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { ERR } from './messages.js';

const SESSION_COOKIE = 'lg_sid';
const CSRF_COOKIE = 'lg_csrf';
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

export function setCookie(res, name, value, { maxAgeSeconds, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  if (httpOnly) parts.push('HttpOnly');
  if (config.isProd) parts.push('Secure');
  const existing = res.getHeader('Set-Cookie');
  const list = existing ? (Array.isArray(existing) ? existing.slice() : [String(existing)]) : [];
  list.push(parts.join('; '));
  res.setHeader('Set-Cookie', list);
}

export function clearCookie(res, name) {
  setCookie(res, name, '', { maxAgeSeconds: 0 });
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function safeNext(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || v.length > 200) return '';
  if (!/^[A-Za-z0-9\-_/?#=&%.]*$/.test(v)) return '';
  return v;
}

export function cookiesMiddleware(req, res, next) {
  req.cookies = parseCookies(req.headers.cookie);
  next();
}

export function csrfMiddleware(req, res, next) {
  let token = req.cookies[CSRF_COOKIE];
  if (!token || !/^[a-f0-9]{32,128}$/.test(token)) {
    token = crypto.randomBytes(24).toString('hex');
    setCookie(res, CSRF_COOKIE, token, { maxAgeSeconds: 7 * 24 * 60 * 60 });
  }
  req.csrfToken = token;
  res.locals.csrfToken = token;
  if (req.method === 'POST') {
    const sent = req.body && typeof req.body._csrf === 'string' ? req.body._csrf : '';
    if (!sent || !safeEqual(sent, token)) {
      return res.status(403).render('error', {
        title: 'Formulir kedaluwarsa',
        code: '403',
        heading: 'Formulir kedaluwarsa',
        message: ERR.csrf_invalid,
        backHref: '/',
        backLabel: 'Kembali ke beranda',
      });
    }
  }
  next();
}

export function attachUser(req, res, next) {
  req.user = null;
  res.locals.user = null;
  const sid = req.cookies[SESSION_COOKIE];
  if (sid && /^[a-f0-9]{64}$/.test(sid)) {
    const tokenHash = sha256(sid);
    const row = db
      .prepare(
        `SELECT s.expires_at, u.id, u.name, u.email, u.role
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash);
    if (row && Number(row.expires_at) > Date.now()) {
      req.user = { id: Number(row.id), name: row.name, email: row.email, role: row.role };
      res.locals.user = req.user;
    } else if (row) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    }
  }
  next();
}

export function createSession(userId, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + config.sessionDays * DAY_MS;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    sha256(token),
    userId,
    expiresAt
  );
  setCookie(res, SESSION_COOKIE, token, { maxAgeSeconds: config.sessionDays * 24 * 60 * 60 });
  return token;
}

export function destroySession(req, res) {
  const sid = req.cookies[SESSION_COOKIE];
  if (sid && /^[a-f0-9]{64}$/.test(sid)) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(sid));
  }
  clearCookie(res, SESSION_COOKIE);
}

export function currentTokenHash(req) {
  const sid = req.cookies[SESSION_COOKIE];
  return sid && /^[a-f0-9]{64}$/.test(sid) ? sha256(sid) : '';
}

export function dropOtherSessions(userId, keepTokenHash) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepTokenHash);
}

export function homeFor(user) {
  return user && user.role === 'admin' ? '/admin' : '/dashboard';
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    const nextUrl = (req.method === 'GET' && safeNext(req.originalUrl)) || '/dashboard';
    return res.redirect(`/login?next=${encodeURIComponent(nextUrl)}&err=login_required`);
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) {
    const nextUrl = (req.method === 'GET' && safeNext(req.originalUrl)) || '/admin';
    return res.redirect(`/login?next=${encodeURIComponent(nextUrl)}&err=login_required`);
  }
  if (req.user.role !== 'admin') {
    return res.status(403).render('error', {
      title: 'Akses ditolak',
      code: '403',
      heading: 'Halaman ini khusus admin',
      message: ERR.forbidden,
      backHref: '/dashboard',
      backLabel: 'Kembali ke pesanan saya',
    });
  }
  next();
}

const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;

function attemptKey(req, email) {
  return `${req.ip || 'local'}|${String(email || '').toLowerCase()}`;
}

export function isLoginLimited(req, email) {
  const key = attemptKey(req, email);
  const entry = loginAttempts.get(key);
  if (!entry) return false;
  if (entry.resetAt < Date.now()) {
    loginAttempts.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_ATTEMPTS;
}

export function recordLoginFailure(req, email) {
  const key = attemptKey(req, email);
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  if (loginAttempts.size > 5000) {
    for (const [k, v] of loginAttempts) {
      if (v.resetAt < now) loginAttempts.delete(k);
    }
  }
}

export function clearLoginFailures(req, email) {
  loginAttempts.delete(attemptKey(req, email));
}
