// Shared page formats, layouts and geometry for browser + server (PDF, suggestion).
// All geometry values are millimetres relative to the trimmed page (no bleed).

export const FORMATS = {
  '21x28': { key: '21x28', label: '21 × 28 cm', w: 210, h: 280, bleed: 3 },
  '21x21': { key: '21x21', label: '21 × 21 cm', w: 210, h: 210, bleed: 3 },
  '28x28': { key: '28x28', label: '28 × 28 cm', w: 280, h: 280, bleed: 3 },
};

export const FONTS = {
  serif: { label: 'Instrument Serif', css: 'var(--serif)', pdf: 'Serif', pdfItalic: 'SerifItalic' },
  sans: { label: 'Inter', css: 'var(--sans)', pdf: 'SansBold', pdfItalic: 'SansBold' },
};

export const DEFAULT_PAGE_BG = '#f8f5ee';
export const DEFAULT_COVER_BG = '#002b3c';

export const BACKGROUNDS = [
  { c: '#ffffff', n: 'Weiß' },
  { c: '#f8f5ee', n: 'Papier' },
  { c: '#f3efe6', n: 'Warm' },
  { c: '#dfe5e1', n: 'Salbei' },
  { c: '#d9e0ea', n: 'Dunst' },
  { c: '#ead9d2', n: 'Lehm' },
  { c: '#8a8d8c', n: 'Stein' },
  { c: '#2f4a45', n: 'Wald' },
  { c: '#28303f', n: 'Navy' },
  { c: '#002b3c', n: 'Tiefblau' },
  { c: '#111315', n: 'Schwarz' },
];

const grid3b = [[0, 0, 1 / 3, 0.5], [1 / 3, 0, 1 / 3, 0.5], [2 / 3, 0, 1 / 3, 0.5], [0, 0.5, 1 / 3, 0.5], [1 / 3, 0.5, 1 / 3, 0.5], [2 / 3, 0.5, 1 / 3, 0.5]];

