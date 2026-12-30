import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { exiftool } from 'exiftool-vendored';
import { db, now, uid, DATA_DIR, photoFile, publicPhoto } from './db.js';
import { placeFor } from './places.js';

const DIRS = {
  originals: path.join(DATA_DIR, 'originals'),
  renders: path.join(DATA_DIR, 'renders'),
  previews: path.join(DATA_DIR, 'previews'),
  thumbs: path.join(DATA_DIR, 'thumbs'),
  tmp: path.join(DATA_DIR, 'tmp'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const EXT_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.heic': 'image/heic', '.heif': 'image/heif', '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
};
const ALLOWED = new Set(Object.keys(EXT_MIME));

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

export function cleanTmp() {
  try { for (const f of fs.readdirSync(DIRS.tmp)) fs.rmSync(path.join(DIRS.tmp, f), { force: true }); } catch {}
}

function toLocalIso(v) {
  if (!v) return null;
  try {
    if (typeof v === 'string') {
      const m = v.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19);
    }
    if (typeof v.toFormat === 'function') return v.toFormat("yyyy-MM-dd'T'HH:mm:ss");
    if (typeof v === 'object' && Number.isFinite(v.year) && Number.isFinite(v.month)) {
      const pad = (n) => String(n ?? 0).padStart(2, '0');
      return `${String(v.year).padStart(4, '0')}-${pad(v.month)}-${pad(v.day)}T${pad(v.hour)}:${pad(v.minute)}:${pad(v.second)}`;
    }
    if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  } catch {}
  return null;
}

