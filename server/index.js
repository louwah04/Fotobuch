import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { exiftool } from 'exiftool-vendored';
import { db, now, uid, DATA_DIR, publicPhoto, publicBook } from './db.js';
import { attachUser, seedUsers, verifyPassword, hashPassword, createSession, destroySession, requireAuth, requireSameOrigin, loginAllowed, recordLoginFailure, clearLoginFailures } from './auth.js';
import { processUpload, listPhotos, photoById, cleanTmp, DIRS } from './photos.js';
import { buildSuggestion, buildAppendPages, clusterSimilar } from './suggest.js';
import { buildInsidePdf, buildCoverPdf } from './pdf.js';
import { FORMATS, LAYOUTS, FONTS, normalizeLayout, normalizeSlots, serializeSlots, pageGeometry, serializePage, photoDpi, DEFAULT_PAGE_BG, DEFAULT_COVER_BG } from './layout.js';
import { searchPlaces, warmPlaces } from './places.js';
import { nextcloudConfigured, nextcloudRoot, listFolder, thumbnail as nextcloudThumb, downloadFile } from './nextcloud.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '3mb' }));
// When running behind the secret-path guard, prefix generated asset/API URLs so the browser stays under the secret path.
function prefixPaths(v, prefix) {
  if (typeof v === 'string') return (v.startsWith('/api/') || v.startsWith('/assets/') || v.startsWith('/shared/')) ? prefix + v : v;
  if (Array.isArray(v)) return v.map((x) => prefixPaths(x, prefix));
  if (v && typeof v === 'object') { const out = {}; for (const [k, val] of Object.entries(v)) out[k] = prefixPaths(val, prefix); return out; }
  return v;
}
app.use((req, res, next) => {
  const prefix = String(req.get('x-forwarded-prefix') || '').replace(/\/+$/, '');
  if (prefix) {
    const origJson = res.json.bind(res);
    res.json = (body) => origJson(prefixPaths(body, prefix));
  }
  next();
});
app.use(attachUser);

const upload = multer({ dest: DIRS.tmp, limits: { fileSize: 80 * 1024 * 1024, files: 40 } });

seedUsers();
cleanTmp();

/* ---------- health ---------- */
app.get('/healthz', (_req, res) => res.json({ ok: true }));

/* ---------- auth ---------- */
app.post('/api/auth/login', requireSameOrigin, (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const key = `${req.ip}|${username}`;
  if (!loginAllowed(key)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte später erneut versuchen.' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !verifyPassword(password, user.password_hash)) {
    recordLoginFailure(key);
    return res.status(401).json({ error: 'Benutzername oder Passwort ist falsch.' });
  }
  clearLoginFailures(key);
  createSession(res, user.id);
  res.json({ user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role, must_change_password: !!user.must_change_password } });
});
app.post('/api/auth/logout', requireSameOrigin, (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});
app.get('/api/auth/me', (req, res) => res.json({ user: req.user || null }));
app.post('/api/auth/set-password', requireSameOrigin, (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Anmeldung erforderlich.' });
  const pw = String(req.body?.password || '');
  const ok = pw.length >= 12 && /[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw) && /[^A-Za-z0-9]/.test(pw);
  if (!ok) return res.status(400).json({ error: 'Neues Passwort: mindestens 12 Zeichen mit Groß-, Kleinbuchstaben, Zahl und Sonderzeichen.' });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(pw), req.user.id);
  // Invalidate every existing session of this user (including other browsers) and issue a fresh one.
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user.id);
  createSession(res, req.user.id);
  req.user.must_change_password = false;
  res.json({ ok: true, user: { ...req.user } });
});

/* ---------- everything below requires login ---------- */
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/auth/')) return next();
  return requireAuth(req, res, next);
});
app.use('/api', requireSameOrigin);

/* ---------- photos ---------- */
function cleanUploadBatch(v) {
  const s = String(v || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  return s || null;
}
app.get('/api/photos', (_req, res) => {
  const photos = listPhotos().map(publicPhoto);
  const lastUploadBatch = [...photos]
    .filter((p) => p.upload_batch)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0]?.upload_batch || null;
  res.json({ photos, last_upload_batch: lastUploadBatch });
});

app.post('/api/photos', upload.array('photos', 40), async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'Keine Fotos übermittelt.' });
  const batch = cleanUploadBatch(req.body?.upload_batch || req.get('x-upload-batch')) || uid('up_');
  const results = [];
  for (const f of files) {
    try {
      const r = await processUpload(f.path, f.originalname, req.user.id, batch);
      results.push({ name: f.originalname, ...r });
    } catch (err) {
      fs.rmSync(f.path, { force: true });
      results.push({ name: f.originalname, status: 'error', error: err.code === 'UNSUPPORTED' ? 'Dateityp wird nicht unterstützt.' : 'Foto konnte nicht gelesen werden.' });
    }
  }
  res.json({ results });
});

app.get('/api/photos/:id/file', (req, res) => {
  const row = photoById(req.params.id);
  if (!row) return res.status(404).json({ error: 'Foto nicht gefunden.' });
  const kind = String(req.query.kind || 'preview');
  const rel = kind === 'thumb' ? row.thumb_path : kind === 'preview' ? row.preview_path : kind === 'render' ? row.render_path : kind === 'original' ? row.original_path : null;
  if (!rel) return res.status(400).json({ error: 'Unbekannte Variante.' });
  const file = path.join(DATA_DIR, rel);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Datei fehlt.' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(file);
});

/* ---------- places ---------- */
app.get('/api/places/search', (req, res) => {
  try { res.json({ places: searchPlaces(req.query.q || '') }); }
  catch (err) { res.status(500).json({ error: 'Ortssuche nicht verfügbar.' }); }
});

