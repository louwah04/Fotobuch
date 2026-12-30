import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import sharp from 'sharp';

function cfg() {
  const base = (process.env.NEXTCLOUD_URL || '').replace(/\/+$/, '');
  const user = process.env.NEXTCLOUD_USER || '';
  const pass = process.env.NEXTCLOUD_APP_PASSWORD || '';
  const insecure = process.env.NEXTCLOUD_TLS_INSECURE === '1';
  return { base, user, pass, insecure, configured: !!(base && user && pass) };
}

export function nextcloudConfigured() { return cfg().configured; }

export function normalizePath(p) {
  const segs = String(p || '/').replace(/\\/g, '/').split('/').filter((s) => s && s !== '.' && s !== '..');
  return '/' + segs.join('/');
}

export function nextcloudRoot() {
  return normalizePath(process.env.NEXTCLOUD_ROOT || '/photos');
}

function inRoot(clean) {
  const root = nextcloudRoot();
  return root === '/' || clean === root || clean.startsWith(root + '/');
}

function scopedPath(p) {
  const root = nextcloudRoot();
  const clean = normalizePath(p || root);
  return inRoot(clean) ? clean : root;
}

function assertInRoot(p) {
  const clean = normalizePath(p);
  if (!inRoot(clean)) { const err = new Error('Pfad liegt außerhalb des freigegebenen Nextcloud-Ordners.'); err.status = 403; throw err; }
  return clean;
}

function davUrl(p, asDir = false) {
  const c = cfg();
  let clean = normalizePath(p);
  const rel = clean === '/' ? '' : clean.split('/').slice(1).map(encodeURIComponent).join('/');
  const url = `${c.base}/remote.php/dav/files/${encodeURIComponent(c.user)}/${rel}`;
  return asDir && !url.endsWith('/') ? url + '/' : url;
}

function request(method, url, headers = {}, body = null) {
  const c = cfg();
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(u, { method, headers: { Authorization: 'Basic ' + Buffer.from(`${c.user}:${c.pass}`).toString('base64'), ...headers }, rejectUnauthorized: !c.insecure, timeout: 60000 }, resolve);
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Nextcloud antwortet nicht.')));
    if (body) req.write(body);
    req.end();
  });
}

function decodeXml(s) {
  return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
function bodyOf(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on('data', (d) => chunks.push(d));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
  });
}

export async function listFolder(folder = '/') {
  const clean = scopedPath(folder);
  const body = `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/><d:getcontenttype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>`;
  const res = await request('PROPFIND', davUrl(clean, clean !== '/'), { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }, body);
  const text = await bodyOf(res);
  if (res.statusCode !== 207) {
    const err = new Error(res.statusCode === 401 || res.statusCode === 403 ? 'Nextcloud-Zugriff verweigert.' : `Nextcloud-Fehler (${res.statusCode}).`);
    err.status = res.statusCode; throw err;
  }
  const out = [];
  const blocks = text.split(/<d:response>/i).slice(1);
  for (const raw of blocks) {
    const block = raw.split(/<\/d:response>/i)[0];
    let href = decodeXml(block.match(/<d:href>([\s\S]*?)<\/d:href>/i)?.[1] || '').trim();
    try { href = decodeURIComponent(href); } catch {}
    const idx = href.indexOf('/remote.php/dav/files/');
    if (idx >= 0) {
      const rest = href.slice(idx + '/remote.php/dav/files/'.length);
      const slash = rest.indexOf('/');
      href = slash >= 0 ? rest.slice(slash) : '/';
    }
    const cleanHref = normalizePath(href);
    if (cleanHref === clean || !inRoot(cleanHref)) continue;
    const isDir = /<d:collection\s*\/>/i.test(block);
    const baseName = cleanHref.split('/').pop() || '';
    const mime = decodeXml(block.match(/<d:getcontenttype>([\s\S]*?)<\/d:getcontenttype>/i)?.[1] || '');
    const size = Number(block.match(/<d:getcontentlength>([\s\S]*?)<\/d:getcontentlength>/i)?.[1] || 0);
    const modified = decodeXml(block.match(/<d:getlastmodified>([\s\S]*?)<\/d:getlastmodified>/i)?.[1] || '');
    const ext = (baseName.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    const isImage = mime.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif', '.tif', '.tiff'].includes(ext);
    out.push({ name: baseName, path: cleanHref, type: isDir ? 'folder' : (isImage ? 'image' : 'file'), size, mime, modified });
  }
  out.sort((a, b) => (a.type === 'folder' ? 0 : 1) - (b.type === 'folder' ? 0 : 1) || a.name.localeCompare(b.name, 'de'));
  return { path: clean, root: nextcloudRoot(), entries: out.filter((e) => e.type !== 'file') };
}

export async function downloadFile(davPath, dest) {
  const safe = assertInRoot(davPath);
  const res = await request('GET', davUrl(safe), {});
  if (res.statusCode !== 200) { res.resume(); throw new Error(`Nextcloud-Download fehlgeschlagen (${res.statusCode}).`); }
  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(dest);
    res.pipe(ws);
    ws.on('finish', resolve); ws.on('error', reject); res.on('error', reject);
  });
}

const thumbCache = new Map();
export async function thumbnail(davPath, size = 360) {
  const safe = assertInRoot(davPath);
  const key = safe + '|' + size;
  if (thumbCache.has(key)) return thumbCache.get(key);
  const c = cfg();
  // Prefer Nextcloud's own preview generator (fast, no full-size transfer).
  try {
    const previewUrl = `${c.base}/index.php/apps/files/api/v1/thumbnail/${size}/${size}/${encodeURIComponent(safe)}`;
    const res = await request('GET', previewUrl, {});
    if (res.statusCode === 200) {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length > 200 && buf[0] === 0xff && buf[1] === 0xd8) {
        if (thumbCache.size > 600) thumbCache.delete(thumbCache.keys().next().value);
        thumbCache.set(key, buf);
        return buf;
      }
    } else res.resume();
  } catch { /* fall through to original download */ }
  const res = await request('GET', davUrl(safe), {});
  if (res.statusCode !== 200) { res.resume(); throw new Error('Nextcloud-Vorschau nicht verfügbar.'); }
  const chunks = [];
  for await (const ch of res) chunks.push(ch);
  const buf = await sharp(Buffer.concat(chunks), { failOn: 'none' }).rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
  if (thumbCache.size > 600) thumbCache.delete(thumbCache.keys().next().value);
  thumbCache.set(key, buf);
  return buf;
}