// Layout definitions. Fractions [x, y, w, h] relative to the layout box.
// - bleed: slots extend into the 3 mm bleed and ignore page margins.
// - overlay: text is drawn over a dark gradient at the bottom of a bleed photo.
// - text: text block (title + caption) positions; titleK/capK are multiples of u = pageHeight / 210.
export const LAYOUTS = {
  /* ---------- Innenseiten ---------- */
  leer: { group: 'inner', label: 'Leer', n: 0, slots: [] },
  text: {
    group: 'inner', label: 'Nur Text', n: 0, slots: [],
    text: { x: 0.12, w: 0.76, top: 0, h: 1, align: 'center', titleK: 18, capK: 5.4 },
  },
  voll: {
    group: 'inner', label: 'Ganzes Foto', n: 1, bleed: true, slots: [[0, 0, 1, 1]],
    overlay: { titleK: 11, capK: 5 },
  },
  rahmen: { group: 'inner', label: 'Mit Rahmen', n: 1, slots: [[0, 0, 1, 1]] },
  seite: {
    group: 'inner', label: 'Foto + Text', n: 1, slots: [[0, 0, 0.56, 1]],
    text: { x: 0.6, w: 0.34, top: 0, h: 1, align: 'left', titleK: 12, capK: 5.2 },
  },
  auftakt: {
    group: 'inner', label: 'Auftakt', n: 1, bleed: true, slots: [[0.38, 0, 0.62, 1]],
    text: { x: 0.05, w: 0.29, top: 0, h: 1, align: 'left', titleK: 16, capK: 5.2 },
  },
  stack2: { group: 'inner', label: 'Zwei untereinander', n: 2, slots: [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]] },
  stack3: { group: 'inner', label: 'Drei gestapelt', n: 3, slots: [[0, 0, 1, 0.52], [0, 0.52, 0.5, 0.48], [0.5, 0.52, 0.5, 0.48]] },
  z2: { group: 'inner', label: 'Zwei nebeneinander', n: 2, slots: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]] },
  z2q: { group: 'inner', label: 'Zwei Panorama', n: 2, slots: [[0, 0.19, 0.5, 0.62], [0.5, 0.19, 0.5, 0.62]] },
  z2l: { group: 'inner', label: 'Links groß', n: 2, slots: [[0, 0, 0.63, 1], [0.63, 0, 0.37, 1]] },
  z2r: { group: 'inner', label: 'Rechts groß', n: 2, slots: [[0, 0, 0.37, 1], [0.37, 0, 0.63, 1]] },
  d3l: { group: 'inner', label: 'Drei links groß', n: 3, slots: [[0, 0, 0.42, 1], [0.42, 0, 0.58, 0.5], [0.42, 0.5, 0.58, 0.5]] },
  d3r: { group: 'inner', label: 'Drei rechts groß', n: 3, slots: [[0, 0, 0.58, 0.5], [0, 0.5, 0.58, 0.5], [0.58, 0, 0.42, 1]] },
  d3g: { group: 'inner', label: 'Drei breit links', n: 3, slots: [[0, 0, 0.67, 1], [0.67, 0, 0.33, 0.5], [0.67, 0.5, 0.33, 0.5]] },
  d3o: { group: 'inner', label: 'Drei oben groß', n: 3, slots: [[0, 0, 1, 0.58], [0, 0.58, 0.5, 0.42], [0.5, 0.58, 0.5, 0.42]] },
  d3b: { group: 'inner', label: 'Drei Band', n: 3, slots: [[0, 0.13, 0.6667, 0.74], [0.6667, 0.13, 0.3333, 0.37], [0.6667, 0.5, 0.3333, 0.37]] },
  d3c: { group: 'inner', label: 'Drei Band gespiegelt', n: 3, slots: [[0, 0.13, 0.3333, 0.37], [0, 0.5, 0.3333, 0.37], [0.3333, 0.13, 0.6667, 0.74]] },
  d3h: { group: 'inner', label: 'Drei Hochformat', n: 3, slots: [[0, 0.08, 0.3333, 0.84], [0.3333, 0.08, 0.3333, 0.84], [0.6667, 0.08, 0.3333, 0.84]] },
  v4: { group: 'inner', label: 'Vier Raster', n: 4, slots: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]] },
  v4g: { group: 'inner', label: 'Vier links groß', n: 4, slots: [[0, 0, 0.7, 1], [0.7, 0, 0.3, 0.3333], [0.7, 0.3333, 0.3, 0.3333], [0.7, 0.6667, 0.3, 0.3333]] },
  v4h: { group: 'inner', label: 'Vier Panorama', n: 4, slots: [[0, 0, 0.29, 1], [0.29, 0, 0.42, 0.5], [0.29, 0.5, 0.42, 0.5], [0.71, 0, 0.29, 1]] },
  f5: { group: 'inner', label: 'Fünf Raster', n: 5, slots: [[0, 0, 0.5, 0.56], [0.5, 0, 0.5, 0.56], [0, 0.56, 0.3333, 0.44], [0.3333, 0.56, 0.3333, 0.44], [0.6667, 0.56, 0.3333, 0.44]] },
  f5h: { group: 'inner', label: 'Fünf Hochformat', n: 5, slots: [[0, 0, 0.3, 1], [0.3, 0, 0.35, 0.5], [0.65, 0, 0.35, 0.5], [0.3, 0.5, 0.35, 0.5], [0.65, 0.5, 0.35, 0.5]] },
  s6: { group: 'inner', label: 'Sechs Raster', n: 6, slots: grid3b },

  /* ---------- Titel & Rückseite ---------- */
  tvoll: {
    group: 'cover', label: 'Ganzes Foto', n: 1, bleed: true, slots: [[0, 0, 1, 1]],
    overlay: { titleK: 20, capK: 4.8 },
  },
  tseite: {
    group: 'cover', label: 'Foto + Text', n: 1, bleed: true, slots: [[0.38, 0, 0.62, 1]],
    text: { x: 0.055, w: 0.29, top: 0, h: 1, align: 'left', titleK: 20, capK: 4.8 },
  },
  tgitter: {
    group: 'cover', label: 'Sechs Fotos', n: 6, bleed: true,
    slots: [[0, 0, 1 / 3, 0.36], [1 / 3, 0, 1 / 3, 0.36], [2 / 3, 0, 1 / 3, 0.36], [0, 0.64, 1 / 3, 0.36], [1 / 3, 0.64, 1 / 3, 0.36], [2 / 3, 0.64, 1 / 3, 0.36]],
    text: { x: 0.06, w: 0.88, top: 0.36, h: 0.28, align: 'center', titleK: 17, capK: 4.6 },
  },
  ttext: {
    group: 'cover', label: 'Nur Text', n: 0, slots: [],
    text: { x: 0.1, w: 0.8, top: 0, h: 1, align: 'center', titleK: 20, capK: 5 },
  },
};

export const INNER_LAYOUT_KEYS = Object.keys(LAYOUTS).filter((k) => LAYOUTS[k].group === 'inner');
export const COVER_LAYOUT_KEYS = Object.keys(LAYOUTS).filter((k) => LAYOUTS[k].group === 'cover');

