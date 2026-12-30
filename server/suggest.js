import crypto from 'node:crypto';
import { db } from './db.js';
import { INNER_LAYOUT_KEYS, LAYOUTS, pageGeometry, formatOf, clamp, normalizeSlots, serializeSlots } from '../shared/layouts.js';

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const pageId = () => 'pg_' + crypto.randomUUID();

function hamming(a, b) {
  if (!a || !b) return 999;
  try {
    let x = BigInt('0x' + a) ^ BigInt('0x' + b);
    let n = 0;
    while (x) { n += Number(x & 1n); x >>= 1n; }
    return n;
  } catch { return 999; }
}

export function clusterSimilar(photos) {
  const sorted = [...photos].sort((a, b) => String(a.taken_at || a.created_at).localeCompare(String(b.taken_at || b.created_at)));
  const groups = [];
  for (const p of sorted) {
    let placed = false;
    for (const g of groups) {
      const rep = g.members[0];
      const h = hamming(p.phash, rep.phash);
      const ta = p.taken_at ? Date.parse(p.taken_at) : null;
      const tb = rep.taken_at ? Date.parse(rep.taken_at) : null;
      const closeInTime = ta !== null && tb !== null && Math.abs(ta - tb) <= 20 * 60 * 1000;
      if (h <= 3 || (h <= 9 && closeInTime)) { g.members.push(p); placed = true; break; }
    }
    if (!placed) groups.push({ members: [p] });
  }
  const out = new Map();
  for (const g of groups) {
    const best = [...g.members].sort((a, b) => (b.sharpness || 0) - (a.sharpness || 0))[0];
    for (const p of g.members) out.set(p.id, { group: g.members.map((m) => m.id), bestId: best.id, isBest: p.id === best.id, similar: g.members.length > 1 });
  }
  return out;
}

function quality(p) {
  const longSide = Math.max(p.width || 0, p.height || 0);
  const res = longSide >= 2000 ? 1 : longSide >= 1400 ? 0.8 : longSide >= 1000 ? 0.55 : 0.3;
  return (Number.isFinite(p.sharpness) ? p.sharpness : 0) * res;
}
function fullDate(p) { return p.taken_at || p.created_at || new Date(0).toISOString(); }
function monthNo(p) {
  const d = new Date(fullDate(p));
  return d.getFullYear() * 12 + d.getMonth();
}

/* ---------- Auswahl: Serienbilder bündeln, gerecht auf Tage verteilen ---------- */
function spreadPick(a, n) {
  if (a.length <= n) return [...a];
  return Array.from({ length: n }, (_, i) => a[Math.round(i * (a.length - 1) / (n - 1))]);
}
function chooseGroups(ms, target) {
  const bursts = [];
  let g = null;
  for (const m of ms) {
    if (g && m.date - g[g.length - 1].date < 45000 && g.length < 12) g.push(m);
    else bursts.push(g = [m]);
  }
  if (bursts.length <= target) {
    if (ms.length <= target) return ms.map((m) => [m]);
    return bursts.map((b) => (b.length > 3 ? spreadPick(b, 3) : b));
  }
  const days = new Map();
  for (const b of bursts) {
    const key = new Date(b[0].date).toDateString();
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(b);
  }
  const D = [...days.values()].map((b) => ({ b, q: 0 }));
  for (let i = 0; i < target; i++) {
    let best = null, s = -1;
    for (const d of D) {
      if (d.q >= d.b.length) continue;
      const v = Math.sqrt(d.b.length) / (d.q + 0.6);
      if (v > s) { s = v; best = d; }
    }
    if (!best) break;
    best.q++;
  }
  const out = [];
  for (const d of D) {
    if (!d.q) continue;
    for (let i = 0; i < d.q; i++) {
      const a = Math.floor(i * d.b.length / d.q), z = Math.floor((i + 1) * d.b.length / d.q);
      out.push(spreadPick(d.b.slice(a, z).flat(), 3));
    }
  }
  return out;
}

