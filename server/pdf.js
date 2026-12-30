import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatOf, normalizeLayout, normalizeSlots, pageGeometry, slotImageBox, estimateLines, clamp,
  FONTS, DEFAULT_PAGE_BG, DEFAULT_COVER_BG,
} from '../shared/layouts.js';
import { serializePage } from './layout.js';
import { photoFile } from './db.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const MM = 72 / 25.4;
const FONT_SERIF = path.join(dir, 'fonts', 'InstrumentSerif-Regular.ttf');
const FONT_SERIF_ITALIC = path.join(dir, 'fonts', 'InstrumentSerif-Italic.ttf');

function setupDoc(title) {
  const doc = new PDFDocument({ autoFirstPage: false, compress: true, info: { Title: title, Author: 'Fotobuch', Creator: 'Fotobuch' } });
  doc.registerFont('Serif', FONT_SERIF);
  doc.registerFont('SerifItalic', FONT_SERIF_ITALIC);
  doc.registerFont('Sans', 'Helvetica');
  doc.registerFont('SansBold', 'Helvetica-Bold');
  return doc;
}
function collect(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}
function addPage(doc, F, b) {
  doc.addPage({ size: [(F.w + 2 * b) * MM, (F.h + 2 * b) * MM], margin: 0 });
}
function hexLum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  return (((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) / 255;
}
function inkFor(bg) { return hexLum(bg) > 0.55 ? '#17212b' : '#f8f5ee'; }
function titleFonts(book) {
  if ((book.font || 'serif') === 'sans') return { reg: 'SansBold', it: 'SansBold' };
  return { reg: 'Serif', it: 'SerifItalic' };
}
function photoPath(p) { return p ? photoFile(p, 'render') : null; }

/* ---------- text helpers (manual wrapping for consistent layout) ---------- */
function wrapMixed(doc, text, sizePt, maxWidthPt, regFont, itFont, italicLast) {
  const str = String(text || '').replace(/\r/g, '');
  if (!str.trim()) return [];
  const lines = [];
  for (const para of str.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push([]); continue; }
    let cur = [], curW = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const isLastWord = i === words.length - 1;
      const font = italicLast && itFont !== regFont && isLastWord ? itFont : regFont;
      doc.font(font).fontSize(sizePt);
      const ww = doc.widthOfString(w);
      doc.font(regFont).fontSize(sizePt);
      const sw = curW > 0 ? doc.widthOfString(' ') : 0;
      if (cur.length && curW + sw + ww > maxWidthPt) {
        lines.push(cur); cur = []; curW = 0;
      }
      doc.font(regFont).fontSize(sizePt);
      const sp = cur.length ? doc.widthOfString(' ') : 0;
      cur.push({ text: w, font, width: ww, space: sp });
      curW += sp + ww;
    }
    if (cur.length) lines.push(cur);
  }
  return lines;
}
function lineWidth(line) { return line.reduce((s, seg) => s + (seg.space || 0) + seg.width, 0); }
function shrinkTitleSize(doc, text, sizePt, maxWidthPt, reg, it, italicLast, minFactor = 0.55) {
  let size = sizePt;
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const min = sizePt * minFactor;
  while (size > min) {
    let widest = 0;
    for (let i = 0; i < words.length; i++) {
      const font = italicLast && it !== reg && i === words.length - 1 ? it : reg;
      doc.font(font).fontSize(size);
      widest = Math.max(widest, doc.widthOfString(words[i]));
    }
    if (widest <= maxWidthPt) break;
    size -= Math.max(0.5, sizePt * 0.025);
  }
  return Math.max(size, min);
}
function drawMixedLines(doc, lines, xPt, yTopPt, sizePt, lineHeightPt, align, maxWidthPt, fill, opacity = 1) {
  doc.fillColor(fill).fillOpacity(opacity);
  lines.forEach((line, idx) => {
    const w = lineWidth(line);
    let cx = xPt;
    if (align === 'center') cx = xPt + (maxWidthPt - w) / 2;
    else if (align === 'right') cx = xPt + maxWidthPt - w;
    const y = yTopPt + idx * lineHeightPt;
    let first = true;
    for (const seg of line) {
      const sx = cx + (first ? 0 : seg.space);
      doc.font(seg.font).fontSize(sizePt).fillColor(fill).fillOpacity(opacity);
      doc.text(seg.text, sx, y, { lineBreak: false });
      cx = sx + seg.width;
      first = false;
    }
  });
  doc.fillOpacity(1);
}
function wrapSimple(doc, text, font, sizePt, maxWidthPt) {
  const str = String(text || '').replace(/\r/g, '');
  if (!str.trim()) return [];
  doc.font(font).fontSize(sizePt);
  const lines = [];
  for (const para of str.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push(''); continue; }
    let cur = '';
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w;
      if (cur && doc.widthOfString(test) > maxWidthPt) { lines.push(cur); cur = w; } else cur = test;
    }
    if (cur) lines.push(cur);
  }
  return lines;
}
function ellipsizeLine(doc, line, font, sizePt, maxWidthPt) {
  doc.font(font).fontSize(sizePt);
  if (doc.widthOfString(line) <= maxWidthPt) return line;
  let s = line;
  while (s.length > 1 && doc.widthOfString(s + '…') > maxWidthPt) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}