export function formatOf(key) {
  return FORMATS[key] || FORMATS['21x28'];
}

// Legacy layout names from the first version of the app.
export const LEGACY_LAYOUT_MAP = {
  chapter: 'voll',
  photo_full: 'voll',
  photo_text: 'seite',
  two_photos: 'stack2',
  three_photos: 'stack3',
};

export function normalizeLayout(key, group = 'inner') {
  const mapped = LEGACY_LAYOUT_MAP[key] || key;
  const L = LAYOUTS[mapped];
  if (!L) return group === 'cover' ? 'ttext' : 'voll';
  if (group === 'cover' ? L.group !== 'cover' : L.group !== 'inner') return group === 'cover' ? 'ttext' : 'voll';
  return mapped;
}

export function layoutOf(key, group = 'inner') {
  return LAYOUTS[normalizeLayout(key, group)];
}

export function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

// Rough Inter line estimate for reserving caption bands consistently in browser and PDF.
export function estimateLines(text, widthMm, fontMm, maxLines = 4) {
  const str = String(text || '').replace(/\r/g, '');
  if (!str.trim()) return 0;
  const maxW = Math.max(1, widthMm);
  const charW = Math.max(0.8, fontMm * 0.5);
  let lines = 0;
  for (const para of str.split('\n')) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) { lines++; continue; }
    let cur = '';
    for (const word of words) {
      const test = cur ? cur + ' ' + word : word;
      if (cur && test.length * charW > maxW) { lines++; cur = word; } else cur = test;
    }
    if (cur) lines++;
  }
  return Math.min(maxLines, Math.max(1, lines));
}

function bleedRect(r, w, h, b) {
  let x = r.x, y = r.y, rw = r.w, rh = r.h;
  const touchesL = r.x <= 0.01, touchesT = r.y <= 0.01, touchesR = r.x + r.w >= w - 0.01, touchesB = r.y + r.h >= h - 0.01;
  if (touchesL) { x -= b; rw += b; }
  if (touchesT) { y -= b; rh += b; }
  if (touchesR) rw = (w + b) - x;
  if (touchesB) rh = (h + b) - y;
  return { x, y, w: rw, h: rh };
}

// Returns full page geometry for a layout in mm (trim coordinates, origin top-left).
// texts: { title, caption }
export function pageGeometry(layoutKey, formatKey, gapFactor = 1, texts = {}, group = 'inner') {
  const L = layoutOf(layoutKey, group);
  const F = formatOf(formatKey);
  const w = F.w, h = F.h, b = F.bleed || 3, u = h / 210;
  const gapF = clamp(Number.isFinite(+gapFactor) ? +gapFactor : 1, 0, 2.5);
  const m = 11 * u;
  const gap = (L.bleed ? 1.6 : 3.4) * u * gapF;
  const title = String(texts.title || '');
  const caption = String(texts.caption || '');
  const hasTitle = !!title.trim();
  const hasCaption = !!caption.trim();

  const standard = !L.bleed && !L.text && !L.overlay && L.n > 0;
  const capFont = 5 * u;
  const capLineH = 6.4 * u;
  const Wcontent = w - 2 * m;
  const capLines = standard && hasCaption ? estimateLines(caption, Wcontent, capFont, 4) : 0;
  const titleSpace = standard && hasTitle ? 15 * u : 0;
  const capSpace = capLines ? capLines * capLineH + 2 * u : 0;

  let slots = [], bleedSlots = [];
  if (L.bleed) {
    slots = L.slots.map(([x, y, sw, sh]) => {
      const l = x <= 0 ? 0 : x * w + gap / 2;
      const t = y <= 0 ? 0 : y * h + gap / 2;
      const r = x + sw >= 0.999 ? w : (x + sw) * w - gap / 2;
      const d = y + sh >= 0.999 ? h : (y + sh) * h - gap / 2;
      return { x: l, y: t, w: r - l, h: d - t };
    });
    bleedSlots = slots.map((r) => bleedRect(r, w, h, b));
  } else {
    const top = m + titleSpace;
    const bot = m + capSpace;
    const W = w - 2 * m;
    const H = h - top - bot;
    slots = L.slots.map(([x, y, sw, sh]) => ({
      x: m + x * (W + gap),
      y: top + y * (H + gap),
      w: sw * (W + gap) - gap,
      h: sh * (H + gap) - gap,
    }));
    bleedSlots = slots;
  }

  let titleBand = null, captionBand = null, textBox = null, overlay = null;
  if (standard) {
    if (titleSpace) titleBand = { x: m, y: m, w: Wcontent, h: titleSpace - 2 * u, fontMm: 9.5 * u };
    if (capSpace) captionBand = { x: m, y: h - m - capLines * capLineH - 1 * u, w: Wcontent, h: capLines * capLineH, fontMm: capFont, lineHeightMm: capLineH };
  }
  if (L.text) {
    textBox = {
      x: L.text.x * w, y: (L.text.top ?? 0) * h, w: L.text.w * w, h: (L.text.h ?? 1) * h,
      align: L.text.align || 'left', titleMm: L.text.titleK * u, captionMm: L.text.capK * u,
    };
  }
  if (L.overlay) {
    overlay = { titleMm: L.overlay.titleK * u, captionMm: L.overlay.capK * u, lineHeightCaption: L.overlay.capK * 1.35 * u };
  }
  return {
    layout: L, format: F, w, h, bleed: b, u, margin: m, gap,
    slots, bleedSlots,
    titleBand, captionBand, textBox, overlay,
    capLines, hasTitle, hasCaption,
  };
}