/* ---------- Layout fitting ---------- */
function slotOf(p) {
  return { photo_id: p.id, z: 1, x: 0.5, y: (p.height || 1) > (p.width || 1) ? 0.38 : 0.45, whole: false };
}
function fitLayout(list, layoutKey, format, gap) {
  const geo = pageGeometry(layoutKey, format, gap, { title: '', caption: 'x' }, 'inner');
  const rs = geo.slots;
  const c = (p, r) => {
    const d = Math.log((p.width / p.height) / (r.w / r.h));
    return d * d * (d > 0 ? 1 : 1.25);
  };
  const n = list.length;
  let best = null, bc = Infinity;
  const used = Array(n).fill(false), pick = [];
  const rec = (i, cost) => {
    if (cost >= bc) return;
    if (i === n) { bc = cost; best = [...pick]; return; }
    for (let k = 0; k < n; k++) {
      if (used[k]) continue;
      used[k] = true; pick[i] = list[k];
      rec(i + 1, cost + c(list[k], rs[i]) + (k !== i ? 0.012 : 0));
      used[k] = false;
    }
  };
  rec(0, 0);
  return { cost: bc / Math.max(1, n), order: best || list };
}
function makeAutoPage(list, state) {
  let best = null;
  if (!state.uses) state.uses = {};
  for (const k of INNER_LAYOUT_KEYS) {
    const L = LAYOUTS[k];
    if (L.n !== list.length || k === 'auftakt' || k === 'leer' || k === 'text') continue;
    const r = fitLayout(list, k, state.format, state.gap);
    let c = r.cost + (k === state.lastLay ? 0.14 : k === state.prevLay ? 0.06 : 0) + (state.uses[k] || 0) * 0.028;
    if (k === 'seite' && (list[0].width || 0) > (list[0].height || 0)) c += 0.5;
    if (k === 'voll') c += 0.04;
    if (k === 'z2q') c += 0.1;
    if (k === 'd3h') c += 0.05;
    if (k === 'd3b' || k === 'd3c') c += 0.02;
    if (k === 'stack2' || k === 'stack3') c += 0.03;
    if (!best || c < best.c) best = { k, c, order: r.order };
  }
  if (!best) best = { k: list.length === 1 ? 'rahmen' : 'z2', order: list };
  state.prevLay = state.lastLay; state.lastLay = best.k;
  state.uses[best.k] = (state.uses[best.k] || 0) + 1;
  return newPage(best.k, best.order.map(slotOf), true);
}

function newPage(layout = 'leer', slots = [], auto = false, extra = {}) {
  const L = LAYOUTS[layout] || LAYOUTS.leer;
  const arr = Array.from({ length: L.n }, (_, i) => slots[i] || null);
  return {
    id: pageId(), layout, title: '', caption: '', background: '', auto: auto ? 1 : 0,
    slots: arr, photo_id: arr[0]?.photo_id || null, photo_id_2: arr[1]?.photo_id || null, photo_id_3: arr[2]?.photo_id || null,
    ...extra,
  };
}

