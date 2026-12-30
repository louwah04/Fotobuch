import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeLayout, normalizeSlots, serializeSlots, DEFAULT_PAGE_BG, DEFAULT_COVER_BG } from '../shared/layouts.js';

export const DATA_DIR = path.resolve(process.env.FOTOBUCH_DATA_DIR || path.join(process.cwd(), 'data'));
export const DB_PATH = path.join(DATA_DIR, 'fotobuch.sqlite');

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 8000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','editor')),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  taken_at TEXT,
  lat REAL,
  lon REAL,
  place_city TEXT,
  place_country TEXT,
  camera TEXT,
  lens TEXT,
  iso INTEGER,
  fnumber REAL,
  exposure TEXT,
  focal_length REAL,
  sharpness REAL,
  phash TEXT,
  original_path TEXT NOT NULL,
  render_path TEXT NOT NULL,
  preview_path TEXT NOT NULL,
  thumb_path TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  ai_status TEXT NOT NULL DEFAULT 'pending',
  scene_tags TEXT,
  ai_embedding TEXT,
  ai_model TEXT,
  ai_updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_photos_taken ON photos(taken_at);
CREATE INDEX IF NOT EXISTS idx_photos_created ON photos(created_at);

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT '21x28',
  status TEXT NOT NULL DEFAULT 'draft',
  cover_photo_id TEXT,
  back_title TEXT NOT NULL DEFAULT '',
  back_text TEXT NOT NULL DEFAULT '',
  back_photo_id TEXT,
  font TEXT NOT NULL DEFAULT 'serif',
  background TEXT NOT NULL DEFAULT '#f8f5ee',
  gap REAL NOT NULL DEFAULT 1,
  cover_layout TEXT NOT NULL DEFAULT 'tvoll',
  cover_slots_json TEXT,
  cover_background TEXT NOT NULL DEFAULT '',
  back_layout TEXT NOT NULL DEFAULT 'ttext',
  back_slots_json TEXT,
  back_background TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  layout TEXT NOT NULL DEFAULT 'voll',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  photo_id TEXT,
  photo_id_2 TEXT,
  photo_id_3 TEXT,
  slots_json TEXT,
  background TEXT NOT NULL DEFAULT '',
  auto INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pages_book ON pages(book_id, position);