function drawSimpleLines(doc, lines, xPt, yTopPt, font, sizePt, lineHeightPt, align, maxWidthPt, fill, opacity = 1) {
  doc.font(font).fontSize(sizePt).fillColor(fill).fillOpacity(opacity);
  lines.forEach((line, i) => {
    if (!line) return;
    const w = doc.widthOfString(line);
    let cx = xPt;
    if (align === 'center') cx = xPt + (maxWidthPt - w) / 2;
    else if (align === 'right') cx = xPt + maxWidthPt - w;
    doc.font(font).fontSize(sizePt).fillColor(fill).fillOpacity(opacity);
    doc.text(line, cx, yTopPt + i * lineHeightPt, { lineBreak: false });
  });
  doc.fillOpacity(1);
}
function ellipsizeToWidth(doc, text, font, sizePt, maxWidthPt) {
  doc.font(font).fontSize(sizePt);
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  if (doc.widthOfString(s) <= maxWidthPt) return s;
  while (s.length > 1 && doc.widthOfString(s + '…') > maxWidthPt) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}

/* ---------- image drawing with crop/zoom/whole ---------- */
function drawImageSlot(doc, photo, slot, rectPt) {
  const file = photoPath(photo);
  if (!file) return;
  // rectPt.x/y are PDF coordinates of the extended slot rect; convert to mm for shared box math.
  const rwMm = rectPt.w / MM, rhMm = rectPt.h / MM;
  const box = slotImageBox(photo.width || 1, photo.height || 1, rwMm, rhMm, slot);
  doc.save();
  doc.rect(rectPt.x, rectPt.y, rectPt.w, rectPt.h).clip();
  doc.image(file, rectPt.x + box.left * MM, rectPt.y + box.top * MM, { width: box.dw * MM, height: box.dh * MM });
  doc.restore();
}