// Crop positioning shared by the browser preview and the PDF drawing code.
// Returns scale/offset in the slot's own coordinate system: image pixels -> slot pixels.
export function slotImageBox(photoW, photoH, slotW, slotH, slot = {}) {
  const pw = Math.max(1, photoW || 1), ph = Math.max(1, photoH || 1);
  const zoom = clamp(Number(slot.z) || 1, 1, 4);
  const whole = !!slot.whole;
  const sx = (whole ? Math.min : Math.max)(slotW / pw, slotH / ph) * (whole ? 1 : zoom);
  const dw = pw * sx, dh = ph * sx;
  const x = whole ? 0.5 : clamp(Number.isFinite(+slot.x) ? +slot.x : 0.5, 0, 1);
  const y = whole ? 0.5 : clamp(Number.isFinite(+slot.y) ? +slot.y : 0.45, 0, 1);
  return { dw, dh, left: (slotW - dw) * x, top: (slotH - dh) * y, x, y, zoom, whole, sx };
}

export function slotDpi(photoW, photoH, rectMM, slot = {}) {
  if (!photoW || !photoH || !rectMM) return 0;
  const box = slotImageBox(photoW, photoH, rectMM.w, rectMM.h, slot);
  if (!box.dw || !box.dh) return 0;
  // box.dw/box.dh are the displayed image size in mm; DPI = pixels per inch of that size.
  return Math.min(photoW * 25.4 / box.dw, photoH * 25.4 / box.dh);
}

export function normalizeSlots(page, group = 'inner') {
  const layoutKey = normalizeLayout(page?.layout, group);
  const L = LAYOUTS[layoutKey];
  let src = [], hasRich = false;
  if (Array.isArray(page?.slots)) { src = page.slots; hasRich = true; }
  else if (typeof page?.slots_json === 'string' && page.slots_json.trim()) {
    try { const parsed = JSON.parse(page.slots_json); if (Array.isArray(parsed)) { src = parsed; hasRich = true; } } catch {}
  }
  const legacyIds = [page?.photo_id, page?.photo_id_2, page?.photo_id_3];
  return Array.from({ length: L.n }, (_, i) => {
    const raw = src[i] || null;
    let s = null;
    if (raw && typeof raw === 'object') s = raw;
    else if (typeof raw === 'string') s = { photo_id: raw };
    else if (!hasRich && legacyIds[i]) s = { photo_id: legacyIds[i] };
    if (!s) return null;
    const pid = s.photo_id || s.p || null;
    if (!pid) return null;
    return {
      photo_id: pid,
      z: clamp(Number.isFinite(+s.z) ? +s.z : 1, 1, 4),
      x: clamp(Number.isFinite(+s.x) ? +s.x : 0.5, 0, 1),
      y: clamp(Number.isFinite(+s.y) ? +s.y : 0.45, 0, 1),
      whole: !!s.whole,
    };
  });
}

export function serializeSlots(slots) {
  return JSON.stringify((slots || []).map((s) => s && s.photo_id ? {
    photo_id: s.photo_id, z: clamp(Number(s.z) || 1, 1, 4), x: clamp(Number.isFinite(+s.x) ? +s.x : 0.5, 0, 1), y: clamp(Number.isFinite(+s.y) ? +s.y : 0.45, 0, 1), whole: !!s.whole,
  } : null));
}