`);

// Lightweight migrations for databases created by earlier builds.
function ensureColumn(table, name, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}
ensureColumn('photos', 'ai_status', "TEXT NOT NULL DEFAULT 'pending'");
ensureColumn('photos', 'scene_tags', 'TEXT');
ensureColumn('photos', 'ai_embedding', 'TEXT');
ensureColumn('photos', 'ai_model', 'TEXT');
ensureColumn('photos', 'ai_updated_at', 'TEXT');
ensureColumn('photos', 'upload_batch', 'TEXT');
ensureColumn('books', 'back_title', "TEXT NOT NULL DEFAULT ''");
ensureColumn('books', 'back_text', "TEXT NOT NULL DEFAULT ''");
ensureColumn('books', 'back_photo_id', 'TEXT');
ensureColumn('books', 'font', "TEXT NOT NULL DEFAULT 'serif'");
ensureColumn('books', 'background', `TEXT NOT NULL DEFAULT '${DEFAULT_PAGE_BG}'`);
ensureColumn('books', 'gap', 'REAL NOT NULL DEFAULT 1');
ensureColumn('books', 'cover_layout', "TEXT NOT NULL DEFAULT 'tvoll'");
ensureColumn('books', 'cover_slots_json', 'TEXT');
ensureColumn('books', 'cover_background', "TEXT NOT NULL DEFAULT ''");
ensureColumn('books', 'back_layout', "TEXT NOT NULL DEFAULT 'ttext'");
ensureColumn('books', 'back_slots_json', 'TEXT');
ensureColumn('books', 'back_background', "TEXT NOT NULL DEFAULT ''");
ensureColumn('pages', 'slots_json', 'TEXT');
ensureColumn('pages', 'background', "TEXT NOT NULL DEFAULT ''");
ensureColumn('pages', 'auto', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');

// Backfill upload batches for photos imported before the column existed.
// Photos created within 10 minutes of each other are treated as one legacy upload run.
{
  const legacyRows = db.prepare("SELECT id, created_at FROM photos WHERE upload_batch IS NULL OR upload_batch = '' ORDER BY created_at ASC, id ASC").all();
  if (legacyRows.length) {
    const updBatch = db.prepare('UPDATE photos SET upload_batch = ? WHERE id = ?');
    let batch = null, lastTs = null;
    for (const row of legacyRows) {
      const ts = Date.parse(row.created_at) || 0;
      if (!batch || lastTs === null || ts - lastTs > 10 * 60 * 1000) {
        const stamp = String(row.created_at || '').replace(/[^0-9]/g, '').slice(0, 14) || String(ts);
        batch = `legacy-${stamp}-${crypto.randomUUID().slice(0, 8)}`;
      }
      lastTs = ts;
      updBatch.run(batch, row.id);
    }
  }
}

// One-time migration of the first editor's layouts (photo_text had a separate body text).
{
  const hadOld = db.prepare("SELECT COUNT(*) AS n FROM pages WHERE layout IN ('chapter','photo_full','photo_text','two_photos','three_photos')").get().n > 0;
  if (hadOld) {
    const tx = db.prepare('SELECT id, layout, body, caption FROM pages WHERE layout IN (\'photo_text\',\'text\')').all();
    const upd = db.prepare('UPDATE pages SET caption = ?, body = ? WHERE id = ?');
    for (const p of tx) {
      if (p.layout === 'photo_text') {
        const cap = [p.body, p.caption].map((s) => String(s || '').trim()).filter(Boolean).join('\n\n');
        upd.run(cap, '', p.id);
      } else if (p.layout === 'text' && !String(p.caption || '').trim() && String(p.body || '').trim()) {
        upd.run(String(p.body).trim(), '', p.id);
      }
    }
    db.exec("UPDATE pages SET layout = 'voll' WHERE layout IN ('chapter','photo_full')");
    db.exec("UPDATE pages SET layout = 'seite' WHERE layout = 'photo_text'");
    db.exec("UPDATE pages SET layout = 'stack2' WHERE layout = 'two_photos'");
    db.exec("UPDATE pages SET layout = 'stack3' WHERE layout = 'three_photos'");
    // The first editor fell back to the book title on the back cover; make that explicit once.
    db.exec("UPDATE books SET back_title = title WHERE COALESCE(back_title, '') = '' AND COALESCE(back_text, '') = ''");
  }
}

export const now = () => new Date().toISOString();
export const uid = (prefix = '') => prefix + crypto.randomUUID();

export function photoFile(row, kind = 'original') {
  const rel = kind === 'thumb' ? row.thumb_path : kind === 'preview' ? row.preview_path : kind === 'render' ? row.render_path : row.original_path;
  return path.join(DATA_DIR, rel);
}

export function publicPhoto(row) {
  if (!row) return null;
  return {
    id: row.id,
    filename: row.filename,
    width: row.width,
    height: row.height,
    taken_at: row.taken_at,
    lat: row.lat,
    lon: row.lon,
    place: [row.place_city, row.place_country].filter(Boolean).join(', ') || null,
    place_city: row.place_city,
    place_country: row.place_country,
    camera: [row.camera, row.lens].filter(Boolean).join(' · ') || null,
    sharpness: row.sharpness,
    ai_status: row.ai_status || null,
    scene_tags: (() => { try { const v = JSON.parse(row.scene_tags || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })(),
    upload_batch: row.upload_batch || null,
    created_at: row.created_at,
    thumb_url: `/api/photos/${row.id}/file?kind=thumb`,
    preview_url: `/api/photos/${row.id}/file?kind=preview`,
  };
}

export function publicBook(row) {
  const coverLayout = normalizeLayout(row.cover_layout || 'tvoll', 'cover');
  const coverSlots = normalizeSlots({ layout: coverLayout, slots_json: row.cover_slots_json, photo_id: row.cover_photo_id }, 'cover');
  const coverPhotoId = coverSlots.find(Boolean)?.photo_id || null;
  const backLayout = normalizeLayout(row.back_layout || 'ttext', 'cover');
  const backSlots = normalizeSlots({ layout: backLayout, slots_json: row.back_slots_json, photo_id: row.back_photo_id }, 'cover');
  const backPhotoId = backSlots.find(Boolean)?.photo_id || null;
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    format: row.format,
    status: row.status,
    font: row.font || 'serif',
    background: row.background || DEFAULT_PAGE_BG,
    gap: Number.isFinite(+row.gap) ? +row.gap : 1,
    cover_photo_id: coverPhotoId,
    cover_url: coverPhotoId ? `/api/photos/${coverPhotoId}/file?kind=preview` : null,
    cover_layout: coverLayout,
    cover_background: row.cover_background || '',
    cover_slots: coverSlots,
    back_title: row.back_title || '',
    back_text: row.back_text || '',
    back_photo_id: backPhotoId,
    back_url: backPhotoId ? `/api/photos/${backPhotoId}/file?kind=preview` : null,
    back_layout: backLayout,
    back_background: row.back_background || '',
    back_slots: backSlots,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    page_count: db.prepare('SELECT COUNT(*) AS n FROM pages WHERE book_id = ?').get(row.id)?.n ?? 0,
  };
}