/* ---------- page renderer ---------- */
function renderPage(doc, rawPage, book, photos, group = 'inner') {
  const F = formatOf(book.format);
  const b = F.bleed || 3;
  addPage(doc, F, b);
  const isCover = group === 'cover';
  const page = isCover ? rawPage : (rawPage.slots ? rawPage : serializePage(rawPage));
  const layoutKey = normalizeLayout(page.layout, group);
  const slots = isCover
    ? normalizeSlots({ layout: layoutKey, slots: page.slots }, 'cover')
    : normalizeSlots({ layout: layoutKey, slots: page.slots, photo_id: page.photo_id, photo_id_2: page.photo_id_2, photo_id_3: page.photo_id_3 }, 'inner');
  const title = String(page.title || '').trim();
  const caption = String(page.caption || '').trim();
  const geom = pageGeometry(layoutKey, book.format, book.gap, { title, caption }, group);
  const bg = String(page.background || '').trim() || (isCover ? DEFAULT_COVER_BG : (book.background || DEFAULT_PAGE_BG));
  const pageW = (F.w + 2 * b) * MM, pageH = (F.h + 2 * b) * MM;
  doc.rect(0, 0, pageW, pageH).fill(bg);

  // Slots
  const rects = geom.bleedSlots;
  for (let i = 0; i < geom.slots.length; i++) {
    const s = slots[i];
    if (!s) continue;
    const photo = photos.get(s.photo_id);
    if (!photo) continue;
    const r = rects[i];
    const rectPt = { x: (b + r.x) * MM, y: (b + r.y) * MM, w: r.w * MM, h: r.h * MM };
    drawImageSlot(doc, photo, s, rectPt);
  }

  const X = (mm) => (b + mm) * MM;
  const Y = (mm) => (b + mm) * MM;
  const ink = inkFor(bg);
  const tf = titleFonts(book);
  const italicLast = isCover && tf.it !== tf.reg;

  if (geom.overlay) {
    if (!title && !caption) return;
    const m = geom.margin;
    const maxWmm = F.w - 2 * m;
    let titleSize = geom.overlay.titleMm * MM;
    const capSize = geom.overlay.captionMm * MM;
    const capLineH = geom.overlay.lineHeightCaption * MM;
    titleSize = shrinkTitleSize(doc, title, titleSize, maxWmm * MM, tf.reg, tf.it, italicLast);
    const tl = wrapMixed(doc, title, titleSize, maxWmm * MM, tf.reg, tf.it, italicLast);
    let cl = wrapSimple(doc, caption, 'Sans', capSize, maxWmm * MM);
    if (cl.length > 4) { cl = cl.slice(0, 4); cl[3] = ellipsizeLine(doc, cl[3], 'Sans', capSize, maxWmm * MM); }
    const titleLH = titleSize * 1.04;
    const gap = tl.length && cl.length ? 2.2 * MM : 0;
    const totalH = tl.length * titleLH + gap + cl.length * capLineH;
    const bottom = Y(F.h - m);
    const topY = bottom - totalH;
    // bottom-up dark gradient across the full page width
    const gradTop = Math.max(0, topY - 16 * MM);
    const steps = 28;
    for (let k = 0; k < steps; k++) {
      const t = k / (steps - 1);
      const y0 = gradTop + (pageH - gradTop) * (k / steps);
      const hStep = (pageH - gradTop) / steps + 0.6;
      doc.save().rect(0, y0, pageW, hStep).fillOpacity(0.02 + 0.7 * t * t).fill('#001018').restore();
    }
    let yy = topY;
    if (tl.length) { drawMixedLines(doc, tl, X(m), yy, titleSize, titleLH, 'left', maxWmm * MM, '#ffffff'); yy += tl.length * titleLH + gap; }
    if (cl.length) drawSimpleLines(doc, cl, X(m), yy, 'Sans', capSize, capLineH, 'left', maxWmm * MM, '#ffffff', 0.88);
    return;
  }

  if (geom.textBox) {
    if (!title && !caption) return;
    const T = geom.textBox;
    const boxX = X(T.x), boxY = Y(T.y), boxW = T.w * MM, boxH = T.h * MM;
    const align = T.align || 'left';
    let tSize = T.titleMm * MM, cSize = T.captionMm * MM;
    const cLHFactor = 1.42, tLHFactor = 1.04;
    const gapBase = 3.6 * geom.u * MM;
    let tl = [], cl = [], tLH = 0, cLH = 0, total = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      tSize = shrinkTitleSize(doc, title, tSize, boxW, tf.reg, tf.it, italicLast);
      tl = wrapMixed(doc, title, tSize, boxW, tf.reg, tf.it, italicLast);
      cl = wrapSimple(doc, caption, 'Sans', cSize, boxW);
      tLH = tSize * tLHFactor; cLH = cSize * cLHFactor;
      const gap = tl.length && cl.length ? gapBase * (cSize / Math.max(1, T.captionMm * MM)) : 0;
      total = tl.length * tLH + gap + cl.length * cLH;
      if (total <= boxH || (tSize <= T.titleMm * MM * 0.5 && cSize <= T.captionMm * MM * 0.55)) break;
      tSize *= 0.92; cSize *= 0.92;
    }
    // Clip overflowing very long text to its box.
    doc.save();
    doc.rect(boxX - 1, boxY, boxW + 2, boxH).clip();
    let yy = boxY + Math.max(0, (boxH - total) / 2);
    if (tl.length) { drawMixedLines(doc, tl, boxX, yy, tSize, tLH, align, boxW, ink); yy += tl.length * tLH; }
    if (cl.length) {
      const gap = tl.length ? gapBase * (cSize / Math.max(1, T.captionMm * MM)) : 0;
      yy += gap;
      drawSimpleLines(doc, cl, boxX, yy, 'Sans', cSize, cLH, align, boxW, ink, 0.78);
    }
    doc.restore();
    return;
  }

  // Standard non-bleed layouts: title at top, caption at bottom.
  if (geom.titleBand && title) {
    const tb = geom.titleBand;
    const size = tb.fontMm * MM;
    const txt = ellipsizeToWidth(doc, title, tf.reg, size, tb.w * MM);
    doc.font(tf.reg).fontSize(size).fillColor(ink);
    doc.text(txt, X(tb.x), Y(tb.y) - size * 0.08, { width: tb.w * MM, lineBreak: false });
  }
  if (geom.captionBand && caption) {
    const cb = geom.captionBand;
    const size = cb.fontMm * MM;
    const lineH = cb.lineHeightMm * MM;
    let lines = wrapSimple(doc, caption, 'Sans', size, cb.w * MM);
    if (lines.length > geom.capLines) {
      lines = lines.slice(0, geom.capLines);
      lines[geom.capLines - 1] = ellipsizeLine(doc, lines[geom.capLines - 1], 'Sans', size, cb.w * MM);
    }
    // bottom-align inside the band
    const usedH = lines.length * lineH;
    const yTop = Y(cb.y) + Math.max(0, cb.h * MM - usedH);
    drawSimpleLines(doc, lines, X(cb.x), yTop, 'Sans', size, lineH, 'left', cb.w * MM, ink, 0.8);
  }
}

