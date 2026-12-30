import crypto from 'node:crypto';
import { db, now } from './db.js';

const COOKIE_NAME = 'fb_session';
const SESSION_DAYS = 30;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(hashHex, 'hex');
    return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
  } catch {
    return false;
  }
}

function randomPassword() {
  return crypto.randomBytes(9).toString('base64url');
}

function cleanUsername(v) {
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
}

function initialUserSpecs() {
  const specs = [];
  const adminUser = cleanUsername(process.env.INITIAL_ADMIN_USER || 'admin');
  if (adminUser) {
    specs.push({
      username: adminUser,
      display: String(process.env.INITIAL_ADMIN_DISPLAY_NAME || 'Administrator').trim() || 'Administrator',
      role: 'admin',
      password: process.env.INITIAL_ADMIN_PASSWORD || '',
      passwordEnv: 'INITIAL_ADMIN_PASSWORD',
    });
  }
  const editorUser = cleanUsername(process.env.INITIAL_EDITOR_USER || '');
  if (editorUser && editorUser !== adminUser) {
    specs.push({
      username: editorUser,
      display: String(process.env.INITIAL_EDITOR_DISPLAY_NAME || 'Editor').trim() || 'Editor',
      role: 'editor',
      password: process.env.INITIAL_EDITOR_PASSWORD || '',
      passwordEnv: 'INITIAL_EDITOR_PASSWORD',
    });
  }
  return specs;
}

export function seedUsers() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return;
  const seeds = initialUserSpecs();
  if (!seeds.length) {
    console.warn('[fotobuch] No INITIAL_ADMIN_USER configured; no users were seeded.');
    return;
  }
  for (const s of seeds) {
    let pw = s.password;
    if (!pw || pw.length < 8) {
      pw = randomPassword();
      console.log(`[fotobuch] ${s.passwordEnv} is missing or shorter than 8 characters; generated one-time password for ${s.username}: ${pw}`);
    }
    db.prepare('INSERT INTO users (username, display_name, role, password_hash, must_change_password, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(s.username, s.display, s.role, hashPassword(pw), now());
  }
}

const attempts = new Map();
export function loginAllowed(key) {
  const t = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < t) return true;
  return a.count < 8;
}
export function recordLoginFailure(key) {
  const t = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < t) attempts.set(key, { count: 1, reset: t + 15 * 60 * 1000 });
  else a.count++;
}
export function clearLoginFailures(key) { attempts.delete(key); }

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expires = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(tokenHash, userId, expires, Date.now());
  const secure = process.env.FOTOBUCH_COOKIE_SECURE === '1' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

export function destroySession(req, res) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }
  const secure = process.env.FOTOBUCH_COOKIE_SECURE === '1' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`);
}

export function attachUser(req, _res, next) {
  req.user = null;
  const token = parseCookies(req)[COOKIE_NAME];
  if (token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const row = db.prepare(`SELECT u.id, u.username, u.display_name, u.role, u.must_change_password, s.expires_at
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenHash);
    if (row && row.expires_at > Date.now()) req.user = { id: row.id, username: row.username, display_name: row.display_name, role: row.role, must_change_password: !!row.must_change_password };
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Anmeldung erforderlich.' });
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Anmeldung erforderlich.' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Nur für Admins.' });
  next();
}

export function requireSameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const marker = req.headers['x-fotobuch'];
  if (marker !== '1') return res.status(403).json({ error: 'Ungültige Anfrage.' });
  next();
}