app.post('/api/photos/assign-place', (req, res) => {
  const ids = Array.isArray(req.body?.photo_ids) ? req.body.photo_ids.map(String) : [];
  const place = req.body?.place || {};
  const city = String(place.city || '').trim().slice(0, 120);
  const country = String(place.country || '').trim().slice(0, 120) || null;
  const lat = Number.isFinite(+place.lat) ? +place.lat : null;
  const lon = Number.isFinite(+place.lon) ? +place.lon : null;
  if (!ids.length || !city) return res.status(400).json({ error: 'Ort oder Fotos fehlen.' });
  const force = req.body?.force === true;
  const get = db.prepare('SELECT id, lat, lon FROM photos WHERE id = ?');
  const upd = db.prepare('UPDATE photos SET place_city = ?, place_country = ?, lat = ?, lon = ? WHERE id = ?');
  let updated = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      const row = get.get(id); if (!row) continue;
      if (!force && row.lat !== null && row.lon !== null) continue; // existing GPS stays
      upd.run(city, country, lat, lon, id); updated++;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ updated });
});

app.delete('/api/photos/:id', (req, res) => {
  const row = photoById(req.params.id);
  if (!row) return res.status(404).json({ error: 'Foto nicht gefunden.' });
  const books = db.prepare('SELECT * FROM books ORDER BY updated_at DESC').all();
  const bookTitle = new Map(books.map((b) => [b.id, b.title]));
  const rawPages = db.prepare('SELECT * FROM pages').all();
  const pageUpdates = [];
  const affectedBookIds = new Set();
  for (const p of rawPages) {
    const page = serializePage(p);
    const slots = page.slots.map((s) => (s && s.photo_id === row.id ? null : s));
    if (page.slots.some((s) => s && s.photo_id === row.id)) {
      pageUpdates.push({ id: p.id, slots });
      if (p.book_id) affectedBookIds.add(p.book_id);
    }
  }
  const bookUpdates = [];
  for (const b of books) {
    const coverLayout = normalizeLayout(b.cover_layout || 'tvoll', 'cover');
    const backLayout = normalizeLayout(b.back_layout || 'ttext', 'cover');
    const coverSlots = normalizeSlots({ layout: coverLayout, slots_json: b.cover_slots_json, photo_id: b.cover_photo_id }, 'cover');
    const backSlots = normalizeSlots({ layout: backLayout, slots_json: b.back_slots_json, photo_id: b.back_photo_id }, 'cover');
    const hitC = coverSlots.some((s) => s && s.photo_id === row.id);
    const hitB = backSlots.some((s) => s && s.photo_id === row.id);
    if (!hitC && !hitB) continue;
    const nextCover = hitC ? coverSlots.map((s) => (s && s.photo_id === row.id ? null : s)) : coverSlots;
    const nextBack = hitB ? backSlots.map((s) => (s && s.photo_id === row.id ? null : s)) : backSlots;
    bookUpdates.push({
      id: b.id,
      coverSlots: nextCover, coverPhotoId: nextCover.find(Boolean)?.photo_id || null,
      backSlots: nextBack, backPhotoId: nextBack.find(Boolean)?.photo_id || null,
    });
    affectedBookIds.add(b.id);
  }
  db.exec('BEGIN');
  try {
    const updPage = db.prepare('UPDATE pages SET slots_json = ?, photo_id = ?, photo_id_2 = ?, photo_id_3 = ? WHERE id = ?');
    for (const u of pageUpdates) updPage.run(serializeSlots(u.slots), u.slots[0]?.photo_id || null, u.slots[1]?.photo_id || null, u.slots[2]?.photo_id || null, u.id);
    const updBook = db.prepare('UPDATE books SET cover_slots_json = ?, cover_photo_id = ?, back_slots_json = ?, back_photo_id = ? WHERE id = ?');
    for (const u of bookUpdates) updBook.run(serializeSlots(u.coverSlots), u.coverPhotoId, serializeSlots(u.backSlots), u.backPhotoId, u.id);
    db.prepare('DELETE FROM photos WHERE id = ?').run(row.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  for (const rel of [row.original_path, row.render_path, row.preview_path, row.thumb_path]) {
    try { if (rel) fs.rmSync(path.join(DATA_DIR, rel), { force: true }); } catch {}
  }
  res.json({ ok: true, affected_books: [...affectedBookIds].map((id) => ({ id, title: bookTitle.get(id) || '' })) });
});

/* ---------- Nextcloud (WebDAV) ---------- */
app.get('/api/nextcloud/status', (_req, res) => res.json({ configured: nextcloudConfigured(), root: nextcloudRoot() }));
app.get('/api/nextcloud/list', async (req, res) => {
  if (!nextcloudConfigured()) return res.status(400).json({ error: 'Nextcloud ist nicht konfiguriert.' });
  try { res.json(await listFolder(String(req.query.path || '/'))); }
  catch (err) { res.status(502).json({ error: err.message || 'Nextcloud nicht erreichbar.' }); }
});
app.get('/api/nextcloud/thumb', async (req, res) => {
  if (!nextcloudConfigured()) return res.status(400).json({ error: 'Nextcloud ist nicht konfiguriert.' });
  try {
    const buf = await nextcloudThumb(String(req.query.path || ''), Math.min(800, Math.max(120, Number(req.query.size) || 360)));
    res.setHeader('Content-Type', 'image/jpeg'); res.setHeader('Cache-Control', 'private, max-age=3600'); res.send(buf);
  } catch (err) { res.status(502).json({ error: err.message || 'Vorschau nicht verfügbar.' }); }
});
app.post('/api/nextcloud/import', async (req, res) => {
  if (!nextcloudConfigured()) return res.status(400).json({ error: 'Nextcloud ist nicht konfiguriert.' });
  const paths = Array.isArray(req.body?.paths) ? req.body.paths.map(String).slice(0, 80) : [];
  if (!paths.length) return res.status(400).json({ error: 'Keine Fotos ausgewählt.' });
  const batch = cleanUploadBatch(req.body?.upload_batch) || uid('up_');
  const results = [];
  for (const p of paths) {
    const tmp = path.join(DIRS.tmp, 'nc_' + crypto.randomUUID());
    try {
      await downloadFile(p, tmp);
      const name = p.replace(/\/+$/, '').split('/').pop() || 'Foto';
      const r = await processUpload(tmp, name, req.user.id, batch);
      results.push({ path: p, name, ...r });
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      results.push({ path: p, name: p.split('/').pop(), status: 'error', error: 'Foto konnte nicht übernommen werden.' });
    }
  }
  res.json({ results });
});

/* ---------- home ---------- */
function bookPages(bookId) {
  return db.prepare('SELECT * FROM pages WHERE book_id = ? ORDER BY position ASC').all(bookId);
}

function pagesWithDpi(book, rawPages, photosMap) {
  let low = 0;
  const used = new Set();
  for (const row of rawPages) {
    const page = serializePage(row);
    const geom = pageGeometry(page.layout, book.format, book.gap, { title: page.title, caption: page.caption }, 'inner');
    page.slots.forEach((s, i) => {
      if (!s || !geom.slots[i]) return;
      const photo = photosMap.get(s.photo_id);
      if (!photo) return;
      used.add(photo.id);
      if (photoDpi(photo, geom.slots[i], s) < 300) low++;
    });
  }
  return { low, used };
}

function lowDpiPages(book, pages) {
  const photos = new Map(listPhotos().map((p) => [p.id, p]));
  return pagesWithDpi(book, pages, photos).low;
}

app.get('/api/home', (req, res) => {
  const photos = listPhotos();
  const books = db.prepare('SELECT * FROM books ORDER BY updated_at DESC').all();
  const places = new Set(photos.map((p) => p.place_city).filter(Boolean));
  const years = photos.map((p) => (p.taken_at ? String(p.taken_at).slice(0, 4) : null)).filter(Boolean).sort();
  const hints = [];
  for (const b of books.slice(0, 6)) {
    const pages = bookPages(b.id);
    if (!pages.length) continue;
    const low = lowDpiPages(b, pages);
    if (low > 0) hints.push({ id: 'dpi-' + b.id, tone: 'warn', text: `In „${b.title}“ ${low === 1 ? 'hat ein Foto' : `haben ${low} Fotos`} weniger als 300 dpi.`, action: 'Buch öffnen', book_id: b.id });
  }
  if (hints.length > 3) hints.length = 3;
  res.json({
    stats: { photos: photos.length, places: places.size, books: books.length, years: years.length ? (years[0] === years[years.length - 1] ? years[0] : `${years[0]} – ${years[years.length - 1]}`) : null },
    books: books.map(publicBook),
    recent: photos.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 6).map(publicPhoto),
    hints,
  });
});

/* ---------- map ---------- */
app.get('/api/map', (_req, res) => {
  const photos = listPhotos();
  const groups = new Map();
  for (const p of photos) {
    if (p.lat === null || p.lon === null || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const key = p.place_city || `${p.lat.toFixed(1)},${p.lon.toFixed(1)}`;
    if (!groups.has(key)) groups.set(key, { name: p.place_city || 'Unbekannter Ort', country: p.place_country || '', lat: p.lat, lon: p.lon, count: 0, photo: p });
    const g = groups.get(key);
    g.count++;
    g.lat = (g.lat * (g.count - 1) + p.lat) / g.count;
    g.lon = (g.lon * (g.count - 1) + p.lon) / g.count;
  }
  res.json({ places: [...groups.values()].map((g) => ({ name: g.name, country: g.country, lat: g.lat, lon: g.lon, count: g.count, thumb_url: `/api/photos/${g.photo.id}/file?kind=thumb` })) });
});

/* ---------- books ---------- */
function getBook(id) {
  return db.prepare('SELECT * FROM books WHERE id = ?').get(id);
}

function bookDetail(id) {
  const b = getBook(id);
  if (!b) return null;
  const author = b.created_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(b.created_by)?.display_name : '';
  const rawPages = bookPages(id);
  const pages = rawPages.map(serializePage);
  const photos = new Map(listPhotos().map((p) => [p.id, p]));
  const dpi = pagesWithDpi(b, rawPages, photos);
  return { book: publicBook(b), author: author || '', pages, preflight: { low_dpi: dpi.low, page_count: pages.length, photo_count: dpi.used.size } };
}

function hexColor(v, fallback = '') {
  const s = String(v ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

function parseSlotsInput(v) {
  let raw = v;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  return Array.isArray(raw) ? raw : null;
}

function pagesPayload(pages) {
  return pages.map((p, i) => {
    const layout = normalizeLayout(p.layout, 'inner');
    const slots = normalizeSlots(p, 'inner');
    return {
      id: p.id || 'pg_' + crypto.randomUUID(),
      position: i,
      layout,
      title: String(p.title || '').slice(0, 300),
      body: String(p.body || '').slice(0, 5000),
      caption: String(p.caption || '').slice(0, 12000),
      photo_id: slots[0]?.photo_id || null,
      photo_id_2: slots[1]?.photo_id || null,
      photo_id_3: slots[2]?.photo_id || null,
      slots_json: serializeSlots(slots),
      background: hexColor(p.background, ''),
      auto: p.auto ? 1 : 0,
    };
  });
}

function savePages(bookId, pages) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM pages WHERE book_id = ?').run(bookId);
    const ins = db.prepare('INSERT INTO pages (id, book_id, position, layout, title, body, caption, photo_id, photo_id_2, photo_id_3, slots_json, background, auto) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    pagesPayload(pages).forEach((p, i) => ins.run(p.id, bookId, i, p.layout, p.title, p.body, p.caption, p.photo_id, p.photo_id_2, p.photo_id_3, p.slots_json, p.background, p.auto));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function validateSlotPhotos(slots, label) {
  for (const s of slots || []) {
    if (s && s.photo_id && !photoById(s.photo_id)) return `${label}: Foto nicht gefunden.`;
  }
  return null;
}

app.get('/api/books', (_req, res) => {
  const rows = db.prepare('SELECT * FROM books ORDER BY updated_at DESC').all();
  res.json({ books: rows.map(publicBook) });
});

app.post('/api/books', (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 160);
  const subtitle = String(req.body?.subtitle || '').trim().slice(0, 200);
  const format = FORMATS[req.body?.format] ? req.body.format : '21x28';
  const start = req.body?.start === 'suggest' ? 'suggest' : 'empty';
  if (start === 'suggest' && title.length < 1) return res.status(400).json({ error: 'Bitte einen Titel angeben.' });
  const id = uid('bk_');
  const t = now();
  let suggestion = null;
  if (start === 'suggest') {
    try {
      suggestion = buildSuggestion({ title, subtitle, from: req.body?.from || null, to: req.body?.to || null, target: req.body?.target || 64, format });
    } catch (err) { return res.status(400).json({ error: err.message || 'Buch konnte nicht erstellt werden.' }); }
  }
  const coverLayout = normalizeLayout(suggestion?.cover_layout || 'tvoll', 'cover');
  const coverSlots = normalizeSlots({ layout: coverLayout, slots: suggestion?.cover_slots, photo_id: suggestion?.cover_photo_id }, 'cover');
  const backLayout = normalizeLayout(suggestion?.back_layout || 'ttext', 'cover');
  const backSlots = normalizeSlots({ layout: backLayout, slots: suggestion?.back_slots, photo_id: suggestion?.back_photo_id }, 'cover');
  db.prepare(`INSERT INTO books (id, title, subtitle, format, status, cover_photo_id, cover_layout, cover_slots_json, cover_background,
      back_title, back_text, back_photo_id, back_layout, back_slots_json, back_background, font, background, gap, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(
      id, suggestion?.title || title || 'Ohne Titel', suggestion?.subtitle ?? subtitle, format, 'draft',
      coverSlots.find(Boolean)?.photo_id || null, coverLayout, serializeSlots(coverSlots), hexColor(suggestion?.cover_background || '', ''),
      suggestion?.back_title || '', suggestion?.back_text || '', backSlots.find(Boolean)?.photo_id || null, backLayout, serializeSlots(backSlots), hexColor(suggestion?.back_background || '', ''),
      FONTS[suggestion?.font] ? suggestion.font : 'serif', hexColor(suggestion?.background, DEFAULT_PAGE_BG), Number.isFinite(+suggestion?.gap) ? Math.max(0, Math.min(2.5, +suggestion.gap)) : 1,
      req.user.id, t, t,
    );
  if (suggestion) savePages(id, suggestion.pages);
  const detail = bookDetail(id);
  res.status(201).json({ ...detail, suggestion: suggestion ? suggestion.stats : null });
});

app.get('/api/books/:id', (req, res) => {
  const d = bookDetail(req.params.id);
  if (!d) return res.status(404).json({ error: 'Buch nicht gefunden.' });
  res.json(d);
});

app.patch('/api/books/:id', (req, res) => {
  const b = getBook(req.params.id);
  if (!b) return res.status(404).json({ error: 'Buch nicht gefunden.' });
  const fields = [];
  const vals = [];
  for (const [key, max] of [['title', 160], ['subtitle', 300], ['status', 30], ['back_title', 160], ['back_text', 5000]]) {
    if (req.body?.[key] !== undefined) {
      let v = String(req.body[key]).trim().slice(0, max);
      if (key === 'title' && !v) v = 'Ohne Titel';
      if (key === 'status' && !['draft', 'in_progress', 'ready', 'printed'].includes(v)) continue;
      fields.push(`${key} = ?`); vals.push(v);
    }
  }
  if (req.body?.format !== undefined && FORMATS[req.body.format]) { fields.push('format = ?'); vals.push(req.body.format); }
  if (req.body?.font !== undefined && FONTS[req.body.font]) { fields.push('font = ?'); vals.push(req.body.font); }
  if (req.body?.background !== undefined) {
    const c = hexColor(req.body.background, null);
    if (c) { fields.push('background = ?'); vals.push(c); }
  }
  if (req.body?.gap !== undefined) {
    const g = Number(req.body.gap);
    if (Number.isFinite(g)) { fields.push('gap = ?'); vals.push(Math.max(0, Math.min(2.5, g))); }
  }
  for (const kind of ['cover', 'back']) {
    const photoKey = `${kind}_photo_id`;
    const keys = [`${kind}_layout`, `${kind}_slots`, `${kind}_slots_json`, photoKey];
    if (req.body?.[`${kind}_background`] !== undefined) {
      const c = String(req.body[`${kind}_background`] || '') === '' ? '' : hexColor(req.body[`${kind}_background`], null);
      if (c !== null) { fields.push(`${kind}_background = ?`); vals.push(c); }
    }
    if (!keys.some((k) => req.body?.[k] !== undefined)) continue;
    const curLayout = normalizeLayout(b[`${kind}_layout`] || (kind === 'cover' ? 'tvoll' : 'ttext'), 'cover');
    const layout = req.body?.[`${kind}_layout`] !== undefined ? normalizeLayout(req.body[`${kind}_layout`], 'cover') : curLayout;
    const existing = normalizeSlots({ layout: curLayout, slots_json: b[`${kind}_slots_json`], photo_id: b[photoKey] }, 'cover');
    let slots = existing;
    if (req.body?.[`${kind}_slots`] !== undefined || req.body?.[`${kind}_slots_json`] !== undefined) {
      const arr = parseSlotsInput(req.body?.[`${kind}_slots`] !== undefined ? req.body[`${kind}_slots`] : req.body[`${kind}_slots_json`]);
      if (!arr) return res.status(400).json({ error: `${kind === 'cover' ? 'Cover' : 'Rückseite'}-Felder sind ungültig.` });
      slots = normalizeSlots({ layout, slots: arr }, 'cover');
      const err = validateSlotPhotos(slots, kind === 'cover' ? 'Cover' : 'Rückseite');
      if (err) return res.status(400).json({ error: err });
    } else if (req.body?.[photoKey] !== undefined) {
      const cid = req.body[photoKey] || null;
      if (cid && !photoById(cid)) return res.status(400).json({ error: `${kind === 'cover' ? 'Cover' : 'Rückseiten'}-Foto nicht gefunden.` });
      if (layout !== curLayout) slots = Array.from({ length: LAYOUTS[layout].n }, (_, i) => existing[i] || null);
      if (cid) {
        if (!slots.some((s) => s?.photo_id === cid)) {
          const i0 = slots.findIndex((s) => !s);
          slots[i0 >= 0 ? i0 : 0] = { photo_id: cid, z: 1, x: 0.5, y: 0.45, whole: false };
        }
      } else slots = Array(LAYOUTS[layout].n).fill(null);
    } else if (layout !== curLayout) {
      slots = Array.from({ length: LAYOUTS[layout].n }, (_, i) => existing[i] || null);
    } else continue;
    fields.push(`${kind}_layout = ?`, `${kind}_slots_json = ?`, `${photoKey} = ?`);
    vals.push(layout, serializeSlots(slots), slots.find(Boolean)?.photo_id || null);
  }
  if (fields.length) {
    fields.push('updated_at = ?'); vals.push(now(), req.params.id);
    db.prepare(`UPDATE books SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
  }
  res.json(bookDetail(req.params.id));
});

app.post('/api/books/:id/rebuild', (req, res) => {
  const b = getBook(req.params.id);
  if (!b) return res.status(404).json({ error: 'Buch nicht gefunden.' });
  const title = String(req.body?.title ?? b.title ?? '').trim().slice(0, 160) || 'Ohne Titel';
  const target = Math.max(6, Math.min(600, Number(req.body?.target) || 60));
  const yearNum = Number(req.body?.year) || 0;
  const from = yearNum ? `${yearNum}-01-01` : (req.body?.from || null);
  const to = yearNum ? `${yearNum}-12-31` : (req.body?.to || null);
  const format = FORMATS[req.body?.format] ? req.body.format : b.format;
  let suggestion;
  try {
    suggestion = buildSuggestion({ title, subtitle: String(req.body?.subtitle ?? b.subtitle ?? ''), from, to, target, format, strictRange: !!(yearNum || from || to) });
  } catch (err) { return res.status(400).json({ error: err.message || 'Buch konnte nicht erstellt werden.' }); }
  const coverLayout = normalizeLayout(suggestion.cover_layout || 'tvoll', 'cover');
  const coverSlots = normalizeSlots({ layout: coverLayout, slots: suggestion.cover_slots, photo_id: suggestion.cover_photo_id }, 'cover');
  const backLayout = normalizeLayout('ttext', 'cover');
  db.prepare(`UPDATE books SET title = ?, subtitle = ?, format = ?, cover_photo_id = ?, cover_layout = ?, cover_slots_json = ?, cover_background = ?,
      back_title = ?, back_text = ?, back_photo_id = ?, back_layout = ?, back_slots_json = ?, back_background = ?, font = ?, background = ?, gap = ?, updated_at = ? WHERE id = ?`)
    .run(
      title, suggestion.subtitle || '', format, coverSlots.find(Boolean)?.photo_id || null, coverLayout, serializeSlots(coverSlots), hexColor(suggestion.cover_background || '', ''),
      suggestion.back_title || title, suggestion.back_text || '', null, backLayout, serializeSlots(Array(LAYOUTS[backLayout].n).fill(null)), '',
      FONTS[suggestion.font] ? suggestion.font : 'serif', hexColor(suggestion.background, DEFAULT_PAGE_BG), Number.isFinite(+suggestion.gap) ? +suggestion.gap : 1,
      now(), req.params.id,
    );
  savePages(req.params.id, suggestion.pages);
  res.json({ ...bookDetail(req.params.id), suggestion: suggestion.stats });
});

app.post('/api/books/:id/append', (req, res) => {
  const b = getBook(req.params.id);
  if (!b) return res.status(404).json({ error: 'Album nicht gefunden.' });
  const ids = Array.isArray(req.body?.photo_ids) ? req.body.photo_ids.map(String).slice(0, 200) : [];
  if (!ids.length) return res.status(400).json({ error: 'Keine Fotos ausgewählt.' });
  const added = buildAppendPages(ids, b.format);
  if (!added.length) return res.status(400).json({ error: 'Fotos nicht gefunden.' });
  const existing = bookPages(req.params.id);
  savePages(req.params.id, [...existing, ...added]);
  db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now(), req.params.id);
  res.json(bookDetail(req.params.id));
});

app.put('/api/books/:id/pages', (req, res) => {
  const b = getBook(req.params.id);
  if (!b) return res.status(404).json({ error: 'Buch nicht gefunden.' });
  if (!Array.isArray(req.body?.pages)) return res.status(400).json({ error: 'Seiten fehlen.' });
  savePages(req.params.id, req.body.pages.slice(0, 400));
  db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now(), req.params.id);
  res.json(bookDetail(req.params.id));
});

app.delete('/api/books/:id', (req, res) => {
  const b = getBook(req.params.id);
  if (!b) return res.status(404).json({ error: 'Buch nicht gefunden.' });
  if (req.user.role !== 'admin' && b.created_by !== req.user.id) return res.status(403).json({ error: 'Keine Berechtigung.' });
  db.prepare('DELETE FROM books WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

/* ---------- PDF export ---------- */
async function exportPdf(req, res, kind) {
  const b = getBook(req.params.id);
  if (!b) return res.status(404).json({ error: 'Buch nicht gefunden.' });
  const pages = bookPages(b.id);
  const photos = new Map();
  for (const p of listPhotos()) photos.set(p.id, p);
  const safe = (b.title || 'Fotobuch').replace(/[^\p{L}\p{N}._ -]/gu, '').trim() || 'Fotobuch';
  let buf;
  if (kind === 'cover') {
    const author = b.created_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(b.created_by)?.display_name : '';
    buf = await buildCoverPdf(b, photos, author);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safe)} - Umschlag.pdf"; filename*=UTF-8''${encodeURIComponent(safe + ' - Umschlag.pdf')}`);
  } else {
    buf = await buildInsidePdf(b, pages, photos);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safe)} - Innenseiten.pdf"; filename*=UTF-8''${encodeURIComponent(safe + ' - Innenseiten.pdf')}`);
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', buf.length);
  res.send(buf);
}

app.get('/api/books/:id/export/inside.pdf', (req, res, next) => exportPdf(req, res, 'inside').catch(next));
app.get('/api/books/:id/export/cover.pdf', (req, res, next) => exportPdf(req, res, 'cover').catch(next));

/* ---------- MCP (Streamable HTTP, Bearer token) for Perplexity / agents ---------- */
function mcpToolDefs() {
  return [
    { name: 'list_photos', description: 'Listet Fotos mit optionalen Filtern (Ort, Jahr, KI-Tag, Limit).', inputSchema: { type: 'object', properties: { place: { type: 'string' }, year: { type: 'integer' }, tag: { type: 'string' }, limit: { type: 'integer', default: 60 } } } },
    { name: 'search_places', description: 'Sucht Orte für die Ortszuweisung.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    { name: 'assign_place', description: 'Weist Fotos einen Ort zu (Städtename oder place-Objekt).', inputSchema: { type: 'object', properties: { photo_ids: { type: 'array', items: { type: 'string' } }, place_name: { type: 'string' }, place: { type: 'object' }, force: { type: 'boolean' } }, required: ['photo_ids'] } },
    { name: 'list_albums', description: 'Listet alle Fotoalben.', inputSchema: { type: 'object', properties: {} } },
    { name: 'get_album', description: 'Liest ein Album mit Seiten, Layouts und Slots.', inputSchema: { type: 'object', properties: { album_id: { type: 'string' } }, required: ['album_id'] } },
    { name: 'create_album', description: 'Erstellt ein Album, leer oder automatisch aus Fotos vorgeschlagen.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, subtitle: { type: 'string' }, mode: { type: 'string', enum: ['empty', 'suggest'], default: 'suggest' }, target: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' }, format: { type: 'string', enum: ['21x28', '21x21', '28x28'] } }, required: ['title'] } },
    { name: 'rebuild_album', description: 'Erstellt ein bestehendes Album aus Fotos neu (ersetzt Seiten).', inputSchema: { type: 'object', properties: { album_id: { type: 'string' }, title: { type: 'string' }, target: { type: 'integer' }, year: { type: 'integer' }, format: { type: 'string' } }, required: ['album_id'] } },
    { name: 'update_album', description: 'Ändert Albumeigenschaften (Titel, Untertitel, Status, Format, Rückseite).', inputSchema: { type: 'object', properties: { album_id: { type: 'string' }, title: { type: 'string' }, subtitle: { type: 'string' }, status: { type: 'string' }, format: { type: 'string' }, back_title: { type: 'string' }, back_text: { type: 'string' } }, required: ['album_id'] } },
    { name: 'update_album_pages', description: 'Ersetzt die Seiten eines Albums (Layouts, Titel, Captions, Slots).', inputSchema: { type: 'object', properties: { album_id: { type: 'string' }, pages: { type: 'array', items: { type: 'object' } } }, required: ['album_id', 'pages'] } },
    { name: 'append_photos_to_album', description: 'Hängt ausgewählte Fotos als neue Seiten an ein Album an.', inputSchema: { type: 'object', properties: { album_id: { type: 'string' }, photo_ids: { type: 'array', items: { type: 'string' } } }, required: ['album_id', 'photo_ids'] } },
    { name: 'delete_album', description: 'Löscht ein Album (Fotos bleiben erhalten).', inputSchema: { type: 'object', properties: { album_id: { type: 'string' } }, required: ['album_id'] } },
    { name: 'list_nextcloud', description: 'Listet Ordner und Bilder im freigegebenen Nextcloud-Ordner.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'import_nextcloud', description: 'Importiert ausgewählte Nextcloud-Dateipfade in die Fotobibliothek.', inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, required: ['paths'] } },
    { name: 'export_album_pdf', description: 'Gibt Download-URLs für die druckfertigen PDFs eines Albums zurück.', inputSchema: { type: 'object', properties: { album_id: { type: 'string' } }, required: ['album_id'] } },
  ];
}
function mcpPhoto(p) {
  const pub = publicPhoto(p);
  return { ...pub, ai_status: p.ai_status || null, scene_tags: pub.scene_tags || [] };
}
function mcpCreateAlbum(userId, args) {
  const title = String(args.title || '').trim().slice(0, 160); if (!title) throw new Error('Titel fehlt.');
  const subtitle = String(args.subtitle || '').trim().slice(0, 300);
  const format = FORMATS[args.format] ? args.format : '21x28';
  const mode = args.mode === 'empty' ? 'empty' : 'suggest';
  const id = uid('bk_'); const t = now(); let suggestion = null;
  if (mode === 'suggest') suggestion = buildSuggestion({ title, subtitle, from: args.from || null, to: args.to || null, target: Number(args.target) || 64, format });
  const coverLayout = normalizeLayout(suggestion?.cover_layout || 'tvoll', 'cover');
  const coverSlots = normalizeSlots({ layout: coverLayout, slots: suggestion?.cover_slots, photo_id: suggestion?.cover_photo_id }, 'cover');
  const backLayout = normalizeLayout(suggestion?.back_layout || 'ttext', 'cover');
  const backSlots = normalizeSlots({ layout: backLayout, slots: suggestion?.back_slots, photo_id: suggestion?.back_photo_id }, 'cover');
  db.prepare(`INSERT INTO books (id, title, subtitle, format, status, cover_photo_id, cover_layout, cover_slots_json, cover_background, back_title, back_text, back_photo_id, back_layout, back_slots_json, back_background, font, background, gap, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, suggestion?.title || title, suggestion?.subtitle ?? subtitle, format, 'draft', coverSlots.find(Boolean)?.photo_id || null, coverLayout, serializeSlots(coverSlots), '', suggestion?.back_title || title, suggestion?.back_text || '', backSlots.find(Boolean)?.photo_id || null, backLayout, serializeSlots(backSlots), '', FONTS[suggestion?.font] ? suggestion.font : 'serif', hexColor(suggestion?.background, DEFAULT_PAGE_BG), 1, userId, t, t);
  if (suggestion) savePages(id, suggestion.pages);
  return { ...bookDetail(id), stats: suggestion?.stats || null };
}
function mcpRebuildAlbum(id, args) {
  const b = getBook(id); if (!b) throw new Error('Album nicht gefunden.');
  const title = String(args.title ?? b.title ?? '').trim().slice(0, 160) || 'Ohne Titel';
  const target = Math.max(6, Math.min(600, Number(args.target) || 60));
  const yearNum = Number(args.year) || 0;
  const from = yearNum ? `${yearNum}-01-01` : (args.from || null), to = yearNum ? `${yearNum}-12-31` : (args.to || null);
  const format = FORMATS[args.format] ? args.format : b.format;
  const suggestion = buildSuggestion({ title, subtitle: String(args.subtitle ?? b.subtitle ?? ''), from, to, target, format, strictRange: !!(yearNum || from || to) });
  const coverLayout = normalizeLayout(suggestion.cover_layout || 'tvoll', 'cover');
  const coverSlots = normalizeSlots({ layout: coverLayout, slots: suggestion.cover_slots, photo_id: suggestion.cover_photo_id }, 'cover');
  const backLayout = 'ttext';
  db.prepare(`UPDATE books SET title=?, subtitle=?, format=?, cover_photo_id=?, cover_layout=?, cover_slots_json=?, cover_background=?, back_title=?, back_text=?, back_photo_id=?, back_layout=?, back_slots_json=?, back_background=?, font=?, background=?, gap=?, updated_at=? WHERE id=?`)
    .run(title, suggestion.subtitle || '', format, coverSlots.find(Boolean)?.photo_id || null, coverLayout, serializeSlots(coverSlots), '', suggestion.back_title || title, suggestion.back_text || '', null, backLayout, serializeSlots(Array(LAYOUTS[backLayout].n).fill(null)), '', FONTS[suggestion.font] ? suggestion.font : 'serif', hexColor(suggestion.background, DEFAULT_PAGE_BG), 1, now(), id);
  savePages(id, suggestion.pages);
  return { ...bookDetail(id), detail: bookDetail(id), stats: suggestion.stats };
}
async function runMcpTool(name, args, user) {
  const a = args || {};
  if (name === 'list_photos') {
    let photos = listPhotos();
    if (a.year) photos = photos.filter((p) => String(p.taken_at || '').startsWith(String(a.year)));
    if (a.place) { const q = String(a.place).toLowerCase(); photos = photos.filter((p) => `${p.place_city || ''} ${p.place_country || ''}`.toLowerCase().includes(q)); }
    if (a.tag) { const q = String(a.tag).toLowerCase(); photos = photos.filter((p) => { try { return JSON.parse(p.scene_tags || '[]').some((t) => String(t.label || t).toLowerCase().includes(q)); } catch { return false; } }); }
    return { count: photos.length, photos: photos.slice(0, Math.max(1, Math.min(500, Number(a.limit) || 60))).map(mcpPhoto) };
  }
  if (name === 'search_places') return { places: searchPlaces(String(a.query || ''), 10) };
  if (name === 'assign_place') {
    const ids = Array.isArray(a.photo_ids) ? a.photo_ids.map(String) : [];
    let place = a.place || null;
    if (!place && a.place_name) { const list = searchPlaces(String(a.place_name), 1); place = list[0] || null; }
    if (!place?.city) throw new Error('Ort nicht gefunden.');
    const city = String(place.city).slice(0, 120), country = place.country ? String(place.country).slice(0, 120) : null;
    const lat = Number.isFinite(+place.lat) ? +place.lat : null, lon = Number.isFinite(+place.lon) ? +place.lon : null;
    const force = a.force === true; let updated = 0;
    const get = db.prepare('SELECT id, lat, lon FROM photos WHERE id = ?'); const upd = db.prepare('UPDATE photos SET place_city=?, place_country=?, lat=?, lon=? WHERE id=?');
    db.exec('BEGIN'); try { for (const id of ids) { const r = get.get(id); if (!r) continue; if (!force && r.lat !== null && r.lon !== null) continue; upd.run(city, country, lat, lon, id); updated++; } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    return { updated, place: { city, country, lat, lon } };
  }
  if (name === 'list_albums') return { albums: db.prepare('SELECT * FROM books ORDER BY updated_at DESC').all().map(publicBook) };
  if (name === 'get_album') { const d = bookDetail(String(a.album_id || '')); if (!d) throw new Error('Album nicht gefunden.'); return d; }
  if (name === 'create_album') return mcpCreateAlbum(user.id, a);
  if (name === 'rebuild_album') return mcpRebuildAlbum(String(a.album_id || ''), a);
  if (name === 'update_album') {
    const id = String(a.album_id || ''); const b = getBook(id); if (!b) throw new Error('Album nicht gefunden.');
    const fields = [], vals = [];
    for (const [k, max] of [['title', 160], ['subtitle', 300], ['status', 30], ['back_title', 160], ['back_text', 5000]]) {
      if (a[k] !== undefined) { let v = String(a[k]).trim().slice(0, max); if (k === 'title' && !v) v = 'Ohne Titel'; if (k === 'status' && !['draft', 'in_progress', 'ready', 'printed'].includes(v)) continue; fields.push(`${k} = ?`); vals.push(v); }
    }
    if (a.format !== undefined && FORMATS[a.format]) { fields.push('format = ?'); vals.push(a.format); }
    if (fields.length) { fields.push('updated_at = ?'); vals.push(now(), id); db.prepare(`UPDATE books SET ${fields.join(', ')} WHERE id = ?`).run(...vals); }
    return bookDetail(id);
  }
  if (name === 'update_album_pages') {
    const id = String(a.album_id || ''); if (!getBook(id)) throw new Error('Album nicht gefunden.');
    if (!Array.isArray(a.pages)) throw new Error('pages fehlt.');
    savePages(id, a.pages.slice(0, 400)); db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now(), id); return bookDetail(id);
  }
  if (name === 'append_photos_to_album') {
    const id = String(a.album_id || ''); const b = getBook(id); if (!b) throw new Error('Album nicht gefunden.');
    const ids = Array.isArray(a.photo_ids) ? a.photo_ids.map(String) : []; const addedPages = buildAppendPages(ids, b.format);
    if (!addedPages.length) throw new Error('Keine gültigen Fotos.');
    savePages(id, [...bookPages(id), ...addedPages]); db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now(), id); return bookDetail(id);
  }
  if (name === 'delete_album') {
    const id = String(a.album_id || ''); const b = getBook(id); if (!b) throw new Error('Album nicht gefunden.');
    if (user.role !== 'admin' && b.created_by !== user.id) throw new Error('Keine Berechtigung.');
    db.prepare('DELETE FROM books WHERE id = ?').run(id); return { ok: true };
  }
  if (name === 'list_nextcloud') { if (!nextcloudConfigured()) throw new Error('Nextcloud ist nicht konfiguriert.'); return listFolder(String(a.path || '/')); }
  if (name === 'import_nextcloud') {
    if (!nextcloudConfigured()) throw new Error('Nextcloud ist nicht konfiguriert.');
    const paths = Array.isArray(a.paths) ? a.paths.map(String).slice(0, 80) : []; const results = [];
    const batch = uid('up_');
    for (const p of paths) {
      const tmp = path.join(DIRS.tmp, 'nc_' + crypto.randomUUID());
      try {
        await downloadFile(p, tmp);
        const nm = p.replace(/\/+$/, '').split('/').pop() || 'Foto';
        const r = await processUpload(tmp, nm, user.id, batch);
        results.push({ path: p, name: nm, status: r.status, photo: r.photo ? mcpPhoto(r.photo) : null, error: r.error || null });
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        results.push({ path: p, status: 'error', error: 'Foto konnte nicht übernommen werden.' });
      }
    }
    return { results };
  }
  if (name === 'export_album_pdf') {
    const id = String(a.album_id || ''); const b = getBook(id); if (!b) throw new Error('Album nicht gefunden.');
    return { album_id: id, title: b.title, inside_pdf: `/api/books/${id}/export/inside.pdf`, cover_pdf: `/api/books/${id}/export/cover.pdf`, note: 'PDF-Downloads sind in der App unter Drucken verfügbar.' };
  }
  throw new Error(`Unbekanntes Tool: ${name}`);
}
app.all('/mcp', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = process.env.MCP_TOKEN || '';
  const auth = String(req.get('authorization') || '');
  if (!token || auth !== `Bearer ${token}`) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method Not Allowed' }); return; }
  const rpc = req.body;
  const callOne = async (msg) => {
    const id = msg?.id; const method = msg?.method || ''; const params = msg?.params || {};
    if (method === 'initialize') return { jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fotobuch', version: '0.2.0' } } };
    if (method === 'notifications/initialized' || method.startsWith('notifications/')) return null;
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: mcpToolDefs() } };
    if (method === 'tools/call') {
      try {
        const user = req.user || db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
        const result = await runMcpTool(params.name, params.arguments || {}, user);
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false } };
      } catch (err) {
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: err.message || 'Fehler' }], isError: true } };
      }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  };
  try {
    if (Array.isArray(rpc)) { const out = (await Promise.all(rpc.map(callOne))).filter(Boolean); res.status(out.length ? 200 : 202).json(out.length ? out : undefined); }
    else { const out = await callOne(rpc); if (!out) { res.status(202).end(); } else res.json(out); }
  } catch (err) { console.error('[mcp]', err.message); res.status(500).json({ jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32603, message: 'Internal error' } }); }
});

/* ---------- static frontend ---------- */
const webDir = path.join(dir, '..', 'web');
const sharedDir = path.join(dir, '..', 'shared');
function noCacheShell(res, filePath) {
  if (/\.(?:html|js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
}
app.get(['/', '/index.html'], (req, res, next) => {
  const prefix = String(req.get('x-forwarded-prefix') || '').replace(/\/+$/, '');
  if (!prefix) return next();
  fs.readFile(path.join(webDir, 'index.html'), 'utf8', (err, html) => {
    if (err) return next(err);
    let out = html.replace(/(href|src)="\/(assets\/[^"]*|styles\.css|app\.js)"/g, `$1="${prefix}/$2"`);
    out = out.replace('</head>', `<script>window.__BASE__=${JSON.stringify(prefix)};</script></head>`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(out);
  });
});
app.use('/shared', express.static(sharedDir, { maxAge: '1h', setHeaders: noCacheShell }));
app.use(express.static(webDir, { index: 'index.html', maxAge: '1h', setHeaders: noCacheShell }));
app.get('/', (_req, res) => res.sendFile(path.join(webDir, 'index.html')));

/* ---------- errors ---------- */
app.use((err, _req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Foto ist zu groß (max. 80 MB).' });
  console.error(err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Interner Fehler.' });
});

const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || '0.0.0.0';
try { warmPlaces(); } catch (err) { console.error('[places]', err.message); }
const server = app.listen(port, host, () => console.log(`[fotobuch] listening on http://${host}:${port}`));

async function shutdown() {
  server.close();
  try { await exiftool.end(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