/* ---------- Automatische Beschriftung ---------- */
const joinDe = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' und ' + a[a.length - 1]);
function topValues(list, key, max) {
  const m = new Map();
  for (const p of list) if (p[key]) m.set(p[key], (m.get(p[key]) || 0) + 1);
  const best = new Set([...m].sort((a, b) => b[1] - a[1]).slice(0, max).map((x) => x[0]));
  return [...m.keys()].filter((k) => best.has(k));
}
function placeOf(p) { return p.place_city || p.place_country || ''; }
function dateText(list) {
  const dates = list.map((p) => new Date(fullDate(p))).filter((d) => !Number.isNaN(d.getTime()));
  if (!dates.length) return '';
  const a = new Date(Math.min(...dates)), b = new Date(Math.max(...dates));
  if (a.toDateString() === b.toDateString()) return `${a.getDate()}. ${MONTHS[a.getMonth()]}`;
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${a.getDate()}. bis ${b.getDate()}. ${MONTHS[b.getMonth()]}`;
  return `${a.getDate()}. ${MONTHS[a.getMonth()]} bis ${b.getDate()}. ${MONTHS[b.getMonth()]}`;
}
function captionForPage(list) {
  if (!list.length) return '';
  const places = [...new Set(list.map(placeOf).filter(Boolean))];
  const date = dateText(list);
  return [date, places.length ? joinDe(places.slice(0, 3)) : ''].filter(Boolean).join(', ');
}
function captionForChapter(monthPhotos) {
  const places = [...new Set(monthPhotos.map(placeOf).filter(Boolean))];
  return places.length ? joinDe(places.slice(0, 4)) : '';
}

/* ---------- Monat auf Seiten verteilen (DP) ---------- */
function splitIntoPages(list, n) {
  const c = list.length;
  if (n <= 0) return [];
  if (n === 1) return [list];
  const ideal = c / n;
  const cost = Array.from({ length: n + 1 }, () => Array(c + 1).fill(1e9));
  const from = cost.map((row) => [...row]);
  cost[0][0] = 0;
  const day = (p) => new Date(fullDate(p)).toDateString();
  for (let k = 1; k <= n; k++) {
    for (let e = k; e <= c; e++) {
      for (let s = Math.max(k - 1, e - 6); s < e; s++) {
        const a = list.slice(s, e);
        let v = cost[k - 1][s] + (a.length - ideal) ** 2 * 0.5;
        v += (new Set(a.map(day)).size - 1) * 0.5 + (new Set(a.map(placeOf)).size - 1) * 0.5;
        if (v < cost[k][e]) { cost[k][e] = v; from[k][e] = s; }
      }
    }
  }
  const out = [];
  let e = c;
  for (let k = n; k > 0; k--) { const s = from[k][e]; if (s === undefined || s === e) return null; out.unshift(list.slice(s, e)); e = s; }
  return e === 0 ? out : null;
}

function pageCountFor(n) {
  const want = n / 2.5;
  let p = 26;
  while (p + 4 < want && p < 202) p += 8;
  return p;
}

function autoPageCaption(page) {
  const list = (page.slots || []).filter(Boolean).map((s) => s._photo).filter(Boolean);
  return captionForPage(list);
}

function buildFromUse(use, { title, subtitle, format }) {
  if (!use.length) return null;
  const state = { format, gap: 1, lastLay: '', prevLay: '' };
  const months = new Map();
  for (const p of use) {
    const k = monthNo(p);
    if (!months.has(k)) months.set(k, []);
    months.get(k).push(p);
  }
  const M = [...months.entries()].sort((a, b) => a[0] - b[0]).map(([k, l]) => ({ k, l, n: 0 }));
  const total = pageCountFor(use.length);
  for (const m of M) {
    m.min = Math.ceil((m.l.length - 1) / 6);
    m.max = Math.max(0, m.l.length - 1);
    m.n = Math.min(m.min, m.max);
  }
  let left = total - M.length - M.reduce((s, m) => s + m.n, 0);
  let guard = 0;
  while (left > 0 && guard++ < 500) {
    let b = null, s = 0;
    for (const m of M) {
      if (m.n < m.max) {
        const v = (m.l.length - 1) / Math.max(0.4, m.n);
        if (v > s) { s = v; b = m; }
      }
    }
    if (!b) break;
    b.n++; left--;
  }
  const pages = [];
  const multiYear = new Set(use.map((p) => new Date(fullDate(p)).getFullYear())).size > 1;
  for (const m of M) {
    const monthPhotos = m.l;
    // Kapitelbild: scharf und passend im Hochformat
    const score = (p) => quality(p) / (1 + 1.5 * Math.abs(Math.log((p.width / p.height) / 0.85)));
    const chapterPhoto = [...monthPhotos].sort((a, b) => score(b) - score(a))[0];
    const monIdx = m.k % 12;
    const monthTitle = MONTHS[monIdx] + (multiYear ? ' ' + Math.floor(m.k / 12) : '');
    pages.push(newPage('auftakt', [slotOf(chapterPhoto)], true, { title: monthTitle, caption: captionForChapter(monthPhotos) }));
    const rest = monthPhotos.filter((p) => p.id !== chapterPhoto.id);
    if (!rest.length || m.n <= 0) continue;
    const parts = splitIntoPages(rest, m.n) || [rest];
    for (const part of parts) {
      if (!part.length) continue;
      const pg = makeAutoPage(part, state);
      pg.auto = 1;
      pg.caption = captionForPage(part);
      pages.push(pg);
    }
  }
  while (pages.length < total || pages.length % 2 !== 0) pages.push(newPage('leer', [], false));

  // Titelbild / Cover
  const land = use.filter((p) => (p.width || 0) > (p.height || 0));
  const forCover = (land.length ? land : use).slice().sort((a, b) => quality(b) - quality(a));
  const hero = forCover[0] || use[0];
  let coverLayout = 'tvoll';
  let coverPhotos = [hero];
  if (use.length >= 12) {
    coverLayout = 'tgitter';
    const src = land.length >= 6 ? land : use;
    coverPhotos = [];
    for (let i = 0; i < 6; i++) coverPhotos.push(src[Math.floor((i + 0.5) * src.length / 6)]);
  }
  const coverSlots = coverPhotos.map(slotOf);
  const backLayout = 'ttext';
  return {
    pages,
    coverLayout,
    coverSlots,
    coverPhotoId: coverPhotos[0]?.id || null,
    backLayout,
    backSlots: [null],
    fields: {
      title: title || 'Mein Fotobuch',
      subtitle: subtitle || '',
      format,
      font: 'serif',
      background: '#f8f5ee',
      gap: 1,
      cover_layout: coverLayout,
      cover_slots: normalizeSlots({ layout: coverLayout, slots: coverSlots }, 'cover'),
      cover_photo_id: coverPhotos[0]?.id || null,
      cover_background: '',
      back_layout: backLayout,
      back_slots: normalizeSlots({ layout: backLayout, slots: [null] }, 'cover'),
      back_photo_id: null,
      back_background: '',
      back_title: title || 'Mein Fotobuch',
      back_text: '',
    },
  };
}

// Appends selected library photos to an existing book using fitted auto layouts.
export function buildAppendPages(photoIds, format = '21x28') {
  const ids = [...new Set((photoIds || []).map(String))];
  const rows = ids.map((id) => db.prepare('SELECT * FROM photos WHERE id = ?').get(id)).filter(Boolean);
  if (!rows.length) return [];
  rows.sort((a, b) => String(fullDate(a)).localeCompare(String(fullDate(b))));
  const fmt = formatOf(format);
  const state = { format: fmt.key, gap: 1, lastLay: '', prevLay: '', uses: {} };
  const pages = [];
  let i = 0;
  while (i < rows.length) {
    const left = rows.length - i;
    const size = left === 4 ? 2 : (left >= 3 ? 3 : left);
    const part = rows.slice(i, i + size); i += size;
    const pg = makeAutoPage(part, state);
    pg.auto = 1; pg.caption = captionForPage(part);
    pages.push(pg);
  }
  return pages;
}

export function buildSuggestion({ title, subtitle = '', from = null, to = null, target = 64, format = '21x28', strictRange = false }) {
  const fmt = formatOf(format);
  const all = db.prepare('SELECT * FROM photos ORDER BY COALESCE(taken_at, created_at) ASC').all();
  const fromMs = from ? Date.parse(from) : null;
  const toMs = to ? Date.parse(to + (String(to).length <= 10 ? 'T23:59:59' : '')) : null;
  const inRange = (p) => {
    const t = p.taken_at ? Date.parse(p.taken_at) : (p.created_at ? Date.parse(p.created_at) : NaN);
    if (fromMs !== null && (Number.isNaN(t) || t < fromMs)) return false;
    if (toMs !== null && (Number.isNaN(t) || t > toMs)) return false;
    return true;
  };
  let candidates = all.filter(inRange);
  if (!candidates.length) {
    if (strictRange) throw new Error('In diesem Zeitraum liegen keine Fotos.');
    candidates = [...all];
  }
  if (!candidates.length) throw new Error('Es sind noch keine Fotos vorhanden.');
  const targetN = clamp(Math.round(Number(target) || 64), 6, 600);
  const ms = candidates.map((p) => ({
    p, id: p.id, date: Date.parse(p.taken_at || p.created_at || 0) || Number(new Date(p.created_at || 0)) || 0,
    width: p.width || 4, height: p.height || 3, sharpness: p.sharpness || 0,
  })).sort((a, b) => a.date - b.date);
  const groups = chooseGroups(ms, targetN);
  const picked = [];
  const seen = new Set();
  for (const g of groups) {
    // keep the sharpest photo of each burst/day group
    const best = [...g].sort((a, b) => (quality(b) - quality(a)) || (b.width * b.height - a.width * a.height))[0];
    if (best && !seen.has(best.id)) { seen.add(best.id); picked.push(best.p); }
  }
  picked.sort((a, b) => String(fullDate(a)).localeCompare(String(fullDate(b))));
  const built = buildFromUse(picked, { title: (title || '').trim() || 'Mein Fotobuch', subtitle, format: fmt.key });
  if (!built) throw new Error('Es konnten keine Fotos ausgewählt werden.');
  return {
    ...built.fields,
    pages: built.pages,
    stats: { candidates: candidates.length, selected: picked.length, skippedSimilar: Math.max(0, candidates.length - picked.length), pages: built.pages.length },
  };
}