function dateFromName(name) {
  const m = /(?:^|\D)((?:19|20)\d\d)[-_.]?([01]\d)[-_.]?([0-3]\d)(?:[-_ T.]*([0-2]\d)[-_.h]?([0-5]\d)(?:[-_.m]?([0-5]\d))?)?/.exec(name);
  if (!m) return null;
  const month = +m[2], day = +m[3];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${pad(month)}-${pad(day)}T${pad(+(m[4] ?? 12))}:${pad(+(m[5] ?? 0))}:${pad(+(m[6] ?? 0))}`;
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function gpsFromExif(ex) {
  let lat = num(ex?.GPSLatitude);
  let lon = num(ex?.GPSLongitude);
  if (lat === null || lon === null) return { lat: null, lon: null };
  const latRef = String(ex?.GPSLatitudeRef || '').toUpperCase().startsWith('S');
  const lonRef = String(ex?.GPSLongitudeRef || '').toUpperCase().startsWith('W');
  if (latRef) lat = -Math.abs(lat);
  if (lonRef) lon = -Math.abs(lon);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return { lat: null, lon: null };
  return { lat, lon };
}

function sharpnessOf(buffer) {
  try {
    const { data, info } = sharp(buffer).resize(220, 220, { fit: 'inside' }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const w = info.width, h = info.height;
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i];
    const mean = sum / data.length;
    let v = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const l = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - w] - data[i + w];
        v += l * l;
      }
    }
    const base = Math.sqrt(v / (w * h));
    return Number((base * (mean < 35 || mean > 225 ? 0.4 : 1)).toFixed(2));
  } catch { return 0; }
}

async function dhashOf(buffer) {
  try {
    const data = await sharp(buffer).resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer();
    let bits = '';
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += data[y * 9 + x] > data[y * 9 + x + 1] ? '1' : '0';
    return BigInt('0b' + bits).toString(16).padStart(16, '0');
  } catch { return null; }
}

async function toJpegBuffer(source) {
  try {
    return await sharp(source, { failOn: 'none' }).rotate().resize({ width: 3200, height: 3200, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  } catch (err) {
    // HEIC/HEIF fallback for platforms where libvips lacks a decoder.
    const mod = await import('heic-convert');
    const convert = mod.default || mod;
    const out = await convert({ buffer: fs.readFileSync(source), format: 'JPEG', quality: 0.92 });
    return await sharp(Buffer.from(out), { failOn: 'none' }).rotate().resize({ width: 3200, height: 3200, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  }
}

export async function processUpload(filePath, originalName, userId, uploadBatch = null) {
  const batch = String(uploadBatch || '').trim().slice(0, 80) || uid('up_');
  const ext = path.extname(originalName || filePath).toLowerCase();
  if (!ALLOWED.has(ext)) {
    const err = new Error('Dateityp wird nicht unterstützt.'); err.code = 'UNSUPPORTED'; throw err;
  }
  const sha = await sha256File(filePath);
  const existing = db.prepare('SELECT * FROM photos WHERE sha256 = ?').get(sha);
  if (existing) {
    fs.rmSync(filePath, { force: true });
    return { status: 'duplicate', photo: publicPhoto(existing) };
  }

  let ex = {};
  try { ex = await exiftool.read(filePath); } catch { ex = {}; }

  const renderBuf = await toJpegBuffer(filePath);
  const meta = await sharp(renderBuf).metadata();
  const id = uid('ph_');
  const originalRel = `originals/${id}${ext}`;
  fs.copyFileSync(filePath, path.join(DATA_DIR, originalRel));

  const renderRel = `renders/${id}.jpg`;
  const previewRel = `previews/${id}.jpg`;
  const thumbRel = `thumbs/${id}.jpg`;
  fs.writeFileSync(path.join(DATA_DIR, renderRel), renderBuf);
  fs.writeFileSync(path.join(DATA_DIR, previewRel), await sharp(renderBuf).resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer());
  fs.writeFileSync(path.join(DATA_DIR, thumbRel), await sharp(renderBuf).resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer());

  const takenAt = toLocalIso(ex.DateTimeOriginal) || toLocalIso(ex.CreateDate) || toLocalIso(ex.ModifyDate) || dateFromName(originalName) || null;
  const { lat, lon } = gpsFromExif(ex);
  const place = lat !== null ? placeFor(lat, lon) : { city: null, country: null };
  const camera = [ex.Make, ex.Model].filter(Boolean).join(' ').trim() || null;
  const lens = ex.LensModel || ex.LensID || null;
  const sharpScore = sharpnessOf(renderBuf);
  const pHash = await dhashOf(renderBuf);

  const createdFiles = [originalRel, renderRel, previewRel, thumbRel];
  try {
    db.prepare(`INSERT INTO photos
      (id, sha256, filename, mime, size_bytes, width, height, taken_at, lat, lon, place_city, place_country, camera, lens, iso, fnumber, exposure, focal_length, sharpness, phash, original_path, render_path, preview_path, thumb_path, uploaded_by, created_at, upload_batch)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, sha, originalName || `${id}${ext}`, EXT_MIME[ext] || 'application/octet-stream', fs.statSync(filePath).size,
      meta.width || null, meta.height || null, takenAt, lat, lon, place.city, place.country, camera, lens,
      num(ex.ISO), num(ex.FNumber), ex.ExposureTime != null ? String(ex.ExposureTime) : null, num(ex.FocalLength),
      sharpScore, pHash, originalRel, renderRel, previewRel, thumbRel, userId || null, now(), batch
    );
  } catch (err) {
    // A concurrent upload of the same file may win the UNIQUE(sha256) race.
    // Never replace the existing photo: clean up our files and report it as duplicate.
    for (const rel of createdFiles) { try { fs.rmSync(path.join(DATA_DIR, rel), { force: true }); } catch {} }
    fs.rmSync(filePath, { force: true });
    if (String(err?.message || '').includes('UNIQUE') && String(err?.message || '').includes('sha256')) {
      const existingNow = db.prepare('SELECT * FROM photos WHERE sha256 = ?').get(sha);
      if (existingNow) return { status: 'duplicate', photo: publicPhoto(existingNow) };
    }
    throw err;
  }
  fs.rmSync(filePath, { force: true });
  const row = db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
  return { status: 'ok', photo: publicPhoto(row) };
}

export function listPhotos() {
  return db.prepare('SELECT * FROM photos ORDER BY COALESCE(taken_at, created_at) DESC, created_at DESC').all();
}

export function photoById(id) {
  return db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
}

export { photoFile, DIRS };
