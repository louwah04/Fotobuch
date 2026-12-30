// Server-side compatibility helpers on top of the shared layout module.
export * from '../shared/layouts.js';
import { pageGeometry, slotDpi, normalizeLayout, normalizeSlots } from '../shared/layouts.js';

export function slotsFor(layout, format = '21x28', gapFactor = 1, texts = {}) {
  return pageGeometry(layout, format, gapFactor, texts, 'inner').slots;
}

export function photoDpi(photo, rect, slot = null) {
  if (!photo || !photo.width || !photo.height || !rect) return 0;
  return slotDpi(photo.width, photo.height, rect, slot || {});
}

export function serializePage(row) {
  if (!row) return null;
  const layout = normalizeLayout(row.layout, 'inner');
  const slots = normalizeSlots({
    layout, slots_json: row.slots_json,
    photo_id: row.photo_id, photo_id_2: row.photo_id_2, photo_id_3: row.photo_id_3,
  }, 'inner');
  return {
    id: row.id,
    book_id: row.book_id,
    position: row.position,
    layout,
    title: row.title || '',
    body: row.body || '',
    caption: row.caption || '',
    background: row.background || '',
    auto: !!row.auto,
    slots,
    photo_id: slots[0]?.photo_id || null,
    photo_id_2: slots[1]?.photo_id || null,
    photo_id_3: slots[2]?.photo_id || null,
  };
}