export async function buildInsidePdf(book, pages, photos) {
  const F = formatOf(book.format);
  const doc = setupDoc((book.title || 'Fotobuch') + ' – Innenseiten');
  for (const p of pages) renderPage(doc, p, book, photos, 'inner');
  if (!pages.length) addPage(doc, F, F.bleed || 3);
  return collect(doc);
}

export async function buildCoverPdf(book, photos, author = '') {
  const doc = setupDoc((book.title || 'Fotobuch') + ' – Umschlag');
  const coverLayout = normalizeLayout(book.cover_layout || 'tvoll', 'cover');
  const coverSlots = normalizeSlots({ layout: coverLayout, slots_json: book.cover_slots_json, photo_id: book.cover_photo_id }, 'cover');
  renderPage(doc, {
    layout: coverLayout, title: book.title || '', caption: book.subtitle || '',
    slots: coverSlots, background: book.cover_background || '',
  }, book, photos, 'cover');
  const backLayout = normalizeLayout(book.back_layout || 'ttext', 'cover');
  const backSlots = normalizeSlots({ layout: backLayout, slots_json: book.back_slots_json, photo_id: book.back_photo_id }, 'cover');
  renderPage(doc, {
    layout: backLayout, title: book.back_title || book.title || '', caption: book.back_text || '',
    slots: backSlots, background: book.back_background || '',
  }, book, photos, 'cover');
  return collect(doc);
}
