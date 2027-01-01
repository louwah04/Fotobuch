/* Fotobuch – Frontend (Vanilla JS, keine Build-Abhängigkeiten) */
import {
  FORMATS, FONTS, BACKGROUNDS, LAYOUTS, INNER_LAYOUT_KEYS, COVER_LAYOUT_KEYS,
  formatOf, normalizeLayout, normalizeSlots, serializeSlots, pageGeometry, slotImageBox, slotDpi,
  estimateLines, clamp as clampV, DEFAULT_PAGE_BG, DEFAULT_COVER_BG,
} from './shared/layouts.js';
const BASE = (typeof window !== 'undefined' && window.__BASE__) || '';
'use strict';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

/* ---------- UI state persistence (survives accidental reload in the same tab) ---------- */
const UI_KEY = 'fotobuch.ui.v1';
function readUI() { try { const v = JSON.parse(sessionStorage.getItem(UI_KEY) || 'null'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
function writeUI(patch) {
  try {
    const cur = readUI();
    for (const [k, v] of Object.entries(patch || {})) {
      if (v === undefined || v === null) delete cur[k]; else cur[k] = v;
    }
    sessionStorage.setItem(UI_KEY, JSON.stringify(cur));
  } catch {}
}
function clearUIKeys(...keys) {
  try {
    const cur = readUI(); let changed = false;
    for (const k of keys) if (k in cur) { delete cur[k]; changed = true; }
    if (changed) sessionStorage.setItem(UI_KEY, JSON.stringify(cur));
  } catch {}
}
function clearUI() { try { sessionStorage.removeItem(UI_KEY); } catch {} }
const initialUI = readUI();

const state = {
  user: null,
  view: 'home',
  param: null,
  photos: null,
  books: null,
  home: null,
  map: null,
  mapPlaces: [],
  timeline: null,
  editor: null,
  editorPhotos: [],
  reader: null,
  photoNoPlace: false,
  photoLastUpload: false,
  photoSort: 'date',
  lastUploadBatch: null,
  photoVisible: null,
  photoSel: new Set(Array.isArray(initialUI.photoSel) ? initialUI.photoSel.filter((x) => typeof x === 'string') : []),
};

/* ---------- API ---------- */
const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function api(path, opts = {}) {
  const method = opts.method || (opts.body ? 'POST' : 'GET');
  const headers = { ...(opts.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') headers['X-Fotobuch'] = '1';
  let body = opts.body;
  if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const maxRetries = Math.max(0, Math.min(5, Number(opts.retries) || 0));
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetch(BASE + path, { method, headers, body, credentials: 'same-origin' });
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json() : await res.text();
      if (res.status === 401 && !opts.noAuthRedirect) {
        showLogin();
        const err = new Error('unauthorized'); err.status = 401; err.nonRetryable = true; throw err;
      }
      if (!res.ok) {
        const err = new Error(data?.error || (res.status === 404 ? 'Zu viele Fehlversuche. Bitte später erneut versuchen.' : 'Fehler'));
        err.status = res.status;
        const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
        if (retryable && attempt < maxRetries) {
          attempt++;
          try { opts.onRetry?.(attempt, maxRetries, err); } catch {}
          await waitMs(1200 * attempt);
          continue;
        }
        throw err;
      }
      return data;
    } catch (err) {
      if (!err?.status && !err?.nonRetryable && attempt < maxRetries) {
        attempt++;
        try { opts.onRetry?.(attempt, maxRetries, err); } catch {}
        await waitMs(1200 * attempt);
        continue;
      }
      throw err;
    }
  }
}

/* ---------- Helpers ---------- */
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 3800);
}
function parseDate(iso) {
  if (!iso) return null;
  const d = new Date(String(iso).length <= 10 ? iso + 'T00:00:00' : iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
function fmtDate(iso, short = false) {
  const d = parseDate(iso); if (!d) return 'Ohne Datum';
  return `${d.getDate()}. ${short ? MONTHS_SHORT[d.getMonth()] : MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
function fmtDateTime(iso) {
  const d = parseDate(iso); if (!d) return '';
  return `${d.getDate()}. ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function fmtBytes(n) {
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function photoSrc(p, kind = 'thumb') { return p ? `${BASE}/api/photos/${p.id}/file?kind=${kind}` : ''; }
function photoById(id) { return (state.photos || []).find((p) => p.id === id) || (state.editorPhotos || []).find((p) => p.id === id) || null; }
function bookTitleHtml(title) {
  const words = String(title || 'Ohne Titel').trim().split(/\s+/);
  if (words.length < 2) return esc(words[0] || 'Ohne Titel');
  const last = words.pop();
  return esc(words.join(' ')) + '<br><em>' + esc(last) + '</em>';
}
function statusOf(book) {
  const map = { draft: ['Entwurf', ''], in_progress: ['In Arbeit', 'warn'], ready: ['Druckbereit', 'ok'], printed: ['Gedruckt', 'ok'] };
  return map[book.status] || map.draft;
}
function greeting() {
  const h = new Date().getHours();
  if (h < 5) return 'Gute Nacht'; if (h < 11) return 'Guten Morgen'; if (h < 18) return 'Guten Tag'; return 'Guten Abend';
}
function todayLine() {
  const d = new Date();
  const days = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  return `${days[d.getDay()]}, ${d.getDate()}. ${MONTHS[d.getMonth()]}`;
}
const initials = (name) => String(name || '').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/* ---------- Auth / Boot ---------- */
function showPasswordSetup() {
  document.querySelector('#pw-setup')?.remove();
  const el = document.createElement('div'); el.className = 'pw-setup'; el.id = 'pw-setup';
  el.innerHTML = `<div class="pw-card"><h1 class="display">Neues Passwort setzen</h1>
    <p class="lede">Bitte setze einmalig ein neues, sicheres Passwort für dein Konto.</p>
    <form class="form-grid" id="pw-form" autocomplete="on">
      <div class="form-field"><label for="pw-new">Neues Passwort</label><div class="pw-wrap"><input class="input" id="pw-new" type="password" autocomplete="new-password" required minlength="12"><button class="pw-toggle" type="button" data-pw-toggle aria-label="Passwort anzeigen" aria-pressed="false"><svg class="eye-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="12" r="2.7" fill="none" stroke="currentColor" stroke-width="1.5"/></svg><svg class="eye-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="12" r="2.7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button></div></div>
      <div class="form-field"><label for="pw-new2">Passwort wiederholen</label><div class="pw-wrap"><input class="input" id="pw-new2" type="password" autocomplete="new-password" required minlength="12"><button class="pw-toggle" type="button" data-pw-toggle aria-label="Passwort anzeigen" aria-pressed="false"><svg class="eye-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="12" r="2.7" fill="none" stroke="currentColor" stroke-width="1.5"/></svg><svg class="eye-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="12" r="2.7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button></div></div>
      <p class="fine">Mindestens 12 Zeichen mit Groß- und Kleinbuchstaben, Zahl und Sonderzeichen.</p>
      <p class="pw-error" id="pw-error" hidden></p>
      <button class="btn btn-dark" type="submit"><span>Passwort speichern</span><span class="arr">→</span></button>
    </form></div>`;
  document.body.appendChild(el);
  setTimeout(() => $('#pw-new')?.focus(), 50);
  $('#pw-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#pw-error', el); err.hidden = true;
    const p1 = $('#pw-new', el).value, p2 = $('#pw-new2', el).value;
    const ok = p1.length >= 12 && /[a-z]/.test(p1) && /[A-Z]/.test(p1) && /\d/.test(p1) && /[^A-Za-z0-9]/.test(p1);
    if (!ok) { err.textContent = 'Mindestens 12 Zeichen mit Groß- und Kleinbuchstaben, Zahl und Sonderzeichen.'; err.hidden = false; return; }
    if (p1 !== p2) { err.textContent = 'Die Passwörter stimmen nicht überein.'; err.hidden = false; return; }
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      await api('/api/auth/set-password', { method: 'POST', body: { password: p1 } });
      if (state.user) state.user.must_change_password = false;
      el.innerHTML = `<div class="pw-card"><h1 class="display">Passwort gespeichert</h1><p class="lede">Das neue Passwort ist gespeichert. Die Anmeldung wird neu geladen.</p></div>`;
      setTimeout(() => location.reload(), 1200);
    } catch (e2) { btn.disabled = false; err.textContent = e2.message || 'Passwort konnte nicht gespeichert werden.'; err.hidden = false; }
  });
}
function setPasswordVisibility(input, show) {
  if (!input) return;
  input.type = show ? 'text' : 'password';
  const btn = input.closest('.pw-wrap')?.querySelector('[data-pw-toggle]');
  if (btn) {
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', show ? 'Passwort verbergen' : 'Passwort anzeigen');
  }
}
async function boot() {
  try {
    const me = await api('/api/auth/me', { noAuthRedirect: true });
    if (me.user) {
      state.user = me.user;
      if (me.user.must_change_password) { $('#login-screen').classList.add('hidden'); $('#app').classList.add('hidden'); showPasswordSetup(); return; }
      const pendingUI = readUI();
      await showApp(); await initialRoute();
      await restoreUI(pendingUI);
    } else showLogin();
  } catch { showLogin(); }
}
function showLogin() {
  state.user = null;
  closeReader(); closeOverlays();
  clearUI();
  state.photoSel = new Set();
  document.querySelector('#pw-setup')?.remove();
  $('#app').classList.add('hidden');
  $('#login-screen').classList.remove('hidden');
  $('#login-error').hidden = true;
  const u = $('#login-user'); if (u) { u.value = ''; const lp = $('#login-pass'); if (lp) { lp.value = ''; setPasswordVisibility(lp, false); } setTimeout(() => u.focus(), 50); }
  if (state.map) { try { state.map.remove(); } catch {} state.map = null; }
}
async function showApp() {
  $('#login-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#user-name').textContent = state.user.display_name;
  $('#user-avatar').textContent = initials(state.user.display_name);
  syncNav();
  void loadCountriesGeo().catch(() => {});
}
async function initialRoute() {
  const raw = location.hash.replace(/^#/, '');
  const [view, param] = raw.split('/');
  if (view === 'editor' && param) return navigate('editor', decodeURIComponent(param), false);
  if (view === 'print' && param) return navigate('print', decodeURIComponent(param), false);
  if (['home', 'photos', 'map', 'timeline', 'books'].includes(view)) return navigate(view, null, false);
  return navigate('home', null, false);
}
async function restoreUI(ui = readUI()) {
  if (!ui || typeof ui !== 'object') return;
  try {
    if (ui.nc) {
      await openNextcloudModal({ current: ui.nc.current, selected: Array.isArray(ui.nc.selected) ? ui.nc.selected : [] });
    } else if (ui.newBook) {
      await openNewBook(ui.newBook);
    } else if (ui.addAlbum?.ids?.length) {
      state.photoSel = new Set(ui.addAlbum.ids);
      await openAddToAlbumModal();
    } else if (ui.bulkPlace?.ids?.length) {
      state.photoSel = new Set(ui.bulkPlace.ids);
      await openBulkPlaceModal();
    } else if (ui.rebuild?.bookId && state.view === 'editor' && state.editor?.book?.id === ui.rebuild.bookId) {
      await openRebuildModal(ui.rebuild);
    } else if (ui.upload || ui.place?.ids?.length) {
      await openUploadModal(null, { restore: true, interrupted: !!ui.upload?.active });
      if (ui.place?.ids?.length) {
        // Only restore the place prompt for photos that still exist and still lack a place.
        let photos = state.photos || [];
        if (!photos.length) { try { photos = await loadPhotos(true); } catch {} }
        const byId = new Map([...photos, ...(state.editorPhotos || [])].map((p) => [p.id, p]));
        const stillMissing = ui.place.ids.map((id) => byId.get(id)).filter((p) => p && isMissingPlace(p));
        if (stillMissing.length) showMissingPlacePrompt(null, stillMissing, ui.place.folderHint || '');
        else clearUIKeys('place');
      }
    }
    if (ui.lightbox?.id && !state.lightbox) {
      const id = ui.lightbox.id;
      try { if (!photoById(id)) await loadPhotos(true); } catch {}
      if (findPhotoAny(id)) openLightbox(id); else clearUIKeys('lightbox');
    }
    if (ui.reader?.bookId && state.view === 'editor' && editorState()?.book?.id === ui.reader.bookId && !state.reader) {
      openReader(Number(ui.reader.pos) || 0);
    }
  } catch (err) { console.warn('[ui-restore]', err); }
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
  try {
    const r = await api('/api/auth/login', { method: 'POST', body: { username: $('#login-user').value, password: $('#login-pass').value }, noAuthRedirect: true });
    state.user = r.user; state.photos = null; state.books = null; state.home = null;
    if (r.user.must_change_password) { $('#login-screen').classList.add('hidden'); showPasswordSetup(); return; }
    await showApp(); await navigate('home');
  } catch (err) {
    const el = $('#login-error'); el.textContent = err.message || 'Anmeldung fehlgeschlagen.'; el.hidden = false;
  } finally { btn.disabled = false; }
});
$('#logout-btn').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  state.photos = null; state.books = null; state.home = null;
  showLogin();
});

/* ---------- Navigation ---------- */
function syncNav() {
  const activeMap = { home: 'home', photos: 'photos', map: 'map', timeline: 'timeline', books: 'books', editor: 'books', print: 'books' };
  const active = activeMap[state.view];
  $$('.topnav [data-view], .mobile-menu [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === active));
  $$('.topbar.menu-open').forEach((t) => t.classList.remove('menu-open'));
}
async function navigate(view, param = null, setHash = true) {
  if (state.view === 'editor' && view !== 'editor' && state.editor?.dirty) { try { await saveEditor(); } catch {} }
  closeReader(); closeOverlays();
  state.view = view; state.param = param;
  syncNav();
  if (setHash) { try { history.replaceState(null, '', '#' + view + (param ? '/' + encodeURIComponent(param) : '')); } catch {} }
  window.scrollTo(0, 0);
  try {
    if (view === 'home') await viewHome();
    else if (view === 'photos') await viewPhotos();
    else if (view === 'map') await viewMap();
    else if (view === 'timeline') await viewTimeline();
    else if (view === 'books') await viewBooks();
    else if (view === 'editor') await viewEditor(param);
    else if (view === 'print') await viewPrint(param);
  } catch (err) {
    if (err.message !== 'unauthorized') { console.error(err); renderError(err.message); }
  }
}
function renderError(msg) {
  destroyMap();
  $('#view').innerHTML = `<div class="page"><div class="empty-state"><h2>Das hat nicht geklappt.</h2><p>${esc(msg || 'Unbekannter Fehler.')}</p><button class="btn btn-dark" data-view="home">Zur Übersicht</button></div></div>`;
}
document.addEventListener('click', (e) => {
  const pwBtn = e.target.closest('[data-pw-toggle]');
  if (pwBtn) {
    e.preventDefault();
    const input = pwBtn.closest('.pw-wrap')?.querySelector('input');
    if (input) {
      setPasswordVisibility(input, input.type === 'password');
      input.focus({ preventScroll: true });
    }
    return;
  }
  if (suppressPhotoClick) { e.preventDefault(); e.stopPropagation(); suppressPhotoClick = false; return; }
  const nav = e.target.closest('[data-view]');
  if (nav) { e.preventDefault(); navigate(nav.dataset.view, nav.dataset.id || null); return; }
  const act = e.target.closest('[data-action]');
  if (act) { handleAction(act.dataset.action, act); return; }
  const top = e.target.closest('.topbar');
  $$('.topbar.menu-open').forEach((t) => { if (t !== top) t.classList.remove('menu-open'); });
});
function buildMobileMenu() {
  const top = $('#topbar');
  if (!top || top.querySelector('.menu-btn')) return;
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'menu-btn'; btn.setAttribute('aria-label', 'Menü öffnen');
  btn.innerHTML = 'Menü <span class="bars" aria-hidden="true"></span>';
  const menu = document.createElement('div'); menu.className = 'mobile-menu';
  $$('.topnav button', top).forEach((b) => { const c = b.cloneNode(true); c.classList.remove('on'); menu.appendChild(c); });
  const out = document.createElement('button'); out.type = 'button'; out.textContent = 'Abmelden'; out.addEventListener('click', () => $('#logout-btn').click());
  menu.appendChild(out);
  top.appendChild(btn); top.appendChild(menu);
  btn.addEventListener('click', (e) => { e.stopPropagation(); top.classList.toggle('menu-open'); });
}
buildMobileMenu();

/* ---------- Data loading ---------- */
async function loadPhotos(force = false) {
  if (!state.photos || force) { const r = await api('/api/photos'); state.photos = r.photos; state.lastUploadBatch = r.last_upload_batch || null; }
  return state.photos;
}
async function loadBooks(force = false) {
  if (!state.books || force) { const r = await api('/api/books'); state.books = r.books; }
  return state.books;
}
function invalidateData() { state.photos = null; state.books = null; state.home = null; }

/* ---------- Book cards / covers ---------- */
function bookCoverHtml(book) {
  return `<div class="cover cover-v2">${pageRender(coverObjectFromBook(book), 'cover', book, { q: 'thumb', edit: false })}</div>`;
}
function bookCardHtml(book) {
  const [label, dot] = statusOf(book);
  return `<div class="book-card-wrap"><button class="book-card" type="button" data-view="editor" data-id="${esc(book.id)}">${bookCoverHtml(book)}<div class="book-meta"><b>${esc(book.title)}</b><span><i class="${dot}"></i>${label} · ${book.page_count} ${book.page_count === 1 ? 'Seite' : 'Seiten'}</span></div></button><button class="book-del" type="button" data-action="delete-book" data-id="${esc(book.id)}" data-title="${esc(book.title)}" title="Album löschen" aria-label="Album löschen">×</button></div>`;
}
async function deleteBookFlow(id, title = '') {
  const name = title || 'dieses Album';
  if (!confirm(`Album „${name}“ wirklich löschen? Die Seiten und Verknüpfungen werden entfernt; die Fotos bleiben im Bestand.`)) return;
  try {
    await api(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' });
    invalidateData(); state.editor = null; toast('Album gelöscht.');
    if (state.view === 'editor' && state.param === id) navigate('books', null, false); else navigate(state.view, state.param, false);
  } catch (err) { toast(err.message || 'Album konnte nicht gelöscht werden.'); }
}

/* ================= HOME ================= */
async function viewHome() {
  destroyMap();
  const data = await api('/api/home'); state.home = data; state.books = data.books;
  state.photos = null;
  const name = state.user.display_name;
  const stats = data.stats;
  const statParts = [];
  if (stats.photos || stats.books) {
    statParts.push(`<span><b>${stats.photos}</b> Fotos</span>`);
    if (stats.places) statParts.push(`<span><b>${stats.places}</b> ${stats.places === 1 ? 'Ort' : 'Orte'}</span>`);
    statParts.push(`<span><b>${stats.books}</b> ${stats.books === 1 ? 'Album' : 'Alben'}</span>`);
    if (stats.years) statParts.push(`<span><b>${esc(stats.years)}</b></span>`);
  }
  const hints = data.hints || [];
  const notices = hints.length ? `<section class="notices" aria-label="Hinweise"><p class="eyebrow">Hinweise</p>${hints.map((h) => `<div class="notice"><span class="notice-dot"></span><span class="notice-txt">${esc(h.text)}</span>${h.book_id ? `<button class="notice-link" type="button" data-view="editor" data-id="${esc(h.book_id)}">Album öffnen</button>` : ''}</div>`).join('')}</section>` : '';
  const current = data.books[0];
  const continueHtml = current ? `<section class="home-section"><div class="section-head"><h2>Weitermachen</h2></div><div class="continue"><div class="continue-cover">${current.cover_url ? `<img src="${esc(current.cover_url)}" alt="">` : ''}<span>${esc(current.title)}</span></div><div class="continue-copy"><p class="eyebrow">Zuletzt bearbeitet · ${esc(fmtDate(current.updated_at, true))}</p><h3>${esc(current.title)}</h3><p>${current.page_count} ${current.page_count === 1 ? 'Seite' : 'Seiten'} · ${esc(statusOf(current)[0])}</p></div><button class="btn btn-dark" type="button" data-view="editor" data-id="${esc(current.id)}"><span>Weiterbearbeiten</span><span class="arr">→</span></button></div></section>` : '';
  const bookCards = data.books.slice(0, 3).map(bookCardHtml).join('') + `<button class="book-new" type="button" data-action="new-book"><span class="plus">+</span><b>Neues Album</b><small>Leer oder aus Fotos</small></button>`;
  const recent = data.recent || [];
  const recentHtml = recent.length ? `<section class="home-section"><div class="section-head"><h2>Zuletzt hinzugefügt</h2><button class="text-link" type="button" data-view="photos">Alle Fotos</button></div><div class="mini-strip">${recent.map((p, i) => `<button class="recent-link" type="button" data-action="open-photo" data-id="${esc(p.id)}"><img src="${photoSrc(p, i === 0 ? 'preview' : 'thumb')}" alt="${esc(p.filename)}" loading="lazy"></button>`).join('')}</div></section>` : '';
  $('#view').innerHTML = `<div class="page">
    <div class="home-head rise">
      <div><p class="eyebrow">${todayLine()}</p><h1 class="display home-title">${greeting()}, ${esc(name)}.</h1></div>
      <div class="home-actions rise rise-1"><button class="btn btn-ghost" type="button" data-action="open-upload">Fotos hochladen</button><button class="btn btn-dark" type="button" data-action="new-book"><span>Neues Album</span><span class="arr">+</span></button></div>
    </div>
    ${statParts.length ? `<div class="home-stats rise rise-1">${statParts.join('')}</div>` : ''}
    ${notices}
    ${continueHtml}
    <section class="home-section"><div class="section-head"><h2>Eure Alben</h2>${data.books.length ? '<button class="text-link" type="button" data-view="books">Alle Alben</button>' : ''}</div><div class="books-grid">${bookCards}</div></section>
    ${recentHtml}
  </div>`;
  window.scrollTo(0, 0);
}

/* ================= PHOTOS ================= */
function isMissingPlace(p) {
  return !p || !p.place_city || p.lat === null || p.lat === undefined || !Number.isFinite(p.lat) || !Number.isFinite(p.lon);
}
function sortPhotos(photos, mode) {
  const byDate = (a, b) => String(b.taken_at || b.created_at || '').localeCompare(String(a.taken_at || a.created_at || '')) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
  if (mode === 'place') {
    return [...photos].sort((a, b) => {
      const pa = [a.place_city, a.place_country].filter(Boolean).join(', ');
      const pb = [b.place_city, b.place_country].filter(Boolean).join(', ');
      if (pa && !pb) return -1;
      if (!pa && pb) return 1;
      const cmp = pa.localeCompare(pb, 'de', { sensitivity: 'base' });
      return cmp || byDate(a, b);
    });
  }
  return [...photos].sort(byDate);
}
async function viewPhotos() {
  destroyMap();
  const allPhotos = await loadPhotos(true);
  if (!(state.photoSel instanceof Set)) state.photoSel = new Set();
  const lastBatch = state.lastUploadBatch;
  const lastRunCount = lastBatch ? allPhotos.filter((p) => p.upload_batch === lastBatch).length : 0;
  const noPlaceCount = allPhotos.filter(isMissingPlace).length;
  if (state.photoNoPlace && !noPlaceCount) state.photoNoPlace = false;
  if (state.photoLastUpload && !lastRunCount) state.photoLastUpload = false;
  const filterActive = state.photoNoPlace || state.photoLastUpload;
  let photos = allPhotos;
  if (state.photoLastUpload) photos = photos.filter((p) => p.upload_batch === lastBatch);
  if (state.photoNoPlace) photos = photos.filter(isMissingPlace);
  photos = sortPhotos(photos, state.photoSort);
  state.photoVisible = photos;
  state.photoSel = new Set([...state.photoSel].filter((id) => photos.some((p) => p.id === id)));
  writeUI({ photoSel: [...state.photoSel] });
  const places = new Set(allPhotos.map((p) => p.place_city).filter(Boolean)).size;
  let gallery;
  if (photos.length) {
    gallery = `<div class="gallery">${photos.map((p) => {
      const ar = p.width && p.height ? `${p.width}/${p.height}` : '4/3';
      const place = [p.place_city, p.place_country].filter(Boolean).join(', ');
      const sel = state.photoSel.has(p.id);
      return `<div class="ph-wrap${sel ? ' sel' : ''}" data-pid="${esc(p.id)}"><button class="ph-card" type="button" data-action="open-photo" data-id="${esc(p.id)}"><img class="ph-img" draggable="false" style="aspect-ratio:${ar}" src="${p.thumb_url}" alt="${esc(p.filename)}" loading="lazy"><span class="ph-meta"><b>${esc(p.filename.replace(/\.[^.]+$/, ''))}</b><span>${esc(p.taken_at ? fmtDate(p.taken_at, true) : 'Ohne Datum')}${place ? ' · ' + esc(place) : ''}</span></span></button><button class="ph-check" type="button" data-action="toggle-select-photo" data-id="${esc(p.id)}" aria-label="Foto auswählen" aria-pressed="${sel}">${sel ? '✓' : ''}</button><button class="ph-del" type="button" data-action="delete-photo" data-id="${esc(p.id)}" title="Foto löschen" aria-label="Foto löschen">×</button></div>`;
    }).join('')}</div>`;
  } else if (!allPhotos.length) {
    gallery = `<div class="empty-state"><h2>Noch keine Fotos.</h2><p>Fotos auswählen, einen Ordner hochladen oder aus Nextcloud übernehmen.</p><div class="head-actions"><button class="btn btn-dark" type="button" data-action="pick-photos"><span>Fotos auswählen</span><span class="arr">→</span></button><button class="btn btn-outline" type="button" data-action="pick-folder">Ordner</button><button class="btn btn-outline" type="button" data-action="open-nextcloud">Nextcloud</button></div></div>`;
  } else if (state.photoNoPlace && state.photoLastUpload) {
    gallery = `<div class="empty-state"><h2>Keine Fotos in dieser Auswahl.</h2><p>Im letzten Upload gibt es keine Fotos ohne Ortsangabe.</p><div class="head-actions"><button class="btn btn-outline" type="button" data-action="reset-photo-filters">Filter zurücksetzen</button></div></div>`;
  } else if (state.photoLastUpload) {
    gallery = `<div class="empty-state"><h2>Keine Fotos im letzten Upload.</h2><p>Der letzte Upload enthält keine passenden Fotos.</p><div class="head-actions"><button class="btn btn-outline" type="button" data-action="reset-photo-filters">Filter zurücksetzen</button></div></div>`;
  } else {
    gallery = `<div class="empty-state"><h2>Alle Fotos haben einen Ort.</h2><p>Es gibt keine Fotos ohne Ortsangabe.</p><div class="head-actions"><button class="btn btn-outline" type="button" data-action="toggle-noplace-filter">Alle Fotos zeigen</button></div></div>`;
  }
  const nSel = state.photoSel.size;
  const countText = filterActive ? `${photos.length} von ${allPhotos.length} ${allPhotos.length === 1 ? 'Foto' : 'Fotos'}` : `${allPhotos.length} ${allPhotos.length === 1 ? 'Foto' : 'Fotos'}`;
  const lede = `${countText}${places ? ` · ${places} ${places === 1 ? 'Ort' : 'Orte'}` : ''}${noPlaceCount ? ` · ${noPlaceCount} ohne Ort` : ''}`;
  const dateOn = state.photoSort !== 'place';
  const toolbar = allPhotos.length ? `<div class="photo-toolbar rise rise-1">
    <button class="btn btn-outline btn-sm" type="button" data-action="select-all-photos">${filterActive ? 'Alle gefilterten wählen' : 'Alle auswählen'}</button>
    <button class="btn btn-ghost btn-sm" type="button" data-action="clear-photo-selection">Auswahl aufheben</button>
    <span class="photo-sel-count" id="photo-sel-count">${nSel ? `${nSel} ausgewählt` : ''}</span>
    <span class="photo-drag-hint">Über Fotos ziehen zum Auswählen</span>
    <span class="photo-sort" role="group" aria-label="Sortierung"><span class="photo-sort-label">Sortierung</span><button class="btn ${dateOn ? 'btn-dark' : 'btn-outline'} btn-sm" type="button" id="ph-sort-date" data-action="sort-photos-date" aria-pressed="${dateOn}">Datum</button><button class="btn ${!dateOn ? 'btn-dark' : 'btn-outline'} btn-sm" type="button" id="ph-sort-place" data-action="sort-photos-place" aria-pressed="${!dateOn}">Ort</button></span>
    ${noPlaceCount ? `<button class="btn ${state.photoNoPlace ? 'btn-dark' : 'btn-outline'} btn-sm" type="button" id="ph-noplace-toggle" data-action="toggle-noplace-filter" aria-pressed="${state.photoNoPlace}">Ohne Ort <small>${noPlaceCount}</small></button>` : ''}
    ${lastRunCount ? `<button class="btn ${state.photoLastUpload ? 'btn-dark' : 'btn-outline'} btn-sm" type="button" id="ph-last-upload-toggle" data-action="toggle-last-upload-filter" aria-pressed="${state.photoLastUpload}">Zuletzt hochgeladen <small>${lastRunCount}</small></button>` : ''}
    <span style="flex:1"></span>
    <button class="btn btn-outline btn-sm" type="button" id="ph-set-place" data-action="set-selection-place" ${nSel ? '' : 'disabled'}>Ort setzen</button>
    <button class="btn btn-outline btn-sm" type="button" id="ph-add-album" data-action="add-selection-to-album" ${nSel ? '' : 'disabled'}>In Album übernehmen</button>
    <button class="btn btn-ghost btn-sm btn-danger" type="button" id="ph-bulk-del" data-action="bulk-delete-photos" ${nSel ? '' : 'disabled'}>Löschen</button>
  </div>` : '';
  $('#view').innerHTML = `<div class="page"><div class="page-head rise"><div><h1 class="display page-title">Fotobestand</h1><p class="lede">${lede}</p></div><div class="head-actions rise rise-1"><button class="btn btn-ghost" type="button" data-action="open-nextcloud">Aus Nextcloud</button><button class="btn btn-ghost" type="button" data-action="pick-folder">Ordner</button><button class="btn btn-dark" type="button" data-action="pick-photos"><span>Fotos auswählen</span><span class="arr">+</span></button></div></div>${toolbar}${gallery}</div>`;
}
function updatePhotoSelectionUi() {
  const sel = state.photoSel instanceof Set ? state.photoSel : new Set();
  $$('#view .ph-wrap').forEach((w) => { const on = sel.has(w.dataset.pid); w.classList.toggle('sel', on); const b = w.querySelector('.ph-check'); if (b) { b.textContent = on ? '✓' : ''; b.setAttribute('aria-pressed', on ? 'true' : 'false'); } });
  const count = sel.size;
  const c = $('#photo-sel-count'); if (c) c.textContent = count ? `${count} ausgewählt` : '';
  const add = $('#ph-add-album'), del = $('#ph-bulk-del'), place = $('#ph-set-place'); if (add) add.disabled = !count; if (del) del.disabled = !count; if (place) place.disabled = !count;
  writeUI({ photoSel: [...sel] });
}
function togglePhotoSelection(id) {
  if (!(state.photoSel instanceof Set)) state.photoSel = new Set();
  if (state.photoSel.has(id)) state.photoSel.delete(id); else state.photoSel.add(id);
  updatePhotoSelectionUi();
}
function selectAllPhotos() {
  if (!(state.photoSel instanceof Set)) state.photoSel = new Set();
  const all = (state.photoVisible || state.photos || []).map((p) => p.id);
  if (state.photoSel.size === all.length && all.length) state.photoSel.clear(); else state.photoSel = new Set(all);
  updatePhotoSelectionUi();
}
function toggleNoPlaceFilter() {
  state.photoNoPlace = !state.photoNoPlace;
  state.photoSel = new Set();
  navigate('photos', null, false);
}
function toggleLastUploadFilter() {
  state.photoLastUpload = !state.photoLastUpload;
  state.photoSel = new Set();
  navigate('photos', null, false);
}
function setPhotoSort(mode) {
  if (state.photoSort === mode) return;
  state.photoSort = mode === 'place' ? 'place' : 'date';
  navigate('photos', null, false);
}
function resetPhotoFilters() {
  state.photoNoPlace = false;
  state.photoLastUpload = false;
  state.photoSel = new Set();
  navigate('photos', null, false);
}

/* ---- Drag-Auswahl: Maus gedrückt halten und über Bilder ziehen ---- */
let dragSelect = null;
let suppressPhotoClick = false;
function dragSelectRects(kind) {
  if (kind === 'gallery') return $$('#view .gallery .ph-wrap').map((el) => ({ el, key: el.dataset.pid, rect: el.getBoundingClientRect() }));
  return $$('#nc-grid .nc-item:not(.folder)').map((el) => ({ el, key: el.dataset.path, rect: el.getBoundingClientRect() }));
}
function dragPaintKey(kind, key) {
  if (kind === 'gallery') {
    if (!(state.photoSel instanceof Set)) state.photoSel = new Set();
    if (state.photoSel.has(key)) return false;
    state.photoSel.add(key); return true;
  }
  const st = state.nc; if (!st) return false;
  if (st.selected.has(key)) return false;
  st.selected.set(key, true); return true;
}
function dragPaintKeys(kind, keys, rects) {
  if (!keys.length) return;
  const hit = rects.filter((it) => keys.includes(it.key));
  const newly = [];
  for (const it of hit) if (dragPaintKey(kind, it.key)) newly.push(it);
  if (!newly.length) return;
  if (kind === 'gallery') updatePhotoSelectionUi();
  else {
    for (const it of newly) {
      it.el.classList.add('sel');
      const c = it.el.querySelector('.nc-check'); if (c) c.textContent = '✓';
    }
    ncSyncSelection();
  }
}
function dragSampleKeys(rects, x0, y0, x1, y1) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 8));
  const keys = [];
  for (let i = 0; i <= steps; i++) {
    const x = x0 + (x1 - x0) * i / steps, y = y0 + (y1 - y0) * i / steps;
    for (const r of rects) {
      const b = r.rect;
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) keys.push(r.key);
    }
  }
  return keys;
}
function onDragMove(e) {
  if (!dragSelect) return;
  if (!dragSelect.active) {
    if (Math.hypot(e.clientX - dragSelect.startX, e.clientY - dragSelect.startY) < 8) return;
    dragSelect.active = true;
    dragSelect.rects = dragSelectRects(dragSelect.kind);
    document.body.classList.add('drag-selecting');
    dragPaintKeys(dragSelect.kind, [dragSelect.startKey], dragSelect.rects);
  }
  e.preventDefault();
  const keys = dragSampleKeys(dragSelect.rects, dragSelect.lastX, dragSelect.lastY, e.clientX, e.clientY);
  dragSelect.lastX = e.clientX; dragSelect.lastY = e.clientY;
  dragPaintKeys(dragSelect.kind, keys, dragSelect.rects);
}
function onDragEnd() {
  if (!dragSelect) return;
  if (dragSelect.active) {
    suppressPhotoClick = true;
    setTimeout(() => { suppressPhotoClick = false; }, 90);
    document.body.classList.remove('drag-selecting');
  }
  dragSelect = null;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd, true);
  window.removeEventListener('pointercancel', onDragEnd, true);
}
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if ($('#lightbox') || $('#reader')) return;
  if (e.target.closest('[data-close-overlay], .icon-btn, .ph-check, .ph-del, input, textarea, select, a')) return;
  let kind = null, startKey = null;
  const ncItem = e.target.closest('#nc-grid .nc-item:not(.folder)');
  if (ncItem) { kind = 'nc'; startKey = ncItem.dataset.path; }
  else {
    const wrap = e.target.closest('#view .gallery .ph-wrap');
    if (!wrap) return;
    kind = 'gallery'; startKey = wrap.dataset.pid;
  }
  if (!kind || !startKey) return;
  dragSelect = { kind, startKey, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, active: false, rects: [] };
  window.addEventListener('pointermove', onDragMove, { passive: false });
  window.addEventListener('pointerup', onDragEnd, true);
  window.addEventListener('pointercancel', onDragEnd, true);
});
async function openBulkPlaceModal() {
  const ids = [...(state.photoSel || [])]; if (!ids.length) return;
  closeOverlays();
  writeUI({ bulkPlace: { ids } });
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'bulk-place-modal';
  layer.innerHTML = `<div class="modal-sheet modal-sheet--place" role="dialog" aria-modal="true" aria-label="Ort für Fotos setzen">
    <div class="modal-head"><div><h2 class="display">Ort setzen</h2><p class="fine">${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} ausgewählt</p></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen">×</button></div>
    <p class="lede">Wähle einen Ort für ${ids.length === 1 ? 'das ausgewählte Foto' : 'die ausgewählten Fotos'}.</p>
    <div class="place-prompt-body"><div id="bulk-place-search" style="flex:1;min-width:200px"></div><button class="btn btn-dark btn-sm" type="button" id="bulk-place-apply" disabled><span>Ort zuweisen</span><span class="arr">→</span></button></div>
    <div class="modal-foot"><span class="fine">Orte vorhandener Fotos werden überschrieben.</span><button type="button" class="text-link" data-close-overlay>Abbrechen</button></div>
  </div>`;
  $('#overlays').appendChild(layer);
  layer.addEventListener('click', (e) => { if (e.target === layer || e.target.closest('[data-close-overlay]')) closeOverlays(); });
  const search = createPlaceSearch($('#bulk-place-search', layer), { placeholder: 'Ort suchen, z. B. Berlin', onPick: (p) => { $('#bulk-place-apply', layer).disabled = !p; } });
  $('#bulk-place-apply', layer).addEventListener('click', async () => {
    const pl = search.picked; if (!pl) return;
    const btn = $('#bulk-place-apply', layer); btn.disabled = true;
    try {
      const r = await api('/api/photos/assign-place', { method: 'POST', body: { photo_ids: ids, place: pl, force: true } });
      state.photoSel = new Set(); closeOverlays(); invalidateData();
      toast(`Ort „${pl.city}${pl.country ? ', ' + pl.country : ''}“ für ${r.updated} ${r.updated === 1 ? 'Foto' : 'Fotos'} gesetzt.`);
      navigate('photos', null, false);
    } catch (err) { btn.disabled = false; toast(err.message || 'Ort konnte nicht gespeichert werden.'); }
  });
}
async function bulkDeletePhotos() {
  const ids = [...(state.photoSel || [])]; if (!ids.length) return;
  if (!confirm(`${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} löschen?`)) return;
  let ok = 0, fail = 0;
  for (const id of ids) {
    try { await api(`/api/photos/${encodeURIComponent(id)}`, { method: 'DELETE' }); ok++; } catch { fail++; }
  }
  state.photoSel = new Set(); invalidateData();
  toast(`${ok} ${ok === 1 ? 'Foto' : 'Fotos'} gelöscht${fail ? `, ${fail} fehlgeschlagen` : ''}.`);
  navigate('photos', null, false);
}
async function openAddToAlbumModal() {
  const ids = [...(state.photoSel || [])]; if (!ids.length) return;
  closeOverlays();
  writeUI({ addAlbum: { ids } });
  let books = [];
  try { books = (await api('/api/books')).books || []; } catch (err) { clearUIKeys('addAlbum'); toast(err.message || 'Alben konnten nicht geladen werden.'); return; }
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'add-album-modal';
  layer.innerHTML = `<div class="modal-sheet" role="dialog" aria-modal="true" aria-label="In Album übernehmen">
    <div class="modal-head"><div><h2 class="display">In Album übernehmen</h2><p class="fine">${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} ausgewählt</p></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen">×</button></div>
    <div class="album-pick-list">${books.length ? books.map((b) => `<button class="album-pick" type="button" data-action="append-to-album" data-id="${esc(b.id)}"><b>${esc(b.title)}</b><span>${b.page_count} ${b.page_count === 1 ? 'Seite' : 'Seiten'}</span></button>`).join('') : '<p class="fine">Noch keine Alben vorhanden. Lege zuerst ein Album an.</p>'}</div>
    <div class="modal-foot"><span class="fine"></span><button type="button" class="text-link" data-close-overlay>Abbrechen</button></div>
  </div>`;
  $('#overlays').appendChild(layer);
  layer.addEventListener('click', (e) => { if (e.target === layer || e.target.closest('[data-close-overlay]')) closeOverlays(); });
}
async function appendSelectionToAlbum(bookId) {
  const ids = [...(state.photoSel || [])]; if (!ids.length) return;
  try {
    await api(`/api/books/${encodeURIComponent(bookId)}/append`, { method: 'POST', body: { photo_ids: ids } });
    state.photoSel = new Set(); closeOverlays(); invalidateData();
    toast(`${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} übernommen.`);
    navigate('editor', bookId);
  } catch (err) { toast(err.message || 'Fotos konnten nicht übernommen werden.'); }
}

/* ================= UPLOAD ================= */
/* ---- Ortsauswahl ---- */
function createPlaceSearch(container, opts = {}) {
  container.innerHTML = `<div class="place-search"><input type="text" autocomplete="off" spellcheck="false" placeholder="${esc(opts.placeholder || 'Ort suchen …')}" value="${esc(opts.initial || '')}"><div class="place-results" role="listbox"></div><span class="place-picked" hidden></span></div>`;
  const input = $('input', container), results = $('.place-results', container), pickedEl = $('.place-picked', container);
  let current = [], picked = null, seq = 0, timer = null, lastQuery = '';
  function choose(p) {
    picked = p; input.value = `${p.city}${p.country ? ', ' + p.country : ''}`; results.classList.remove('open'); results.innerHTML = '';
    pickedEl.hidden = false; pickedEl.textContent = 'Ort gewählt'; opts.onPick?.(p);
  }
  async function runSearch() {
    const q = input.value.trim(); if (q.length < 2) { results.classList.remove('open'); results.innerHTML = ''; return; }
    lastQuery = q; const my = ++seq;
    try {
      const r = await api('/api/places/search?q=' + encodeURIComponent(q));
      if (my !== seq) return;
      current = r.places || [];
      results.innerHTML = current.length ? current.map((p, i) => `<button type="button" data-i="${i}"><span>${esc(p.city)}</span><small>${esc([p.country, p.country_code && p.country_code !== p.country ? p.country_code : ''].filter(Boolean).join(' · '))}</small></button>`).join('') : `<button type="button" disabled><span>Kein Ort gefunden</span><small></small></button>`;
      results.classList.add('open');
    } catch { results.classList.remove('open'); }
  }
  input.addEventListener('input', () => { picked = null; pickedEl.hidden = true; opts.onPick?.(null); clearTimeout(timer); seq++; timer = setTimeout(runSearch, 160); });
  input.addEventListener('focus', () => { const q = input.value.trim(); if (q.length >= 2 && !picked && q !== lastQuery && !timer) runSearch(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (current.length && !picked) choose(current[0]); }
    else if (e.key === 'Escape') {
      const wasOpen = results.classList.contains('open');
      results.classList.remove('open');
      // Only swallow Escape while the suggestion list is open; otherwise let
      // the modal/document handler close the surrounding prompt.
      if (wasOpen) e.stopPropagation();
    }
  });
  results.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) choose(current[+b.dataset.i]); });
  return { get picked() { return picked; }, clear() { picked = null; input.value = ''; pickedEl.hidden = true; results.classList.remove('open'); } };
}
function cleanFolderHint(raw) {
  let name = String(raw || '').replace(/[_]+/g, ' ').replace(/[-]+/g, ' ').replace(/\s+/g, ' ').trim();
  name = name.replace(/^(19|20)\d\d(\s+|$)/, '').replace(/\s*(19|20)\d\d$/, '').trim();
  if (/^(fotos?|photos?|bilder|pictures|images?|dcim|camera|kamera|upload|downloads?|ablage|neu|new folder|unbenannt|untitled|nextcloud)$/i.test(name)) return '';
  return name;
}
function folderHintOf(files) {
  const f = [...(files || [])].find((x) => x.webkitRelativePath);
  return f ? cleanFolderHint(f.webkitRelativePath.split('/')[0]) : '';
}
function folderHintFromPaths(paths) {
  const p = String((paths || [])[0] || '');
  const parts = p.split('/').filter(Boolean);
  return parts.length >= 2 ? cleanFolderHint(parts[parts.length - 2]) : '';
}

/* ---- Upload / Import ---- */
let uploading = false;
const MAX_UPLOAD_ATTEMPTS = 3;
function openUploadModal(files, opts = {}) {
  closeOverlays();
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'upload-modal';
  layer.innerHTML = `<div class="modal-sheet" role="dialog" aria-modal="true" aria-label="Fotos hinzufügen">
    <div class="modal-head"><div><p class="eyebrow">Upload</p><h2 class="display">Fotos hinzufügen</h2></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen" ${uploading ? 'disabled' : ''}>×</button></div>
    <div class="dropzone" id="upload-drop"><span class="dz-icon">+</span><p class="dz-title">Fotos hierher ziehen</p><p class="dz-sub">JPG, PNG, HEIC, WebP, AVIF</p><div class="head-actions" style="justify-content:center;padding:0"><button class="btn btn-dark btn-sm" type="button" data-action="pick-photos"><span>Fotos auswählen</span><span class="arr">→</span></button><button class="btn btn-outline btn-sm" type="button" data-action="pick-folder">Ordner</button><button class="btn btn-outline btn-sm" type="button" data-action="open-nextcloud">Nextcloud</button></div></div>
    ${opts.restore && opts.interrupted ? `<p class="fine upload-restore-note" id="upload-restore-note">Der Upload wurde durch das Neuladen unterbrochen. Bereits übertragene Fotos stehen im Fotobestand; wähle die übrigen Dateien erneut aus.</p>` : ''}
    <ul class="upload-list" id="upload-list"></ul>
    <div class="modal-foot"><span class="fine" id="upload-summary"></span><button class="btn btn-dark" type="button" id="upload-done" disabled>Fertig</button></div>
  </div>`;
  $('#overlays').appendChild(layer);
  if (opts.restore) {
    const done = $('#upload-done', layer); if (done) { done.disabled = false; done.textContent = 'Fertig'; }
  }
  writeUI({ upload: { open: true, active: false, folder: opts.folder || '' } });
  layer.addEventListener('click', (e) => { if ((e.target === layer || e.target.closest('[data-close-overlay]')) && !uploading) closeOverlays(); });
  const drop = $('#upload-drop', layer);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); if (!uploading) drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation(); drop.classList.remove('over'); if (uploading) return;
    const f = await filesFromDrop(e.dataTransfer); if (f.length) startUpload(f);
  });
  $('#upload-done', layer).addEventListener('click', () => { closeOverlays(); invalidateData(); navigate(state.view, state.param, false); });
  if (files && files.length) startUpload(files);
}
function filesFromDrop(dt) {
  const items = [...(dt.items || [])].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  if (!items.length || !items.some((it) => it.isDirectory)) return Promise.resolve([...dt.files]);
  const out = [];
  const read = (entry, pathPrefix) => new Promise((resolve) => {
    if (entry.isFile) entry.file((file) => { try { Object.defineProperty(file, 'webkitRelativePath', { value: pathPrefix + file.name }); } catch {} out.push(file); resolve(); }, resolve);
    else if (entry.isDirectory) {
      const reader = entry.createReader(); const all = [];
      const next = () => reader.readEntries(async (batch) => {
        if (!batch.length) { await Promise.all(all.map((e) => read(e, pathPrefix + entry.name + '/'))); resolve(); return; }
        all.push(...batch); next();
      }, resolve);
      next();
    } else resolve();
  });
  return Promise.all(items.map((it) => read(it, ''))).then(() => out);
}
function uploadRow(li, name, size) {
  li.innerHTML = `<span class="u-thumb"></span><span class="u-info"><b>${esc(name)}</b><span>${esc(size)}</span></span><span class="u-state">Wartet</span><span class="u-progress" hidden><i></i></span>`;
}
function newUploadBatch() {
  const rnd = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return 'up_' + rnd;
}
async function startUpload(files) {
  const layer = $('#upload-modal'); if (!layer) return;
  const list = $('#upload-list', layer); list.innerHTML = '';
  if (layer._placeSearch?.placeholder) {}
  const folder = folderHintOf(files);
  const uploadBatch = newUploadBatch();
  const items = files.map((file, i) => {
    const li = document.createElement('li');
    const thumb = file.type.startsWith('image/') && file.type !== 'image/heic' && file.type !== 'image/heif' ? URL.createObjectURL(file) : '';
    li.innerHTML = `${thumb ? `<img class="u-thumb" src="${thumb}" alt="">` : '<span class="u-thumb"></span>'}<span class="u-info"><b>${esc(file.webkitRelativePath || file.name)}</b><span>${fmtBytes(file.size)}</span></span><span class="u-state">Wartet</span><span class="u-progress" hidden><i></i></span>`;
    list.appendChild(li);
    return { file, li };
  });
  uploading = true;
  writeUI({ upload: { open: true, active: true, folder, batch: uploadBatch } });
  $('.icon-btn', layer)?.setAttribute('disabled', 'disabled');
  const doneBtn = $('#upload-done', layer); doneBtn.disabled = true; doneBtn.textContent = 'Lädt hoch …';
  const summary = $('#upload-summary', layer); summary.textContent = `${files.length} ${files.length === 1 ? 'Foto' : 'Fotos'}`;
  let ok = 0, dup = 0, err = 0, next = 0; const added = [];
  async function worker() {
    while (next < items.length) {
      const it = items[next++];
      const st = $('.u-state', it.li); const prog = $('.u-progress', it.li); const bar = $('i', prog);
      st.textContent = 'Lädt hoch …'; st.className = 'u-state'; prog.hidden = false;
      let r = null, lastErr = null;
      for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt++) {
        bar.style.width = '0%';
        try {
          r = await uploadOne(it.file, (p) => { bar.style.width = `${Math.round(p * 100)}%`; }, uploadBatch);
          lastErr = null; break;
        } catch (e) {
          lastErr = e;
          if (!e?.retryable || attempt >= MAX_UPLOAD_ATTEMPTS) break;
          st.textContent = `Neuer Versuch ${attempt + 1}/${MAX_UPLOAD_ATTEMPTS} …`;
          await waitMs(attempt === 1 ? 1200 : 2500);
        }
      }
      if (r) {
        const res = r.results?.[0];
        if (res?.status === 'ok') { ok++; added.push(res.photo); st.textContent = 'Hinzugefügt'; st.className = 'u-state ok'; }
        else if (res?.status === 'duplicate') { dup++; st.textContent = 'Bereits vorhanden'; st.className = 'u-state'; }
        else { err++; st.textContent = res?.error || 'Nicht lesbar'; st.className = 'u-state err'; }
      } else if (lastErr) {
        err++;
        const msg = lastErr.message || 'Fehlgeschlagen';
        st.textContent = lastErr.retryable ? `${msg.replace(/\.$/, '')} – ${MAX_UPLOAD_ATTEMPTS} Versuche` : msg;
        st.className = 'u-state err';
      }
      prog.hidden = true;
      summary.textContent = `${ok} hinzugefügt${dup ? ` · ${dup} bereits vorhanden` : ''}${err ? ` · ${err} fehlgeschlagen` : ''}`;
    }
  }
  await Promise.all([worker(), worker()]);
  uploading = false;
  $('.icon-btn', layer)?.removeAttribute('disabled');
  doneBtn.disabled = false; doneBtn.textContent = 'Fertig';
  writeUI({ upload: { open: true, active: false, folder } });
  const missing = added.filter(isMissingPlace);
  showMissingPlacePrompt(layer, missing, folder);
  return { ok, dup, err, added, missing };
}
function uploadError(message, retryable = false, status = 0) {
  const err = new Error(message);
  err.retryable = !!retryable;
  if (status) err.status = status;
  return err;
}
function uploadOne(file, onProgress, uploadBatch) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', BASE + '/api/photos');
    xhr.setRequestHeader('X-Fotobuch', '1');
    xhr.responseType = 'json';
    xhr.timeout = 180000;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total * 0.95); };
    xhr.onload = () => {
      const status = xhr.status;
      if (status >= 200 && status < 300) { resolve(xhr.response); return; }
      const msg = xhr.response?.error || 'Upload fehlgeschlagen.';
      if (status === 401) { showLogin(); reject(uploadError('Anmeldung erforderlich.', false, status)); return; }
      if (status === 413) { reject(uploadError(msg || 'Foto ist zu groß (max. 80 MB).', false, status)); return; }
      reject(uploadError(msg, status === 408 || status === 429 || status >= 500, status));
    };
    xhr.onerror = () => reject(uploadError('Netzwerkfehler beim Upload.', true));
    xhr.ontimeout = () => reject(uploadError('Zeitüberschreitung beim Upload.', true));
    xhr.onabort = () => reject(uploadError('Upload abgebrochen.', false));
    const fd = new FormData(); fd.append('photos', file, file.name);
    if (uploadBatch) fd.append('upload_batch', uploadBatch);
    xhr.send(fd);
  });
}
function closePlacePrompt() {
  $('#place-modal')?.remove();
  clearUIKeys('place');
}
function showMissingPlacePrompt(layer, missing, folderHint) {
  $('#place-modal')?.remove();
  if (!missing || !missing.length) { clearUIKeys('place'); return; }
  const n = missing.length;
  const prompt = document.createElement('div'); prompt.className = 'modal-layer'; prompt.id = 'place-modal';
  prompt.innerHTML = `<div class="modal-sheet modal-sheet--place" role="dialog" aria-modal="true" aria-label="Ort zuweisen">
    <div class="modal-head"><div><h2 class="display">Woher kommen diese Fotos?</h2></div><button class="icon-btn" type="button" data-place-skip aria-label="Schließen">×</button></div>
    <p class="lede">${folderHint ? `Ordner „${esc(folderHint)}“ · ` : ''}${n} ${n === 1 ? 'Foto hat' : 'Fotos haben'} keine GPS-Daten. Wähle einen Ort für ${n === 1 ? 'das Foto' : 'diese Fotos'}.</p>
    <div class="place-prompt-body"><div id="place-modal-search" style="flex:1;min-width:200px"></div><button class="btn btn-dark btn-sm" type="button" id="place-modal-apply" disabled><span>Ort zuweisen</span><span class="arr">→</span></button></div>
    <p class="fine">Später änderbar unter Fotos: Foto öffnen oder auswählen und „Ort setzen“.</p>
    <div class="modal-foot"><span class="fine">Ohne Ort bleiben die Fotos im Bestand, aber nicht auf der Karte.</span><button class="text-link" type="button" data-place-skip>Ohne Ort lassen</button></div>
  </div>`;
  $('#overlays').appendChild(prompt);
  writeUI({ place: { ids: missing.map((x) => x.id), folderHint: folderHint || '' } });
  const closePrompt = closePlacePrompt;
  prompt.addEventListener('click', (e) => { if (e.target === prompt || e.target.closest('[data-place-skip]')) closePrompt(); });
  const search = createPlaceSearch($('#place-modal-search', prompt), { initial: folderHint || '', placeholder: 'Ort suchen, z. B. München', onPick: (p) => { $('#place-modal-apply', prompt).disabled = !p; } });
  const input = $('input', $('#place-modal-search', prompt));
  if (input) {
    if (folderHint) input.dispatchEvent(new Event('input'));
    setTimeout(() => input.focus(), 40);
  }
  $('#place-modal-apply', prompt).addEventListener('click', async () => {
    const p = search.picked; if (!p) return;
    const btn = $('#place-modal-apply', prompt); btn.disabled = true;
    try {
      const r = await api('/api/photos/assign-place', { method: 'POST', body: { photo_ids: missing.map((x) => x.id), place: p } });
      missing.forEach((x) => { x.place_city = p.city; x.place_country = p.country; x.lat = p.lat; x.lon = p.lon; });
      invalidateData();
      clearUIKeys('place');
      prompt.querySelector('.modal-sheet').innerHTML = `<div class="modal-head"><div><h2 class="display">Ort gesetzt</h2></div><button class="icon-btn" type="button" data-place-done aria-label="Schließen">×</button></div><p class="lede">„${esc(p.city)}${p.country ? ', ' + esc(p.country) : ''}“ wurde für ${r.updated} ${r.updated === 1 ? 'Foto' : 'Fotos'} gesetzt.</p><div class="modal-foot"><span class="fine"></span><button class="btn btn-dark" type="button" data-place-done><span>Weiter</span><span class="arr">→</span></button></div>`;
      prompt.querySelector('.modal-sheet').addEventListener('click', (e) => { if (e.target.closest('[data-place-done]')) closePlacePrompt(); });
    } catch (err) { btn.disabled = false; toast(err.message || 'Ort konnte nicht gesetzt werden.'); }
  });
}
$('#file-input').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) openUploadModal(files); });
$('#folder-input').addEventListener('change', (e) => {
  const files = [...e.target.files].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif|tiff?)$/i.test(f.name));
  e.target.value = ''; if (files.length) openUploadModal(files);
});

/* ================= NEXTCLOUD (WebDAV-Picker, auf NEXTCLOUD_ROOT begrenzt) ================= */
async function openNextcloudModal(opts = {}) {
  closeOverlays();
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'nc-modal';
  layer.innerHTML = `<div class="modal-sheet" role="dialog" aria-modal="true" aria-label="Aus Nextcloud auswählen">
    <div class="modal-head"><div><p class="eyebrow">Nextcloud</p><h2 class="display">Fotos auswählen</h2></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen">×</button></div>
    <div class="nc-browser"><div class="nc-crumbs" id="nc-crumbs"></div><div class="nc-grid" id="nc-grid"><div class="nc-empty">Lade …</div></div></div>
    <div class="modal-foot"><span class="fine" id="nc-summary">0 ausgewählt</span><div style="display:flex;align-items:center;gap:16px"><button type="button" class="text-link" data-close-overlay>Abbrechen</button><button class="btn btn-dark" type="button" id="nc-import" disabled><span>Übernehmen</span><span class="arr">→</span></button></div></div>
  </div>`;
  $('#overlays').appendChild(layer);
  const startPath = typeof opts.current === 'string' && opts.current ? opts.current : '/';
  const restoredSelection = Array.isArray(opts.selected) ? opts.selected.filter((x) => typeof x === 'string') : [];
  state.nc = { root: null, current: startPath, entries: [], selected: new Map(restoredSelection.map((p) => [p, true])), _fallback: false };
  writeUI({ nc: { current: startPath, selected: restoredSelection } });
  layer.addEventListener('click', (e) => { if (e.target === layer || e.target.closest('[data-close-overlay]')) closeOverlays(); });
  $('#nc-import', layer).addEventListener('click', () => { const paths = [...state.nc.selected.keys()]; if (paths.length) { closeOverlays(); startNextcloudImport(paths); } });
  await ncList(startPath);
}
async function ncList(path) {
  const st = state.nc; if (!st) return;
  const grid = $('#nc-grid'); if (!grid) return;
  st.thumbToken = (st.thumbToken || 0) + 1;
  grid.innerHTML = '<div class="nc-empty">Lade …</div>';
  try {
    const r = await api('/api/nextcloud/list?path=' + encodeURIComponent(path || '/'));
    if (state.nc !== st) return;
    st.root = r.root; st.current = r.path; st.entries = r.entries || [];
    ncRender();
  } catch (err) {
    if (state.nc !== st) return;
    if ((path || '/') !== '/' && !st._fallback) { st._fallback = true; return ncList('/'); }
    grid.innerHTML = `<div class="nc-empty">${esc(err.message || 'Nextcloud nicht erreichbar.')}</div>`;
  }
}
function saveNcUI() {
  const st = state.nc; if (!st) return;
  writeUI({ nc: { current: st.current || '/', selected: [...st.selected.keys()] } });
}
function ncSyncSelection() {
  const st = state.nc; if (!st) return;
  const count = st.selected.size;
  const summary = $('#nc-summary'); if (summary) summary.textContent = `${count} ${count === 1 ? 'Foto' : 'Fotos'} ausgewählt`;
  const btn = $('#nc-import'); if (btn) btn.disabled = count === 0;
  saveNcUI();
}
function ncLoadThumbs(st) {
  const token = ++st.thumbToken;
  const imgs = $$('#nc-grid img[data-nc-thumb]', document);
  let next = 0;
  const worker = async () => {
    while (next < imgs.length) {
      if (state.nc !== st || st.thumbToken !== token) return;
      const img = imgs[next++];
      if (!img || !img.isConnected) continue;
      await new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => { if (state.nc === st && st.thumbToken === token && img.isConnected) img.src = probe.src; resolve(); };
        probe.onerror = () => resolve();
        probe.src = `${BASE}/api/nextcloud/thumb?size=300&path=${encodeURIComponent(img.dataset.ncThumb)}`;
      });
    }
  };
  Promise.all([worker(), worker()]).catch(() => {});
}
function ncRender() {
  const st = state.nc; if (!st) return;
  const root = st.root || '', cur = st.current || root;
  const rootName = root.split('/').filter(Boolean).pop() || 'Nextcloud';
  const rel = cur.slice(root.length).split('/').filter(Boolean);
  const crumbs = $('#nc-crumbs');
  if (crumbs) {
    const up = cur !== root ? `<button class="btn-quiet" type="button" data-action="nc-folder" data-path="${esc(cur.slice(0, cur.lastIndexOf('/')) || root)}">← Zurück</button>` : '';
    crumbs.innerHTML = `${up}<span>${esc(rootName)}${rel.length ? ' / ' + rel.map(esc).join(' / ') : ''}</span>`;
  }
  const grid = $('#nc-grid');
  const folders = st.entries.filter((e) => e.type === 'folder');
  const images = st.entries.filter((e) => e.type === 'image');
  const allSel = images.length > 0 && images.every((e) => st.selected.has(e.path));
  const selAllBtn = images.length ? `<button class="btn btn-outline btn-sm" type="button" data-action="nc-select-all">${allSel ? 'Auswahl aufheben' : 'Alle wählen'}</button>` : '';
  if (crumbs) crumbs.insertAdjacentHTML('beforeend', `<span style="flex:1"></span>${selAllBtn}`);
  grid.innerHTML = (folders.map((e) => `<button class="nc-item folder" type="button" data-action="nc-folder" data-path="${esc(e.path)}"><span class="folder-ico">↳</span><span>${esc(e.name)}</span></button>`).join('') + images.map((e) => {
    const sel = st.selected.has(e.path);
    return `<button class="nc-item${sel ? ' sel' : ''}" type="button" data-action="nc-toggle" data-path="${esc(e.path)}"><img draggable="false" data-nc-thumb="${esc(e.path)}" alt="${esc(e.name)}"><span class="nc-check">${sel ? '✓' : ''}</span><span class="nc-name">${esc(e.name)}</span></button>`;
  }).join('')) || `<div class="nc-empty">${folders.length ? '' : 'Keine Bilder in diesem Ordner.'}</div>`;
  ncSyncSelection();
  ncLoadThumbs(st);
}
function ncToggleAll() {
  const st = state.nc; if (!st) return;
  const images = (st.entries || []).filter((e) => e.type === 'image');
  if (!images.length) return;
  const allSel = images.every((e) => st.selected.has(e.path));
  for (const e of images) { if (allSel) st.selected.delete(e.path); else st.selected.set(e.path, true); }
  ncRender();
}
async function startNextcloudImport(paths) {
  closeOverlays();
  const uploadBatch = newUploadBatch();
  writeUI({ upload: { open: true, active: true, kind: 'nextcloud', batch: uploadBatch } });
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'upload-modal';
  layer.innerHTML = `<div class="modal-sheet" role="dialog" aria-modal="true" aria-label="Fotos aus Nextcloud übernehmen">
    <div class="modal-head"><div><p class="eyebrow">Nextcloud</p><h2 class="display">Fotos übernehmen</h2></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen" disabled>×</button></div>
    <ul class="upload-list" id="upload-list"></ul>
    <div class="modal-foot"><span class="fine" id="upload-summary"></span><button class="btn btn-dark" type="button" id="upload-done" disabled>Übernimmt …</button></div>
  </div>`;
  $('#overlays').appendChild(layer);
  layer.addEventListener('click', (e) => { if ((e.target === layer || e.target.closest('[data-close-overlay]')) && !uploading) closeOverlays(); });
  const list = $('#upload-list', layer), summary = $('#upload-summary', layer), doneBtn = $('#upload-done', layer);
  uploading = true;
  const items = paths.map((p) => {
    const li = document.createElement('li'); const name = p.split('/').pop() || 'Foto';
    li.innerHTML = `<span class="u-thumb"></span><span class="u-info"><b>${esc(name)}</b><span>Nextcloud</span></span><span class="u-state">Wartet</span><span class="u-progress" hidden><i></i></span>`;
    list.appendChild(li); return { path: p, li };
  });
  summary.textContent = `${items.length} ${items.length === 1 ? 'Foto' : 'Fotos'}`;
  let ok = 0, dup = 0, err = 0, next = 0; const added = [];
  async function worker() {
    while (next < items.length) {
      const it = items[next++]; const st = $('.u-state', it.li); const prog = $('.u-progress', it.li); const bar = $('i', prog);
      st.textContent = 'Lädt …'; prog.hidden = false; bar.style.width = '35%';
      try {
        const r = await api('/api/nextcloud/import', {
          method: 'POST', body: { paths: [it.path], upload_batch: uploadBatch }, retries: MAX_UPLOAD_ATTEMPTS - 1,
          onRetry: (attempt) => { st.textContent = `Neuer Versuch ${attempt + 1}/${MAX_UPLOAD_ATTEMPTS} …`; },
        });
        const res = r.results?.[0];
        if (res?.status === 'ok') { ok++; added.push(res.photo); st.textContent = 'Hinzugefügt'; st.className = 'u-state ok'; }
        else if (res?.status === 'duplicate') { dup++; st.textContent = 'Bereits vorhanden'; st.className = 'u-state'; }
        else { err++; st.textContent = res?.error || 'Nicht lesbar'; st.className = 'u-state err'; }
      } catch (e) {
        err++;
        const retriesFailed = !e?.status || e.status === 408 || e.status === 429 || e.status >= 500;
        st.textContent = retriesFailed ? `Fehlgeschlagen – ${MAX_UPLOAD_ATTEMPTS} Versuche` : (e.message || 'Fehlgeschlagen');
        st.className = 'u-state err';
      }
      prog.hidden = true;
      summary.textContent = `${ok} hinzugefügt${dup ? ` · ${dup} bereits vorhanden` : ''}${err ? ` · ${err} fehlgeschlagen` : ''}`;
    }
  }
  await Promise.all([worker(), worker()]);
  uploading = false;
  $('.icon-btn', layer)?.removeAttribute('disabled');
  doneBtn.disabled = false; doneBtn.textContent = 'Fertig';
  doneBtn.addEventListener('click', () => { closeOverlays(); invalidateData(); navigate(state.view, state.param, false); });
  writeUI({ upload: { open: true, active: false, kind: 'nextcloud' } });
  const missing = added.filter(isMissingPlace);
  showMissingPlacePrompt(layer, missing, folderHintFromPaths(paths));
}

/* ================= LIGHTBOX ================= */
function findPhotoAny(id) {
  return photoById(id) || (state.editorPhotos || []).find((p) => p.id === id) || (state.home?.recent || []).find((p) => p.id === id) || null;
}
function lightboxList(id) {
  let list = null;
  if (state.view === 'timeline' && state.timeline?.photos?.length) {
    if (state.timeline.photos.some((p) => p.id === id)) list = state.timeline.photos;
  }
  if (!list) list = state.photos || state.editorPhotos || state.home?.recent || [];
  if (!list.some((p) => p.id === id)) list = [...list, findPhotoAny(id)].filter(Boolean);
  return list;
}
function openLightbox(id, list = null) {
  const p = findPhotoAny(id) || (list || []).find((x) => x.id === id); if (!p) return;
  const photos = (list && list.length ? list : lightboxList(id)).filter(Boolean);
  const arr = photos.some((x) => x.id === id) ? photos : [...photos, p];
  state.lightbox = { list: arr, index: Math.max(0, arr.findIndex((x) => x.id === id)) };
  renderLightbox();
}
function lightboxStep(dir) {
  const lb = state.lightbox; if (!lb || !lb.list.length) return;
  const next = lb.index + dir; if (next < 0 || next >= lb.list.length) return;
  lb.index = next; renderLightbox();
}
function renderLightbox() {
  const lb = state.lightbox; if (!lb) return;
  const p = lb.list[lb.index]; if (!p) return;
  writeUI({ lightbox: { id: p.id } });
  $('#lightbox')?.remove();
  const el = document.createElement('div'); el.className = 'lightbox'; el.id = 'lightbox';
  const placeText = [p.place_city, p.place_country].filter(Boolean).join(', ');
  const prevDis = lb.index <= 0 ? ' disabled' : ''; const nextDis = lb.index >= lb.list.length - 1 ? ' disabled' : '';
  const tagsHtml = lightboxAiHtml(p);
  el.innerHTML = `<div class="lightbox-top"><button class="icon-btn lb-top-nav" type="button" data-action="lightbox-prev" aria-label="Vorheriges Foto"${prevDis}>←</button><span class="wordmark" style="color:#fff;font-size:22px">${esc(p.filename)}</span><span class="lb-count">${lb.index + 1} / ${lb.list.length}</span><button class="icon-btn lb-top-nav" type="button" data-action="lightbox-next" aria-label="Nächstes Foto"${nextDis}>→</button><button class="icon-btn" type="button" data-close-lightbox aria-label="Schließen">×</button></div>
  <div class="lightbox-body"><div class="lightbox-img"><button class="lb-side prev" type="button" data-action="lightbox-prev" aria-label="Vorheriges Foto"${prevDis}>←</button><img src="${p.preview_url}" alt="${esc(p.filename)}"><button class="lb-side next" type="button" data-action="lightbox-next" aria-label="Nächstes Foto"${nextDis}>→</button></div><aside class="lightbox-meta"><h2>${esc(p.filename.replace(/\.[^.]+$/, ''))}</h2><dl>${p.taken_at ? `<div><dt>Aufnahme</dt><dd>${fmtDateTime(p.taken_at)}</dd></div>` : ''}<div><dt>Ort</dt><dd>${placeText ? esc(placeText) : 'Kein Ort'}</dd></div>${p.lat !== null && p.lat !== undefined ? `<div><dt>Koordinaten</dt><dd>${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</dd></div>` : ''}${p.camera ? `<div><dt>Kamera</dt><dd>${esc(p.camera)}</dd></div>` : ''}<div><dt>Größe</dt><dd>${p.width} × ${p.height} px</dd></div>${tagsHtml}</dl>
  <div class="lightbox-place"><span class="insp-label">Ort ändern</span><div class="lightbox-place-row"><div id="lb-place-search" style="flex:1;min-width:160px"></div><button class="btn btn-light btn-sm" id="lb-place-apply" type="button" disabled>Ort setzen</button></div></div>
  <div class="lightbox-actions"><a class="btn btn-light btn-sm" href="${BASE}/api/photos/${esc(p.id)}/file?kind=original" download="${esc(p.filename)}">Original laden</a><button class="btn btn-light btn-sm" type="button" data-action="delete-photo" data-id="${esc(p.id)}">Foto löschen</button></div></aside></div>`;
  $('#overlays').appendChild(el);
  if (p.ai_status === 'pending' && !(p.scene_tags || []).length) scheduleLightboxAi(el, p.id);
  el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close-lightbox]')) closeLightbox(); });
  const search = createPlaceSearch($('#lb-place-search', el), { placeholder: 'Ort suchen …', onPick: (pl) => { $('#lb-place-apply', el).disabled = !pl; } });
  $('#lb-place-apply', el).addEventListener('click', async () => {
    const pl = search.picked; if (!pl) return;
    const btn = $('#lb-place-apply', el); btn.disabled = true;
    try {
      await api('/api/photos/assign-place', { method: 'POST', body: { photo_ids: [p.id], place: pl, force: true } });
      closeLightbox(); invalidateData(); toast('Ort gespeichert.'); navigate(state.view, state.param, false);
    } catch (err) { btn.disabled = false; toast(err.message || 'Ort konnte nicht gespeichert werden.'); }
  });
}
function lightboxAiHtml(p) {
  const tags = (p.scene_tags || []).map((t) => `<span class="chip tag-chip">${esc(typeof t === 'string' ? t : t.label || '')}</span>`).join('');
  if (tags) return `<div id="lb-ai-wrap"><dt>Bildinhalt</dt><dd><span class="tag-list">${tags}</span></dd></div>`;
  if (p.ai_status === 'pending') return `<div id="lb-ai-wrap"><dt>Bildinhalt</dt><dd class="lb-pending">KI analysiert …</dd></div>`;
  if (p.ai_status === 'error') return `<div id="lb-ai-wrap"><dt>Bildinhalt</dt><dd class="lb-pending">KI-Analyse nicht verfügbar.</dd></div>`;
  return '';
}
function scheduleLightboxAi(el, id) {
  setTimeout(async () => {
    if (!el.isConnected || !state.lightbox) return;
    try {
      const r = await api('/api/photos', { noAuthRedirect: true });
      const fresh = (r.photos || []).find((x) => x.id === id);
      if (!fresh) return;
      const local = findPhotoAny(id); if (local) { local.ai_status = fresh.ai_status; local.scene_tags = fresh.scene_tags || []; }
      if (el.isConnected && state.lightbox) {
        const wrap = el.querySelector('#lb-ai-wrap');
        if (wrap) wrap.outerHTML = lightboxAiHtml(fresh) || '';
        if (fresh.ai_status === 'pending' && !(fresh.scene_tags || []).length) scheduleLightboxAi(el, id);
      }
    } catch {}
  }, 10000);
}
function closeLightbox() { state.lightbox = null; $('#lightbox')?.remove(); clearUIKeys('lightbox'); }
async function deletePhotoFlow(id) {
  const p = findPhotoAny(id); if (!p) return;
  if (!confirm(`Foto „${p.filename}“ löschen?`)) return;
  try {
    const r = await api(`/api/photos/${encodeURIComponent(id)}`, { method: 'DELETE' });
    closeLightbox(); invalidateData();
    toast(r.affected_books?.length ? `Foto gelöscht. Verweise in ${r.affected_books.length} ${r.affected_books.length === 1 ? 'Buch' : 'Alben'} entfernt.` : 'Foto gelöscht.');
    navigate(state.view, state.param, false);
  } catch (err) { toast(err.message || 'Foto konnte nicht gelöscht werden.'); }
}

/* ================= BOOKS ================= */
async function viewBooks() {
  destroyMap();
  const books = await loadBooks(true);
  const filter = `<div class="books-filter" aria-label="Alben filtern"><span class="on">Alle <small>${books.length}</small></span></div>`;
  const grid = books.length ? books.map(bookCardHtml).join('') + `<button class="book-new" type="button" data-action="new-book"><span class="plus">+</span><b>Neues Album</b><small>Leer oder aus Fotos</small></button>` : `<button class="book-new" type="button" data-action="new-book" style="width:min(260px,80%)"><span class="plus">+</span><b>Neues Album</b><small>Leer oder aus Fotos</small></button>`;
  $('#view').innerHTML = `<div class="page"><div class="page-head rise"><div><p class="eyebrow">Alben</p><h1 class="display page-title">Eure Alben</h1></div><div class="head-actions rise rise-1"><button class="btn btn-dark" type="button" data-action="new-book"><span>Neues Album</span><span class="arr">+</span></button></div></div>${books.length ? filter : ''}<div class="books-grid books-grid--all rise rise-1">${grid}</div></div>`;
}
async function openNewBook(restoreDraft = null) {
  let photos = null;
  try { photos = await loadPhotos(true); } catch {}
  const hasPhotos = Array.isArray(photos) ? photos.length > 0 : ((state.home?.stats?.photos ?? state.photos?.length ?? 0) > 0);
  const draft = restoreDraft || readUI().newBook || null;
  closeOverlays();
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'newbook-modal';
  layer.innerHTML = `<div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="newbook-title">
    <div class="modal-head"><div><p class="eyebrow">Neues Album</p><h2 class="display" id="newbook-title">Ein neues Album.</h2></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen">×</button></div>
    <form class="form-grid" id="newbook-form">
      <div class="form-field"><label for="nb-title">Titel</label><input class="input" id="nb-title" type="text" placeholder="z. B. Sommer in Slowenien" required maxlength="160"></div>
      <div class="form-row"><div class="form-field"><label for="nb-sub">Untertitel</label><input class="input" id="nb-sub" type="text" maxlength="200"></div><div class="form-field"><label for="nb-format">Format</label><select class="input" id="nb-format"><option value="21x28">21 × 28 cm</option><option value="21x21">21 × 21 cm</option><option value="28x28">28 × 28 cm</option></select></div></div>
      <div class="form-field"><label>Start</label><div class="choice-row" id="nb-start"><button type="button" class="choice on" data-start="empty"><b>Leer starten</b><small>Mit einer leeren Seite beginnen.</small></button><button type="button" class="choice" data-start="suggest" ${hasPhotos ? '' : 'disabled'}><b>Aus Fotos vorschlagen</b><small>Fotos auswählen und Seiten anlegen lassen.</small></button></div></div>
      <div class="form-row" id="nb-suggest" hidden><div class="form-field"><label for="nb-from">Von</label><input class="input" id="nb-from" type="date"></div><div class="form-field"><label for="nb-to">Bis</label><input class="input" id="nb-to" type="date"></div></div>
      <div class="form-field" id="nb-target-wrap" hidden><label for="nb-target">Fotos im Album (ca.)</label><input class="input" id="nb-target" type="number" min="4" max="300" value="32"></div>
    </form>
    <div class="modal-foot"><span class="fine" id="newbook-error"></span><div style="display:flex;align-items:center;gap:16px"><button type="button" class="text-link" data-close-overlay>Abbrechen</button><button type="button" class="btn btn-dark" id="newbook-create"><span>Album anlegen</span><span class="arr">→</span></button></div></div>
  </div>`;
  $('#overlays').appendChild(layer);
  let start = draft?.start === 'suggest' && hasPhotos ? 'suggest' : 'empty';
  if (draft) {
    const setVal = (sel, v) => { const el = $(sel, layer); if (el && v !== undefined && v !== null) el.value = String(v); };
    setVal('#nb-title', draft.title || '');
    setVal('#nb-sub', draft.subtitle || '');
    setVal('#nb-format', FORMATS[draft.format] ? draft.format : '21x28');
    setVal('#nb-from', draft.from || '');
    setVal('#nb-to', draft.to || '');
    setVal('#nb-target', draft.target || 32);
  }
  const startRow = $('#nb-start', layer);
  startRow.querySelectorAll('.choice').forEach((x) => x.classList.toggle('on', x.dataset.start === start));
  $('#nb-suggest', layer).hidden = start !== 'suggest';
  $('#nb-target-wrap', layer).hidden = start !== 'suggest';
  const persistDraft = () => writeUI({ newBook: {
    title: $('#nb-title', layer).value, subtitle: $('#nb-sub', layer).value, format: $('#nb-format', layer).value,
    start, from: $('#nb-from', layer).value, to: $('#nb-to', layer).value, target: $('#nb-target', layer).value || '32',
  } });
  startRow.querySelectorAll('.choice').forEach((b) => b.addEventListener('click', () => {
    if (b.disabled) return;
    startRow.querySelectorAll('.choice').forEach((x) => x.classList.remove('on')); b.classList.add('on'); start = b.dataset.start;
    const showSuggest = start === 'suggest';
    $('#nb-suggest', layer).hidden = !showSuggest; $('#nb-target-wrap', layer).hidden = !showSuggest;
    persistDraft();
  }));
  for (const sel of ['#nb-title', '#nb-sub', '#nb-format', '#nb-from', '#nb-to', '#nb-target']) {
    $(sel, layer)?.addEventListener('input', persistDraft);
    $(sel, layer)?.addEventListener('change', persistDraft);
  }
  persistDraft();
  layer.addEventListener('click', (e) => { if (e.target === layer || e.target.closest('[data-close-overlay]')) closeOverlays(); });
  $('#newbook-form', layer).addEventListener('submit', (e) => e.preventDefault());
  $('#newbook-create', layer).addEventListener('click', async () => {
    const title = $('#nb-title', layer).value.trim();
    if (!title) { $('#nb-title', layer).focus(); return; }
    const btn = $('#newbook-create', layer); btn.disabled = true;
    const body = { title, subtitle: $('#nb-sub', layer).value.trim(), format: $('#nb-format', layer).value, start };
    if (start === 'suggest') { body.from = $('#nb-from', layer).value || null; body.to = $('#nb-to', layer).value || null; body.target = Number($('#nb-target', layer).value) || 32; }
    try {
      const r = await api('/api/books', { method: 'POST', body });
      closeOverlays(); invalidateData();
      await navigate('editor', r.book.id);
    } catch (err) { $('#newbook-error', layer).textContent = err.message || 'Album konnte nicht angelegt werden.'; btn.disabled = false; }
  });
  setTimeout(() => $('#nb-title', layer)?.focus(), 40);
  layer.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.shiftKey) { e.preventDefault(); $('#newbook-create', layer)?.click(); } });
}
function closeOverlays() {
  if (state.nc) state.nc = null;
  $$('#overlays .modal-layer').forEach((m) => m.remove());
  closeLightbox();
  $('#upload-modal')?.remove();
  clearUIKeys('upload', 'place', 'nc', 'newBook', 'bulkPlace', 'addAlbum', 'rebuild');
}

/* ================= MAP ================= */
function destroyMap() {
  if (state.map) { try { state.map.remove(); } catch {} state.map = null; }
}
let countriesGeoPromise = null;
function loadCountriesGeo() {
  if (!countriesGeoPromise) {
    countriesGeoPromise = fetch(BASE + '/assets/countries-50m.geo.json', { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error('Weltkugel-Daten konnten nicht geladen werden.'); return r.json(); })
      .catch((err) => { countriesGeoPromise = null; throw err; });
  }
  return countriesGeoPromise;
}
function placeListHtml(places) {
  return places.length ? places.map((pl, i) => `<button class="place${i === 0 ? ' on' : ''}" type="button" data-action="map-place" data-name="${esc(pl.name)}"><span class="place-no">${pl.count}</span><span class="place-txt"><b>${esc(pl.name)}</b><small>${esc(pl.country || '')}</small></span><img class="place-thumb" src="${esc(pl.thumb_url)}" alt=""></button>`).join('') : `<p class="side-copy">Keine Fotos mit Ortsdaten.</p>`;
}
function showMapFallback(message) {
  const ld = $('#globe-loading'); if (ld) ld.remove();
  const fb = $('#globe-fallback'); if (fb) { const t = $('#globe-fallback-text'); if (t) t.textContent = message || 'Die Karte konnte nicht geladen werden.'; fb.style.display = 'flex'; }
}
async function viewMap() {
  destroyMap();
  $('#view').innerHTML = `<div class="map-page"><div class="map-stage"><div class="globe-wrap"><div id="globe" aria-label="Weltkugel"></div><div class="globe-loading" id="globe-loading"><span class="globe-spinner" aria-hidden="true"></span><span>Weltkugel wird geladen …</span></div><div class="globe-fallback" id="globe-fallback"><span id="globe-fallback-text">Die Karte konnte nicht geladen werden.</span><button class="text-link" type="button" id="globe-retry">Erneut versuchen</button></div></div><div class="map-chips" id="map-chips"></div><div class="map-legend"><i></i> Ziehen zum Drehen · Scrollen zum Zoomen</div><div class="globe-controls" role="group" aria-label="Kartensteuerung"><button id="globe-in" type="button" aria-label="Hineinzoomen">+</button><button id="globe-out" type="button" aria-label="Herauszoomen">−</button><button id="globe-reset" class="reset" type="button" aria-label="Ansicht zurücksetzen">⌂</button></div></div><aside class="map-side"><p class="eyebrow">Orte</p><h2 class="display side-title">Wo wir<br><em>waren.</em></h2><div class="place-list" id="place-list"><p class="side-copy">Orte werden geladen …</p></div></aside></div>`;
  $('#globe-retry')?.addEventListener('click', () => { if (state.view === 'map') viewMap(); });
  try {
    const [data, geo] = await Promise.all([api('/api/map'), loadCountriesGeo()]);
    if (state.view !== 'map' || !$('#globe')) return;
    const places = (data.places || []).slice().sort((a, b) => b.count - a.count);
    state.mapPlaces = places;
    const chips = $('#map-chips'); if (chips) chips.innerHTML = `<span class="chip">${places.length} ${places.length === 1 ? 'Ort' : 'Orte'}</span>`;
    const list = $('#place-list'); if (list) list.innerHTML = placeListHtml(places);
    initMap(places, geo);
  } catch (err) {
    if (state.view !== 'map' || !$('#globe')) return;
    showMapFallback(err?.message || 'Die Karte konnte nicht geladen werden.');
    const list = $('#place-list'); if (list) list.innerHTML = `<p class="side-copy">Orte konnten nicht geladen werden.</p>`;
  }
}
function initMap(places, geo) {
  destroyMap();
  const el = $('#globe'); if (!el) return;
  if (!window.maplibregl) { showMapFallback('WebGL wird für die Weltkugel benötigt.'); return; }
  const isMobile = window.innerWidth < 700;
  const homeView = { center: [12, 32], zoom: isMobile ? 1.3 : 1.75 };
  let map;
  try {
    map = new maplibregl.Map({
      container: el, center: homeView.center, zoom: homeView.zoom, minZoom: 0.6, maxZoom: 12, attributionControl: false,
      dragRotate: true, pitchWithRotate: false, touchPitch: false, antialias: true,
      style: {
        version: 8, projection: { type: 'globe' },
        sources: { countries: { type: 'geojson', data: geo } },
        layers: [
          { id: 'background', type: 'background', paint: { 'background-color': '#e9e4d8' } },
          { id: 'countries-fill', type: 'fill', source: 'countries', paint: { 'fill-color': '#143c4b', 'fill-opacity': 1 } },
          { id: 'countries-line', type: 'line', source: 'countries', paint: { 'line-color': 'rgba(233,228,216,.32)', 'line-width': 0.55 } },
        ],
        sky: { 'sky-color': '#e9e4d8', 'horizon-color': '#f5f2ec', 'fog-color': '#e9e4d8', 'sky-horizon-blend': 0.55, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.6, 'atmosphere-blend': 1 },
      },
    });
  } catch (err) { showMapFallback('Die Weltkugel konnte nicht dargestellt werden.'); return; }
  state.map = map;
  const markerList = [];
  let readyFallback = null;
  const hideLoader = () => {
    clearTimeout(readyFallback);
    if (state.map === map) { const ld = $('#globe-loading'); if (ld) ld.classList.add('hidden'); }
  };
  readyFallback = setTimeout(() => { if (state.map === map && !map.loaded()) showMapFallback('Die Weltkugel lädt zu lange. Bitte erneut versuchen.'); }, 20000);
  map.once('remove', () => clearTimeout(readyFallback));
  let labelRaf = null;
  function scheduleLabels() {
    if (labelRaf !== null || state.map !== map) return;
    labelRaf = requestAnimationFrame(() => {
      labelRaf = null;
      if (state.map !== map) return;
      el.dataset.zoom = map.getZoom().toFixed(2);
      updateLabels();
    });
  }
  function updateLabels() {
    if (state.map !== map) return;
    const cr = el.getBoundingClientRect();
    const activeName = el.querySelector('.gpin.active')?.dataset.name || null;
    const items = [];
    for (const m of markerList) {
      const pr = m.pin.getBoundingClientRect();
      const big = m.pin.classList.contains('big');
      const labelW = Math.max(84, m.name.length * 6.3 + String(m.count).length * 6.6 + 50);
      const left = pr.left + (big ? 40 : 18);
      const top = pr.top + (big ? 3 : -9);
      const cx = pr.left + pr.width / 2, cy = pr.top + pr.height / 2;
      items.push({
        m, active: m.name === activeName, big,
        box: { left, top, right: left + labelW, bottom: top + 26 },
        visible: cx > cr.left - 40 && cx < cr.right + 40 && cy > cr.top - 40 && cy < cr.bottom + 40,
      });
    }
    // Priority: active place first, then big marker, then more photos first.
    items.sort((a, b) => Number(b.active) - Number(a.active) || Number(b.big) - Number(a.big) || b.m.count - a.m.count || a.m.name.localeCompare(b.m.name));
    const placed = [];
    for (const it of items) {
      let ok = it.visible;
      if (ok) {
        for (const b of placed) {
          if (!(it.box.right + 6 < b.left || it.box.left - 6 > b.right || it.box.bottom + 4 < b.top || it.box.top - 4 > b.bottom)) { ok = false; break; }
        }
      }
      it.m.pin.classList.toggle('lbl', ok);
      if (ok) placed.push(it.box);
    }
  }
  function zoomForPlace(p) {
    let minDeg = Infinity;
    for (const q of places) {
      if (q.name === p.name) continue;
      const dLon = (q.lon - p.lon) * Math.cos((p.lat + q.lat) / 2 * Math.PI / 180);
      minDeg = Math.min(minDeg, Math.hypot(dLon, q.lat - p.lat));
    }
    if (!Number.isFinite(minDeg)) return 6.5;
    const z = Math.log2(150 * 360 / (512 * Math.max(0.03, minDeg)));
    return Math.max(4.6, Math.min(11.5, Math.round(z * 10) / 10));
  }
  function selectPlace(name, fly) {
    $$('.place').forEach((b) => b.classList.toggle('on', b.dataset.name === name));
    $$('.gpin').forEach((g) => g.classList.toggle('active', g.dataset.name === name));
    scheduleLabels();
    if (!fly) return;
    const p = places.find((x) => x.name === name); if (!p) return;
    map.flyTo({ center: [p.lon, p.lat], zoom: zoomForPlace(p), speed: 1.25, curve: 1.3, essential: true });
  }
  places.forEach((p, i) => {
    const wrap = document.createElement('div'); wrap.className = 'gpin-wrap';
    const pin = document.createElement('div'); pin.className = 'gpin' + (i === 0 ? ' big' : ''); pin.dataset.name = p.name; pin.innerHTML = `${i === 0 ? p.count : ''}<em>${esc(p.name)} · ${p.count}</em>`;
    wrap.appendChild(pin);
    pin.addEventListener('click', (ev) => { ev.stopPropagation(); selectPlace(p.name, true); });
    new maplibregl.Marker({ element: wrap, anchor: 'center' }).setLngLat([p.lon, p.lat]).addTo(map);
    markerList.push({ name: p.name, count: p.count, lon: p.lon, lat: p.lat, pin });
  });
  map.once('load', () => {
    if (state.map !== map) return;
    clearTimeout(readyFallback);
    try { map.setProjection({ type: 'globe' }); } catch {}
    if (places[0]) selectPlace(places[0].name, false);
    el.dataset.zoom = map.getZoom().toFixed(2);
    updateLabels();
    map.resize();
    setTimeout(hideLoader, 200);
  });
  map.on('idle', hideLoader);
  map.on('error', (e) => {
    if (state.map !== map) return;
    console.warn('[map]', e?.error?.message || e);
    if (!map.loaded()) showMapFallback('Die Weltkugel konnte nicht dargestellt werden.');
  });
  map.on('movestart', () => { el.dataset.moving = '1'; });
  map.on('moveend', () => { delete el.dataset.moving; scheduleLabels(); });
  map.on('zoom', scheduleLabels);
  map.on('move', scheduleLabels);
  $('#globe-in')?.addEventListener('click', () => map.zoomIn({ duration: 450 }));
  $('#globe-out')?.addEventListener('click', () => map.zoomOut({ duration: 450 }));
  $('#globe-reset')?.addEventListener('click', () => { map.flyTo({ center: homeView.center, zoom: homeView.zoom, speed: 0.9, essential: true }); if (places[0]) selectPlace(places[0].name, false); });
  // Sidebar clicks are handled globally via data-action map-place.
  state.mapSelect = selectPlace;
}

/* ================= TIMELINE ================= */
function renderPhotoTile(p, cls = '') {
  const ar = p.width && p.height ? `${p.width}/${p.height}` : '4/3';
  const place = p.place_city || '';
  return `<button class="tl-item ${cls}" type="button" data-action="open-photo" data-id="${esc(p.id)}"><img src="${p.preview_url}" alt="${esc(p.filename)}" style="aspect-ratio:${ar}" loading="lazy"><figcaption><b>${esc(place || p.filename.replace(/\.[^.]+$/, ''))}</b><span>${p.taken_at ? fmtDate(p.taken_at, true) : ''}</span></figcaption></button>`;
}
async function viewTimeline() {
  destroyMap();
  const photos = await loadPhotos(true);
  const dated = photos.filter((p) => p.taken_at);
  const undated = photos.filter((p) => !p.taken_at);
  if (!dated.length) {
    $('#view').innerHTML = `<div class="page"><div class="page-head"><div><p class="eyebrow">Chronik</p><h1 class="display page-title">Zeitstrahl</h1></div></div><div class="empty-state"><h2>Noch keine Fotos mit Datum.</h2><p>Fotos mit Aufnahmedatum erscheinen hier.</p><button class="btn btn-dark" type="button" data-action="pick-photos"><span>Fotos auswählen</span><span class="arr">+</span></button></div></div>`;
    return;
  }
  const times = dated.map((p) => parseDate(p.taken_at)).filter(Boolean);
  const minYear = Math.min(...times.map((d) => d.getFullYear()));
  const maxYear = Math.max(...times.map((d) => d.getFullYear()));
  const DOM_START = Date.UTC(minYear, 0, 1);
  const DOM_END = Date.UTC(maxYear + 1, 0, 1);
  const groups = new Map();
  for (const p of dated) {
    const d = parseDate(p.taken_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const groupList = [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  const blocksHtml = groupList.map(([key, items]) => {
    const [y, m] = key.split('-').map(Number);
    const start = Date.UTC(y, m - 1, 1), end = Date.UTC(y, m, 0, 23, 59, 59);
    const places = [...new Set(items.map((p) => p.place_city).filter(Boolean))];
    const classes = ['s7', 's5', 's4', 's4', 's4', 's4', 's4'];
    return `<section class="year-block" data-start="${start}" data-end="${end}" data-count="${items.length}"><div class="year-num">${y}<small>${MONTHS[m - 1]}</small></div><div><div class="month-head"><h2>${MONTHS[m - 1]}</h2><span>${items.length} ${items.length === 1 ? 'Foto' : 'Fotos'}${places.length ? ' · ' + esc(places.slice(0, 3).join(', ')) : ''}</span></div><div class="tl-grid">${items.map((p, i) => renderPhotoTile(p, classes[i % classes.length])).join('')}</div></div></section>`;
  }).join('');
  const undatedHtml = undated.length ? `<section class="tl-undated"><h2>Ohne Datum</h2><div class="tl-grid">${undated.slice(0, 24).map((p) => renderPhotoTile(p, 's4')).join('')}</div></section>` : '';
  $('#view').innerHTML = `<main class="timeline" id="timeline" data-start="${DOM_START}" data-end="${DOM_END}"><div class="tl-head"><p class="eyebrow">Chronik</p><h1 class="display page-title">Zeitstrahl</h1></div><div class="scrubber-shell"><div class="scrubber-head"><span class="eyebrow">Zeitraum</span><span class="scrubber-status" id="scrubber-status"></span><button class="scrubber-reset" id="scrubber-reset" type="button" hidden>Alles anzeigen</button></div><div class="scrubber" id="scrubber" tabindex="0" role="application" aria-label="Zeitleiste"><div class="scrubber-bars" id="scrubber-bars" aria-hidden="true"></div><div class="scrub-window" id="scrub-window"><span class="scrub-handle l" data-handle="l"></span><span class="scrub-handle r" data-handle="r"></span></div><div class="scrubber-axis" id="scrubber-axis" aria-hidden="true"></div></div><div class="scrub-hint"><span>Griff ziehen · Mausrad zoomt</span></div></div><div class="tl-list">${blocksHtml}</div><div class="scrub-empty">Keine Fotos in diesem Zeitraum.</div>${undatedHtml}</main>`;
  state.timeline = { photos: dated, DOM_START, DOM_END, total: dated.length };
  initTimeline();
}
function initTimeline() {
  const root = $('#timeline'); if (!root) return;
  const { DOM_START, DOM_END, total, photos } = state.timeline;
  const track = $('#scrubber'), winEl = $('#scrub-window'), bars = $('#scrubber-bars'), axis = $('#scrubber-axis'), statusEl = $('#scrubber-status'), resetBtn = $('#scrubber-reset');
  const blocks = $$('.year-block', root);
  const DAY = 86400000, YEAR = 365.25 * DAY, DOM_SPAN = DOM_END - DOM_START, MIN_SPAN = Math.min(DOM_SPAN, Math.max(14 * DAY, DOM_SPAN / 400));
  let win = { start: DOM_START, end: DOM_END };
  // density bars
  const spanMonths = Math.max(1, Math.round((DOM_END - DOM_START) / (30.44 * DAY)));
  const maxBins = Math.min(120, Math.max(24, Math.floor(track.clientWidth / 9)));
  const binCount = Math.min(spanMonths, maxBins);
  const binSize = DOM_SPAN / binCount;
  const counts = new Array(binCount).fill(0);
  for (const p of photos) { const t = parseDate(p.taken_at)?.getTime(); if (t === null || t === undefined) continue; const i = Math.min(binCount - 1, Math.max(0, Math.floor((t - DOM_START) / binSize))); counts[i]++; }
  const maxCount = Math.max(1, ...counts);
  bars.innerHTML = counts.map((c) => `<i class="${c >= maxCount * 0.6 ? 'peak' : ''}" style="height:${c ? Math.round(10 + 90 * Math.sqrt(c / maxCount)) : 3}%"></i>`).join('');
  // ticks
  const spanYears = DOM_SPAN / YEAR;
  function addTick(t, label, first, last) {
    const p = Math.max(0, Math.min(100, (t - DOM_START) / DOM_SPAN * 100));
    const tick = document.createElement('i'); tick.style.left = p + '%'; axis.appendChild(tick);
    const lab = document.createElement('span'); lab.textContent = label; lab.style.left = p + '%'; if (first) { lab.classList.add('first'); lab.style.left = '0%'; } if (last) { lab.classList.add('last'); lab.style.left = '100%'; }
    axis.appendChild(lab);
  }
  if (spanYears >= 2) {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
    const maxTicks = Math.max(4, Math.floor((track.clientWidth || 900) / 74));
    let step = steps[steps.length - 1]; for (const s of steps) { if (spanYears / s <= maxTicks) { step = s; break; } }
    const sy = new Date(DOM_START).getUTCFullYear(), ey = new Date(DOM_END).getUTCFullYear();
    const first = Math.ceil(sy / step) * step;
    let any = false;
    for (let y = first; y <= ey; y += step) { const t = Date.UTC(y, 0, 1); if (t < DOM_START || t > DOM_END) continue; addTick(t, String(y), !any, false); any = true; }
    if (!any) { addTick(DOM_START, String(sy), true, false); addTick(DOM_END, String(ey), false, true); }
  } else {
    const months = Math.max(1, Math.round(spanYears * 12));
    const mstep = [1, 2, 3, 6, 12].find((s) => months / s <= Math.max(4, Math.floor(track.clientWidth / 74))) || 12;
    const d0 = new Date(DOM_START); const mi = d0.getUTCFullYear() * 12 + d0.getUTCMonth(); const n = Math.floor(months / mstep);
    for (let j = 0; j <= n; j++) { const idx = mi + j * mstep; const y = Math.floor(idx / 12), m = idx % 12; const t = Math.max(DOM_START, Math.min(DOM_END, Date.UTC(y, m, 1))); if (t > DOM_END) break; addTick(t, mstep >= 12 ? String(y) : `${MONTHS_SHORT[m]} ${String(y).slice(2)}`, j === 0, false); }
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = (t) => { const d = new Date(t); return `${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  function setWindow(s, e) {
    let span = e - s;
    if (span >= DOM_SPAN - 1000) { win.start = DOM_START; win.end = DOM_END; return; }
    span = clamp(span, MIN_SPAN, DOM_SPAN); s = clamp(s, DOM_START, DOM_END - span); win.start = s; win.end = s + span;
  }
  function render() {
    const full = win.start <= DOM_START + 1000 && win.end >= DOM_END - 1000;
    const ls = (win.start - DOM_START) / DOM_SPAN, le = (win.end - DOM_START) / DOM_SPAN;
    winEl.style.left = (ls * 100) + '%'; winEl.style.width = Math.max(0.6, (le - ls) * 100) + '%';
    let count = 0;
    for (const b of blocks) { const bs = +b.dataset.start, be = +b.dataset.end; const vis = win.start <= be && win.end >= bs; b.hidden = !vis; if (vis) count += +b.dataset.count || 0; }
    $$('.scrub-empty', root).forEach((e) => e.style.display = count === 0 ? 'block' : 'none');
    statusEl.textContent = full ? `Alle Jahre · ${total} Fotos` : `${fmt(win.start)} – ${fmt(win.end)} · ${count} ${count === 1 ? 'Foto' : 'Fotos'}`;
    resetBtn.hidden = full;
  }
  const timeAt = (clientX) => { const r = track.getBoundingClientRect(); return DOM_START + clamp((clientX - r.left) / r.width, 0, 1) * DOM_SPAN; };
  function scrollToBlock(t) {
    const visible = blocks.filter((b) => !b.hidden);
    if (!visible.length) return;
    let best = null, bestD = Infinity;
    for (const b of visible) {
      const bs = +b.dataset.start, be = +b.dataset.end;
      const d = t < bs ? bs - t : t > be ? t - be : 0;
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best) best.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function jumpTo(t) {
    const curSpan = win.end - win.start;
    const full = curSpan >= DOM_SPAN - 1000;
    const span = clamp(full ? Math.max(MIN_SPAN, DOM_SPAN * 0.2) : curSpan, MIN_SPAN, DOM_SPAN);
    setWindow(t - span / 2, t + span / 2); render();
    scrollToBlock(t);
  }
  let drag = null;
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const handle = e.target.closest('.scrub-handle');
    const full = win.end - win.start >= DOM_SPAN - 1000;
    const onWindow = !!e.target.closest('.scrub-window');
    const mode = handle ? handle.dataset.handle : (onWindow && !full ? 'move' : 'jump');
    e.preventDefault();
    if (mode === 'jump') { jumpTo(timeAt(e.clientX)); return; }
    track.setPointerCapture?.(e.pointerId);
    drag = { mode, x: e.clientX, start: win.start, end: win.end, span: win.end - win.start };
    winEl.classList.add('dragging'); render();
  });
  track.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.x) / track.clientWidth * DOM_SPAN;
    if (drag.mode === 'move') setWindow(drag.start + dx, drag.end + dx);
    else if (drag.mode === 'l') setWindow(clamp(drag.start + dx, DOM_START, drag.end - MIN_SPAN), drag.end);
    else if (drag.mode === 'r') setWindow(drag.start, clamp(drag.end + dx, drag.start + MIN_SPAN, DOM_END));
    render();
  });
  const endDrag = () => { if (!drag) return; drag = null; winEl.classList.remove('dragging'); if (win.end - win.start >= DOM_SPAN - 1000) { win.start = DOM_START; win.end = DOM_END; } render(); scrollToBlock((win.start + win.end) / 2); };
  track.addEventListener('pointerup', endDrag); track.addEventListener('pointercancel', endDrag);
  track.addEventListener('wheel', (e) => {
    e.preventDefault(); const anchor = timeAt(e.clientX), span = win.end - win.start; const factor = e.deltaY > 0 ? 1.22 : 0.82; const newSpan = clamp(span * factor, MIN_SPAN, DOM_SPAN); const frac = (anchor - win.start) / span; const s = anchor - frac * newSpan; setWindow(s, s + newSpan); render();
  }, { passive: false });
  track.addEventListener('keydown', (e) => {
    const span = win.end - win.start; let used = true;
    if (e.key === 'ArrowLeft') setWindow(win.start - span * (e.shiftKey ? 0.2 : 0.05), win.end - span * (e.shiftKey ? 0.2 : 0.05));
    else if (e.key === 'ArrowRight') setWindow(win.start + span * (e.shiftKey ? 0.2 : 0.05), win.end + span * (e.shiftKey ? 0.2 : 0.05));
    else if (e.key === '+' || e.key === '=') { const c = (win.start + win.end) / 2, ns = Math.max(MIN_SPAN, span * 0.8); setWindow(c - ns / 2, c + ns / 2); }
    else if (e.key === '-' || e.key === '_') { const c = (win.start + win.end) / 2, ns = Math.min(DOM_SPAN, span * 1.25); setWindow(c - ns / 2, c + ns / 2); }
    else if (e.key === 'Home') setWindow(DOM_START, DOM_START + span);
    else if (e.key === 'End') setWindow(DOM_END - span, DOM_END);
    else used = false;
    if (used) { e.preventDefault(); render(); }
  });
  resetBtn.addEventListener('click', () => { win.start = DOM_START; win.end = DOM_END; render(); });
  render();
}

/* ================= BOOK PAGE RENDERING (Edit + Reader + Print) ================= */
/* ================= BUCHRENDERER (gemeinsame Geometrie mit Server/PDF) ================= */
function hexLum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  return (((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) / 255;
}
function inkForBg(bg) { return hexLum(bg) > 0.55 ? '#17212b' : '#f8f5ee'; }
function cqw(mm, F) { return +(mm / F.w * 100).toFixed(4); }
function pct(v, total) { return (v / total * 100).toFixed(4) + '%'; }
function joinDe(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' und ' + a[a.length - 1]; }

function titleMarkup(text, italicLast = false) {
  const raw = String(text || '');
  if (!italicLast) return esc(raw);
  const m = raw.match(/^([\s\S]*?)(\S+)(\s*)$/);
  if (!m) return esc(raw);
  return `${esc(m[1])}<em>${esc(m[2])}</em>${esc(m[3])}`;
}
function pageGroup(kind) { return kind === 'inner' ? 'inner' : 'cover'; }
function effectivePageBg(page, kind, book) {
  if (page && page.background) return page.background;
  if (kind === 'inner') return book.background || DEFAULT_PAGE_BG;
  return DEFAULT_COVER_BG;
}
function slotImgStyleFor(photo, rect, s) {
  const box = slotImageBox(photo.width || 4, photo.height || 3, rect.w, rect.h, s);
  return `width:${(box.dw / rect.w * 100).toFixed(4)}%;height:${(box.dh / rect.h * 100).toFixed(4)}%;left:${(box.left / rect.w * 100).toFixed(4)}%;top:${(box.top / rect.h * 100).toFixed(4)}%;`;
}
function pageRender(page, kind, book, opts = {}) {
  const group = pageGroup(kind);
  const layout = normalizeLayout(page.layout, group);
  const F = formatOf(book.format);
  const slots = normalizeSlots({ layout, slots: page.slots, slots_json: page.slots_json, photo_id: page.photo_id, photo_id_2: page.photo_id_2, photo_id_3: page.photo_id_3 }, group);
  const title = String(page.title || '');
  const caption = String(page.caption || '');
  const geom = pageGeometry(layout, book.format, book.gap, { title, caption }, group);
  const bg = effectivePageBg(page, kind, book);
  const ink = inkForBg(bg);
  const isCoverGroup = group === 'cover';
  const font = FONTS[book.font] ? book.font : 'serif';
  const q = opts.q === 'thumb' ? 'thumb' : 'preview';
  const edit = !!opts.edit;
  const italicLast = isCoverGroup && font === 'serif';
  const darkBg = hexLum(bg) <= 0.55;
  const classes = ['book-page', `layout-${layout}`, kind === 'inner' ? 'page-inner' : (kind === 'cover' ? 'page-cover' : 'page-back')];
  if (darkBg) classes.push('page-dark');
  if (opts.extraClass) classes.push(opts.extraClass);
  let html = `<div class="${classes.join(' ')}" data-layout="${layout}" style="background:${bg};color:${ink};aspect-ratio:${F.w}/${F.h}">`;

  // Slots
  geom.slots.forEach((r, i) => {
    const s = slots[i];
    const photo = s ? photoById(s.photo_id) : null;
    const pos = `left:${pct(r.x, F.w)};top:${pct(r.y, F.h)};width:${pct(r.w, F.w)};height:${pct(r.h, F.h)};`;
    if (s && photo) {
      const loading = opts.eager ? 'eager' : 'lazy';
      html += `<div class="bp-slot" data-slot="${i}" style="${pos}"><img src="${photoSrc(photo, q)}" alt="" draggable="false" loading="${loading}" decoding="async" style="${slotImgStyleFor(photo, r, s)}"></div>`;
    } else {
      html += `<div class="bp-slot empty" data-slot="${i}" style="${pos}">${edit ? '<span class="bp-empty">Foto wählen</span>' : ''}</div>`;
    }
  });

  const titleBaseStyle = (sizeMm, lineHeight) => `font-family:${FONTS[font].css};font-weight:${font === 'sans' ? 600 : 400};letter-spacing:${font === 'sans' ? '-.035em' : '-.02em'};font-size:${cqw(sizeMm, F)}cqw;line-height:${lineHeight};`;

  if (geom.overlay && (title.trim() || caption.trim())) {
    html += `<div class="bp-overlay" aria-hidden="true"></div>`;
    const m = geom.margin;
    html += `<div class="bp-layer bp-overlay-copy" style="left:${pct(m, F.w)};right:${pct(m, F.w)};bottom:${pct(m, F.h)};align-items:flex-start;text-align:left;">`;
    if (title.trim()) html += `<div class="bp-title" style="color:#fff;${titleBaseStyle(geom.overlay.titleMm, 1.02)}">${titleMarkup(title, italicLast)}</div>`;
    if (caption.trim()) {
      const mt = title.trim() ? `margin-top:${cqw(geom.overlay.captionMm * 0.45, F)}cqw;` : '';
      html += `<div class="bp-caption" style="${mt}color:#fff;opacity:.88;font-family:var(--sans);font-size:${cqw(geom.overlay.captionMm, F)}cqw;line-height:1.38;white-space:pre-wrap;">${esc(caption)}</div>`;
    }
    html += '</div>';
  } else if (geom.textBox && (title.trim() || caption.trim())) {
    const T = geom.textBox;
    const align = T.align || 'left';
    const items = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
    html += `<div class="bp-layer" style="left:${pct(T.x, F.w)};top:${pct(T.y, F.h)};width:${pct(T.w, F.w)};height:${pct(T.h, F.h)};justify-content:center;align-items:${items};text-align:${align};color:${ink};">`;
    if (title.trim()) html += `<div class="bp-title" style="${titleBaseStyle(T.titleMm, 1.0)}">${titleMarkup(title, italicLast)}</div>`;
    if (caption.trim()) {
      const mt = title.trim() ? `margin-top:${cqw(3.2 * geom.u, F)}cqw;` : '';
      html += `<div class="bp-caption" style="${mt}font-family:var(--sans);font-size:${cqw(T.captionMm, F)}cqw;line-height:1.42;opacity:.8;white-space:pre-wrap;">${esc(caption)}</div>`;
    }
    html += '</div>';
  } else if (geom.titleBand || geom.captionBand) {
    if (geom.titleBand && title.trim()) {
      const tb = geom.titleBand;
      html += `<div class="bp-layer bp-title-band" style="left:${pct(tb.x, F.w)};top:${pct(tb.y, F.h)};width:${pct(tb.w, F.w)};color:${ink};${titleBaseStyle(tb.fontMm, 1.02)}">${titleMarkup(title, false)}</div>`;
    }
    if (geom.captionBand && caption.trim()) {
      const cb = geom.captionBand;
      const lh = (cb.lineHeightMm / cb.fontMm).toFixed(3);
      html += `<div class="bp-layer bp-caption-band" style="left:${pct(cb.x, F.w)};top:${pct(cb.y, F.h)};width:${pct(cb.w, F.w)};color:${ink};font-family:var(--sans);font-size:${cqw(cb.fontMm, F)}cqw;line-height:${lh};opacity:.82;-webkit-line-clamp:${geom.capLines};">${esc(caption)}</div>`;
    }
  }
  html += '</div>';
  return html;
}

function coverObjectFromBook(book) {
  const layout = normalizeLayout(book.cover_layout || 'tvoll', 'cover');
  return {
    id: 'cover', kind: 'cover', layout, title: book.title || '', caption: book.subtitle || '',
    background: book.cover_background || '',
    slots: normalizeSlots({ layout, slots: book.cover_slots, slots_json: book.cover_slots_json, photo_id: book.cover_photo_id }, 'cover'),
  };
}
function backObjectFromBook(book) {
  const layout = normalizeLayout(book.back_layout || 'ttext', 'cover');
  return {
    id: 'back', kind: 'back', layout, title: book.back_title || '', caption: book.back_text || '',
    background: book.back_background || '',
    slots: normalizeSlots({ layout, slots: book.back_slots, slots_json: book.back_slots_json, photo_id: book.back_photo_id }, 'cover'),
  };
}

/* ================= EDITOR ================= */
function clonePageObj(p) { return { ...p, slots: (p.slots || []).map((s) => (s ? { ...s } : null)) }; }
function snapshotEditorState(ed = editorState()) {
  if (!ed) return null;
  return { book: { ...ed.book }, cover: clonePageObj(ed.cover), back: clonePageObj(ed.back), pages: ed.pages.map(clonePageObj) };
}
function editorState() { return state.editor; }
function newEditorPageId() { return 'pg_' + crypto.randomUUID(); }
function newEdPage(layout = 'leer') {
  const L = LAYOUTS[layout] || LAYOUTS.leer;
  return { id: newEditorPageId(), kind: 'inner', layout: L.group === 'inner' ? layout : 'leer', title: '', caption: '', background: '', auto: false, slots: Array(L.group === 'inner' ? L.n : 0).fill(null) };
}
function makeSlot(photo) {
  return { photo_id: photo.id, z: 1, x: 0.5, y: ((photo.height || 1) > (photo.width || 1)) ? 0.38 : 0.45, whole: false };
}
function pageObjectByAbs(ed, abs) { return abs <= 0 ? ed.cover : abs >= ed.pages.length + 1 ? ed.back : ed.pages[abs - 1]; }
function pageKind(page) { return page.kind || 'inner'; }
function pageLabel(page, abs, ed) { if (abs === 0) return 'Titelseite'; if (abs === ed.pages.length + 1) return 'Rückseite'; return `Seite ${abs}`; }
function buildSpreads(ed) {
  const N = ed.pages.length;
  const out = [];
  out.push({ left: null, right: { abs: 0, page: ed.cover, kind: 'cover' }, label: 'Titel', detail: 'Titelseite', defAbs: 0 });
  if (N > 0) {
    out.push({ left: { blank: true }, right: { abs: 1, page: ed.pages[0], kind: 'inner' }, label: '1', detail: 'Seite 1', defAbs: 1 });
    for (let i = 1; i < N; i += 2) {
      const left = { abs: 1 + i, page: ed.pages[i], kind: 'inner' };
      const hasRightPage = i + 1 < N;
      const right = hasRightPage ? { abs: 2 + i, page: ed.pages[i + 1], kind: 'inner' } : { blank: true };
      const nums = hasRightPage ? `${i + 1}–${i + 2}` : `${i + 1}`;
      out.push({ left, right, label: nums, detail: `Seite ${nums}`, defAbs: hasRightPage ? right.abs : left.abs });
    }
  }
  out.push({ left: { abs: N + 1, page: ed.back, kind: 'back' }, right: null, label: 'Rückseite', detail: 'Rückseite', defAbs: N + 1 });
  return out;
}
function spreadIndexOfAbs(ed, abs) {
  const spreads = buildSpreads(ed);
  const i = spreads.findIndex((s) => (s.left && s.left.abs === abs) || (s.right && s.right.abs === abs));
  return i < 0 ? 0 : i;
}
function editorFromDetail(detail, photos, prev = null) {
  const b = detail.book;
  const coverLayout = normalizeLayout(b.cover_layout || 'tvoll', 'cover');
  const backLayout = normalizeLayout(b.back_layout || 'ttext', 'cover');
  const cover = {
    id: 'cover', kind: 'cover', layout: coverLayout, title: b.title || '', caption: b.subtitle || '', background: b.cover_background || '',
    slots: normalizeSlots({ layout: coverLayout, slots: b.cover_slots, slots_json: b.cover_slots_json, photo_id: b.cover_photo_id }, 'cover'),
  };
  const back = {
    id: 'back', kind: 'back', layout: backLayout, title: b.back_title || '', caption: b.back_text || '', background: b.back_background || '',
    slots: normalizeSlots({ layout: backLayout, slots: b.back_slots, slots_json: b.back_slots_json, photo_id: b.back_photo_id }, 'cover'),
  };
  const pages = (detail.pages || []).map((p) => ({
    ...p, kind: 'inner', layout: normalizeLayout(p.layout, 'inner'), title: p.title || '', caption: p.caption || '',
    background: p.background || '', auto: !!p.auto, slots: normalizeSlots(p, 'inner'),
  }));
  return {
    book: { ...b }, cover, back, pages,
    sel: { abs: pages.length ? 1 : 0, slot: -1 },
    undo: prev?.undo || [], onlyFree: prev ? !!prev.onlyFree : true,
    dirty: false, saving: false, version: 0, saveTimer: null,
  };
}
async function viewEditor(bookId) {
  destroyMap();
  if (!bookId) return navigate('books');
  const [detail, photos] = await Promise.all([api(`/api/books/${encodeURIComponent(bookId)}`), loadPhotos(true)]);
  state.photos = photos; state.editorPhotos = photos;
  state.editor = editorFromDetail(detail, photos, null);
  renderEditorShell();
  refreshEditorAll();
}

/* ---------- Undo / Commit ---------- */
function refreshUndoButton() {
  const ed = editorState(); const btn = $('#ed-undo');
  if (btn && ed) btn.disabled = !ed.undo.length;
}
function pushUndo(snapshot) {
  const ed = editorState(); if (!ed) return;
  ed.undo.push(snapshot || snapshotEditorState(ed));
  if (ed.undo.length > 60) ed.undo.shift();
  refreshUndoButton();
}
function restoreEditorSnapshot(ed, snapshot) {
  const snap = JSON.parse(JSON.stringify(snapshot));
  ed.book = snap.book; ed.cover = snap.cover; ed.back = snap.back; ed.pages = snap.pages;
}
function commitEditor(fn) {
  const ed = editorState(); if (!ed) return;
  pushUndo(snapshotEditorState(ed));
  fn(ed);
  recapAutoCaptions(ed);
  markDirty();
  refreshEditorAll();
}
function doUndo() {
  const ed = editorState(); if (!ed || !ed.undo.length) return;
  const snap = ed.undo.pop();
  restoreEditorSnapshot(ed, snap);
  if (ed.sel.abs > ed.pages.length + 1) ed.sel.abs = ed.pages.length ? 1 : 0;
  ed.sel.slot = -1;
  markDirty();
  refreshEditorAll();
}

/* ---------- Automatische Beschriftungen ---------- */
function autoPlaces(list, max) {
  const counts = new Map(), firstAt = new Map();
  list.forEach((p, i) => {
    const val = p.place_city || p.place_country || '';
    if (!val) return;
    counts.set(val, (counts.get(val) || 0) + 1);
    if (!firstAt.has(val)) firstAt.set(val, i);
  });
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || firstAt.get(a[0]) - firstAt.get(b[0])).slice(0, max).map((x) => x[0]);
}
function autoDateText(list) {
  const dates = list.map((p) => parseDate(p.taken_at || p.created_at)).filter(Boolean);
  if (!dates.length) return '';
  const a = new Date(Math.min(...dates.map((d) => d.getTime())));
  const b = new Date(Math.max(...dates.map((d) => d.getTime())));
  if (a.toDateString() === b.toDateString()) return `${a.getDate()}. ${MONTHS[a.getMonth()]}`;
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${a.getDate()}. bis ${b.getDate()}. ${MONTHS[b.getMonth()]}`;
  return `${a.getDate()}. ${MONTHS[a.getMonth()]} bis ${b.getDate()}. ${MONTHS[b.getMonth()]}`;
}
function recapAutoCaptions(ed) {
  for (const page of ed.pages) {
    if (!page.auto) continue;
    const list = (page.slots || []).filter(Boolean).map((s) => photoById(s.photo_id)).filter(Boolean);
    if (!list.length) { page.caption = ''; continue; }
    if (page.layout === 'auftakt') page.caption = joinDe(autoPlaces(list, 4));
    else {
      const places = autoPlaces(list, 2);
      page.caption = [autoDateText(list), places.length ? joinDe(places) : ''].filter(Boolean).join(', ');
    }
  }
}

/* ---------- Speichern ---------- */
function markDirty() {
  const ed = editorState(); if (!ed) return;
  ed.dirty = true; ed.version = (ed.version || 0) + 1;
  refreshEditorChrome();
  clearTimeout(ed.saveTimer);
  ed.saveTimer = setTimeout(() => saveEditor(), 650);
}
function syncBookFromState(ed) {
  const firstCover = (ed.cover.slots || []).find(Boolean)?.photo_id || null;
  const firstBack = (ed.back.slots || []).find(Boolean)?.photo_id || null;
  ed.book.title = (ed.cover.title || '').trim() || 'Ohne Titel';
  ed.book.subtitle = (ed.cover.caption || '').trim();
  ed.book.back_title = (ed.back.title || '').trim();
  ed.book.back_text = (ed.back.caption || '').trim();
  ed.book.cover_layout = ed.cover.layout; ed.book.cover_background = ed.cover.background || '';
  ed.book.cover_slots = ed.cover.slots; ed.book.cover_photo_id = firstCover;
  ed.book.back_layout = ed.back.layout; ed.book.back_background = ed.back.background || '';
  ed.book.back_slots = ed.back.slots; ed.book.back_photo_id = firstBack;
}
async function saveEditor(force = false) {
  const ed = editorState(); if (!ed || (!ed.dirty && !force)) return;
  if (ed.saving) {
    clearTimeout(ed.saveTimer);
    ed.saveTimer = setTimeout(() => { if (editorState()?.dirty) saveEditor(); }, 220);
    return;
  }
  clearTimeout(ed.saveTimer); ed.saving = true;
  const version = ed.version || 0;
  const bookId = ed.book.id;
  refreshEditorChrome();
  try {
    syncBookFromState(ed);
    const body = {
      title: ed.book.title, subtitle: ed.book.subtitle, status: ed.book.status, format: ed.book.format, font: ed.book.font,
      background: ed.book.background, gap: ed.book.gap,
      cover_layout: ed.cover.layout, cover_background: ed.cover.background || '', cover_slots_json: serializeSlots(ed.cover.slots), cover_photo_id: ed.cover.slots.find(Boolean)?.photo_id || null,
      back_title: ed.book.back_title, back_text: ed.book.back_text, back_layout: ed.back.layout, back_background: ed.back.background || '',
      back_slots_json: serializeSlots(ed.back.slots), back_photo_id: ed.back.slots.find(Boolean)?.photo_id || null,
    };
    const r1 = await api(`/api/books/${encodeURIComponent(bookId)}`, { method: 'PATCH', body });
    if (editorState() === ed && r1?.book?.updated_at) ed.book.updated_at = r1.book.updated_at;
    const pagesBody = { pages: ed.pages.map((p) => ({ id: p.id, layout: p.layout, title: p.title, caption: p.caption, body: '', background: p.background || '', auto: p.auto ? 1 : 0, slots: p.slots })) };
    const r2 = await api(`/api/books/${encodeURIComponent(bookId)}/pages`, { method: 'PUT', body: pagesBody });
    if (editorState() === ed) {
      if ((ed.version || 0) === version) {
        (r2.pages || []).forEach((sp, i) => { if (ed.pages[i] && ed.pages[i].id !== sp.id) ed.pages[i].id = sp.id; });
        ed.dirty = false;
      }
      invalidateData();
    }
  } catch (err) { if (editorState() === ed) toast(err.message || 'Speichern fehlgeschlagen.'); }
  finally {
    if (editorState() === ed) {
      ed.saving = false; refreshEditorChrome();
      if (ed.dirty) { clearTimeout(ed.saveTimer); ed.saveTimer = setTimeout(() => saveEditor(), 350); }
    }
  }
}

/* ---------- Shell ---------- */
let edDrag = null;
function renderEditorShell() {
  const ed = editorState(); const b = ed.book;
  $('#view').innerHTML = `<div class="editor-page">
    <div class="ed-head"><button class="ed-back" type="button" data-view="books">← Alben</button><div class="ed-title-wrap"><h1 id="ed-title">${esc(b.title)}</h1><span class="ed-saved" id="ed-saved"></span></div><div class="ed-head-actions"><button class="btn btn-ghost btn-sm" type="button" id="ed-undo" data-action="editor-undo" disabled>Rückgängig</button><button class="btn btn-outline btn-sm" type="button" data-action="editor-save">Speichern</button><button class="btn btn-outline btn-sm" type="button" data-action="open-reader">Vorschau</button><button class="btn btn-dark btn-sm" type="button" data-view="print" data-id="${esc(b.id)}">Drucken</button></div></div>
    <div class="ed-body">
      <aside class="ed-tray"><div class="ed-panel-head"><h3>Fotos</h3><span id="ed-photo-count"></span></div>
        <div class="ed-tray-actions"><button class="btn btn-dark btn-sm" type="button" data-action="editor-rebuild">Album neu erstellen</button><button class="btn btn-outline btn-sm" type="button" data-action="editor-add-photos">Fotos hinzufügen</button></div>
        <label class="ed-check"><input type="checkbox" id="ed-only-free"${ed.onlyFree ? ' checked' : ''}><span>Nur unbenutzte zeigen</span></label>
        <div class="ed-tray-count" id="ed-tray-count"></div>
        <div class="ed-grid" id="ed-tray-grid"></div>
      </aside>
      <section class="ed-stage">
        <div class="ed-stage-top"><span id="ed-page-label"></span><span id="ed-dpi"></span></div>
        <div class="ed-spread" id="ed-spread"></div>
        <div class="ed-spread-nav"><button class="btn-quiet" type="button" id="ed-prev" data-action="editor-prev">← Zurück</button><span id="ed-where"></span><button class="btn-quiet" type="button" id="ed-next" data-action="editor-next">Weiter →</button></div>
        <div class="ed-strip" id="ed-strip"></div>
      </section>
      <aside class="ed-inspector" id="ed-inspector"></aside>
    </div>
  </div>`;
  const tray = $('#ed-tray-grid');
  tray.addEventListener('dragstart', (e) => {
    const b = e.target.closest('.ed-thumb'); if (!b) return;
    edDrag = { kind: 'photo', id: b.dataset.id };
    try {
      e.dataTransfer.setData('text/photo-id', b.dataset.id);
      e.dataTransfer.setData('text/plain', b.dataset.id);
      e.dataTransfer.effectAllowed = 'copy';
    } catch {}
  });
  $('#ed-only-free').addEventListener('change', (e) => { const cur = editorState(); if (!cur) return; cur.onlyFree = e.target.checked; refreshEditorTray(); });
  const spread = $('#ed-spread');
  spread.addEventListener('click', (e) => {
    const ed = editorState(); if (!ed) return;
    const zone = e.target.closest('.slot-hit');
    if (zone) {
      ed.sel.abs = +zone.dataset.abs; ed.sel.slot = +zone.dataset.slot;
      refreshEditorAll();
      return;
    }
    const wrap = e.target.closest('.ed-page-wrap[data-abs]');
    if (wrap) { ed.sel.abs = +wrap.dataset.abs; ed.sel.slot = -1; refreshEditorAll(); }
  });
  spread.addEventListener('dragstart', (e) => {
    const zone = e.target.closest('.slot-hit'); if (!zone || zone.getAttribute('draggable') !== 'true') { e.preventDefault(); return; }
    edDrag = { kind: 'slot', abs: +zone.dataset.abs, slot: +zone.dataset.slot };
    e.dataTransfer.setData('text/x-slot', JSON.stringify({ abs: edDrag.abs, slot: edDrag.slot }));
    e.dataTransfer.effectAllowed = 'move';
  });
  const isEditorDrag = (e) => edDrag || [...(e.dataTransfer?.types || [])].some((t) => t === 'text/photo-id' || t === 'text/x-slot');
  spread.addEventListener('dragover', (e) => {
    if (!isEditorDrag(e)) return;
    // Always accept internal editor drags over the spread so dropping beside a
    // slot can never trigger the browser's default drop/navigation behavior.
    e.preventDefault();
    try { e.dataTransfer.dropEffect = edDrag?.kind === 'slot' ? 'move' : 'copy'; } catch {}
    const zone = e.target.closest('.slot-hit');
    spread.querySelectorAll('.slot-hit.over').forEach((z) => { if (z !== zone) z.classList.remove('over'); });
    if (zone) zone.classList.add('over');
  });
  spread.addEventListener('dragleave', (e) => {
    const zone = e.target.closest('.slot-hit'); if (!zone) return;
    if (e.relatedTarget && zone.contains(e.relatedTarget)) return;
    zone.classList.remove('over');
  });
  spread.addEventListener('drop', (e) => {
    if (!isEditorDrag(e)) return;
    e.preventDefault(); e.stopPropagation();
    const zone = e.target.closest('.slot-hit');
    if (!zone) {
      spread.querySelectorAll('.slot-hit.over').forEach((z) => z.classList.remove('over'));
      edDrag = null;
      return;
    }
    zone.classList.remove('over');
    const ed = editorState(); if (!ed) { edDrag = null; return; }
    let photoId = ''; let slotData = '';
    try { photoId = e.dataTransfer.getData('text/photo-id'); slotData = e.dataTransfer.getData('text/x-slot'); } catch {}
    if (!photoId && !slotData && edDrag) {
      if (edDrag.kind === 'photo') photoId = edDrag.id;
      else if (edDrag.kind === 'slot') { try { slotData = JSON.stringify({ abs: edDrag.abs, slot: edDrag.slot }); } catch {} }
    }
    edDrag = null;
    if (!photoId && !slotData) return;
    const tAbs = +zone.dataset.abs, tSlot = +zone.dataset.slot;
    const targetPage = pageObjectByAbs(ed, tAbs);
    if (!targetPage || tSlot < 0 || tSlot >= targetPage.slots.length) return;
    commitEditor(() => {
      if (photoId) {
        const photo = photoById(photoId);
        if (photo) targetPage.slots[tSlot] = makeSlot(photo);
      } else if (slotData) {
        let src = null; try { src = JSON.parse(slotData); } catch {}
        if (src && Number.isInteger(src.abs) && Number.isInteger(src.slot)) {
          const srcPage = pageObjectByAbs(ed, src.abs);
          if (srcPage && (srcPage !== targetPage || src.slot !== tSlot) && src.slot >= 0 && src.slot < srcPage.slots.length) {
            const tmp = targetPage.slots[tSlot];
            targetPage.slots[tSlot] = srcPage.slots[src.slot] ? { ...srcPage.slots[src.slot] } : null;
            srcPage.slots[src.slot] = tmp ? { ...tmp } : null;
          }
        }
      }
      ed.sel.abs = tAbs; ed.sel.slot = tSlot;
    });
  });
  // Pan selected slot directly in the page
  spread.addEventListener('pointerdown', (e) => {
    const ed = editorState(); if (!ed || (e.button !== undefined && e.button !== 0)) return;
    const zone = e.target.closest('.slot-hit.sel'); if (!zone) return;
    const abs = +zone.dataset.abs, idx = +zone.dataset.slot;
    if (abs !== ed.sel.abs || idx !== ed.sel.slot) return;
    const page = pageObjectByAbs(ed, abs); const s = page?.slots?.[idx]; const photo = s ? photoById(s.photo_id) : null;
    if (!s || !photo || s.whole) return;
    const kind = pageKind(page); const group = pageGroup(kind);
    const geom = pageGeometry(page.layout, ed.book.format, ed.book.gap, { title: page.title || '', caption: page.caption || '' }, group);
    const r = geom.slots[idx]; if (!r) return;
    const wrap = zone.closest('.ed-page-wrap');
    const slotEl = wrap?.querySelector(`.bp-slot[data-slot="${idx}"]`);
    const img = slotEl?.querySelector('img'); if (!slotEl || !img) return;
    const rect = slotEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const sc = Math.max(rect.width / (photo.width || 1), rect.height / (photo.height || 1)) * (s.whole ? 1 : s.z);
    const ex = (photo.width || 1) * sc - rect.width, ey = (photo.height || 1) * sc - rect.height;
    if (ex <= 1 && ey <= 1) return;
    const x0 = s.x, y0 = s.y; const before = snapshotEditorState(ed); let moved = false;
    try { zone.setPointerCapture(e.pointerId); } catch {}
    const onMove = (m) => {
      const dx = m.clientX - e.clientX, dy = m.clientY - e.clientY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      if (ex > 1) s.x = clampV(x0 - dx / ex, 0, 1);
      if (ey > 1) s.y = clampV(y0 - dy / ey, 0, 1);
      img.setAttribute('style', slotImgStyleFor(photo, r, s));
    };
    const onUp = () => {
      zone.removeEventListener('pointermove', onMove); zone.removeEventListener('pointerup', onUp); zone.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      if (editorState() === ed) {
        pushUndo(before);
        markDirty(); refreshEditorAll();
      }
    };
    zone.addEventListener('pointermove', onMove); zone.addEventListener('pointerup', onUp); zone.addEventListener('pointercancel', onUp);
  });
  // Wheel zoom on selected slot
  spread.addEventListener('wheel', (e) => {
    const ed = editorState(); if (!ed) return;
    const zone = e.target.closest('.slot-hit.sel'); if (!zone) return;
    const abs = +zone.dataset.abs, idx = +zone.dataset.slot;
    if (abs !== ed.sel.abs || idx !== ed.sel.slot) return;
    const page = pageObjectByAbs(ed, abs); const s = page?.slots?.[idx]; const photo = s ? photoById(s.photo_id) : null;
    if (!s || !photo || s.whole) return;
    e.preventDefault();
    const kind = pageKind(page); const group = pageGroup(kind);
    const geom = pageGeometry(page.layout, ed.book.format, ed.book.gap, { title: page.title || '', caption: page.caption || '' }, group);
    const r = geom.slots[idx]; if (!r) return;
    s.z = clampV(s.z * (e.deltaY < 0 ? 1.06 : 1 / 1.06), 1, 4);
    const slotEl = zone.closest('.ed-page-wrap')?.querySelector(`.bp-slot[data-slot="${idx}"]`);
    const img = slotEl?.querySelector('img');
    if (img) img.setAttribute('style', slotImgStyleFor(photo, r, s));
    const zoomEl = $('#ed-zoom'); if (zoomEl) zoomEl.value = s.z.toFixed(2);
    const dpiEl = $('#ed-dpi'); if (dpiEl) { const dpi = slotDpi(photo.width, photo.height, r, s); dpiEl.textContent = dpi ? `≈ ${Math.round(dpi)} dpi${dpi < 130 ? ' · unscharf im Druck' : ''}` : ''; }
    markDirty();
    const edNow = editorState();
    clearTimeout(edNow._wheelT); edNow._wheelT = setTimeout(() => { if (editorState() === edNow) { refreshEditorStrip(); renderEditorInspector(); } }, 260);
  }, { passive: false });
}

/* ---------- Chrome / Vorschau / Streifen ---------- */
function refreshEditorChrome() {
  const ed = editorState(); if (!ed) return;
  const titleEl = $('#ed-title'); if (titleEl) titleEl.textContent = (ed.cover.title || '').trim() || 'Ohne Titel';
  const saved = $('#ed-saved'); if (saved) saved.textContent = ed.saving ? 'Speichert …' : ed.dirty ? 'Ungespeichert' : 'Gespeichert';
  refreshUndoButton();
  const spreads = buildSpreads(ed); const si = spreadIndexOfAbs(ed, ed.sel.abs); const sp = spreads[si] || spreads[0];
  const where = $('#ed-where'); if (where) where.textContent = sp.detail;
  const prev = $('#ed-prev'), next = $('#ed-next');
  if (prev) prev.disabled = si <= 0;
  if (next) next.disabled = si >= spreads.length - 1;
}
function usedPhotoSet(ed) {
  const set = new Set();
  const add = (p) => { if (!p) return; for (const s of p.slots || []) if (s && s.photo_id) set.add(s.photo_id); };
  add(ed.cover); add(ed.back); ed.pages.forEach(add);
  return set;
}
function refreshEditorTray() {
  const ed = editorState(); if (!ed) return;
  const used = usedPhotoSet(ed);
  const list = state.editorPhotos.slice().sort((a, b) => String(a.taken_at || a.created_at || '').localeCompare(String(b.taken_at || b.created_at || '')));
  const free = !!ed.onlyFree;
  let html = ''; let lastMonth = null;
  for (const p of list) {
    if (free && used.has(p.id)) continue;
    const d = parseDate(p.taken_at || p.created_at);
    const key = d ? d.getFullYear() * 12 + d.getMonth() : -1;
    if (key !== lastMonth) {
      lastMonth = key;
      html += `<div class="ed-month-head">${d ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}` : 'Ohne Datum'}</div>`;
    }
    const isUsed = used.has(p.id);
    html += `<button class="ed-thumb${isUsed ? ' used' : ''}" type="button" draggable="true" data-action="tray-photo" data-id="${esc(p.id)}" title="${esc(p.filename)}"><img src="${p.thumb_url}" alt="${esc(p.filename)}" draggable="false" loading="lazy"></button>`;
  }
  const grid = $('#ed-tray-grid'); if (!grid) return;
  if (!html) html = `<p class="ed-tray-note" style="grid-column:1/-1">${list.length ? 'Alle Fotos sind im Album.' : 'Noch keine Fotos.'}</p>`;
  grid.innerHTML = html;
  const inBook = list.filter((p) => used.has(p.id)).length;
  const tc = $('#ed-tray-count'); if (tc) tc.textContent = list.length ? `${inBook} im Album, ${list.length - inBook} in Reserve` : 'Noch keine Fotos';
  const pc = $('#ed-photo-count'); if (pc) pc.textContent = `${list.length} ${list.length === 1 ? 'Foto' : 'Fotos'}`;
}
function refreshEditorPreview() {
  const ed = editorState(); if (!ed) return;
  const spreads = buildSpreads(ed); const si = spreadIndexOfAbs(ed, ed.sel.abs); const sp = spreads[si] || spreads[0];
  const F = formatOf(ed.book.format); const ar = `${F.w}/${F.h}`;
  const sideHtml = (side) => {
    if (!side) return `<div class="ed-page-wrap void" style="aspect-ratio:${ar}"></div>`;
    if (side.blank) return `<div class="ed-page-wrap blank-wrap"><div class="book-page blank-inner" style="aspect-ratio:${ar}"></div></div>`;
    const page = side.page; const abs = side.abs; const kind = side.kind || pageKind(page); const group = pageGroup(kind);
    const selectedPage = ed.sel.abs === abs && ed.sel.slot < 0;
    const geom = pageGeometry(normalizeLayout(page.layout, group), ed.book.format, ed.book.gap, { title: page.title || '', caption: page.caption || '' }, group);
    const slots = normalizeSlots({ layout: normalizeLayout(page.layout, group), slots: page.slots }, group);
    const hits = geom.slots.map((r, i) => {
      const s = slots[i]; const photo = s ? photoById(s.photo_id) : null;
      const isSel = ed.sel.abs === abs && ed.sel.slot === i;
      let warn = '';
      if (s && photo) { const dpi = slotDpi(photo.width || 0, photo.height || 0, r, s); if (dpi > 0 && dpi < 130) warn = '<span class="slot-warn">unscharf im Druck</span>'; }
      return `<button type="button" class="slot-hit${isSel ? ' sel' : ''}" data-abs="${abs}" data-slot="${i}" draggable="${s && photo && !isSel ? 'true' : 'false'}" style="left:${pct(r.x, F.w)};top:${pct(r.y, F.h)};width:${pct(r.w, F.w)};height:${pct(r.h, F.h)}" aria-label="${s && photo ? `Foto ${i + 1}` : 'Leeres Feld'}">${warn}</button>`;
    }).join('');
    return `<div class="ed-page-wrap${selectedPage ? ' sel-page' : ''}" data-abs="${abs}" data-kind="${kind}">${pageRender(page, kind, ed.book, { edit: true, q: 'preview' })}<div class="ed-slot-hits">${hits}</div></div>`;
  };
  const host = $('#ed-spread'); if (host) host.innerHTML = `${sideHtml(sp.left)}${sideHtml(sp.right)}`;
  refreshEditorChrome();
  const page = pageObjectByAbs(ed, ed.sel.abs); const kind = pageKind(page); const group = pageGroup(kind);
  const label = $('#ed-page-label');
  const slotIdx = ed.sel.slot;
  const isFilled = slotIdx >= 0 && page.slots[slotIdx] && photoById(page.slots[slotIdx].photo_id);
  if (label) label.textContent = `${pageLabel(page, ed.sel.abs, ed)}${isFilled ? ` · Foto ${slotIdx + 1}` : ''}`;
  const dpiEl = $('#ed-dpi');
  if (dpiEl) {
    if (isFilled) {
      const geom = pageGeometry(normalizeLayout(page.layout, group), ed.book.format, ed.book.gap, { title: page.title || '', caption: page.caption || '' }, group);
      const r = geom.slots[slotIdx]; const p = photoById(page.slots[slotIdx].photo_id);
      const dpi = r && p ? slotDpi(p.width || 0, p.height || 0, r, page.slots[slotIdx]) : 0;
      dpiEl.textContent = dpi ? `≈ ${Math.round(dpi)} dpi${dpi < 130 ? ' · unscharf im Druck' : ''}` : '';
    } else dpiEl.textContent = '';
  }
}
function refreshEditorStrip() {
  const ed = editorState(); if (!ed) return;
  const strip = $('#ed-strip'); if (!strip) return;
  const spreads = buildSpreads(ed); const F = formatOf(ed.book.format);
  const pageW = 56, scale = pageW / 210, pageH = pageW * F.h / F.w;
  while (strip.children.length > spreads.length) strip.lastElementChild.remove();
  while (strip.children.length < spreads.length) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ed-spread-thumb';
    b.dataset.action = 'editor-goto-spread'; b.dataset.spread = String(strip.children.length);
    strip.appendChild(b);
  }
  const activeSi = spreadIndexOfAbs(ed, ed.sel.abs);
  spreads.forEach((sp, i) => {
    const btn = strip.children[i]; btn.dataset.action = 'editor-goto-spread'; btn.dataset.spread = String(i);
    const sideSig = (side) => !side ? null : side.blank ? 'blank' : { abs: side.abs, kind: side.kind, layout: side.page.layout, title: side.page.title, caption: side.page.caption, background: side.page.background, slots: side.page.slots };
    const key = JSON.stringify({ f: ed.book.format, font: ed.book.font, bg: ed.book.background, gap: ed.book.gap, l: sideSig(sp.left), r: sideSig(sp.right) });
    if (btn._key !== key) {
      btn._key = key;
      const side = (sd) => {
        if (!sd) return '';
        if (sd.blank) return `<span class="spr-page spr-blank" style="width:${pageW}px;height:${pageH}px"></span>`;
        return `<span class="spr-page" style="width:${pageW}px;height:${pageH}px"><span class="spr-scale" style="transform:scale(${scale});width:210px;">${pageRender(sd.page, sd.kind, ed.book, { q: 'thumb', edit: false })}</span></span>`;
      };
      btn.innerHTML = `<span class="spread-mini">${side(sp.left)}${side(sp.right)}</span><span class="spr-label">${esc(sp.label)}</span>`;
    } else {
      const lab = btn.querySelector('.spr-label'); if (lab) lab.textContent = sp.label;
    }
    btn.classList.toggle('on', i === activeSi);
    btn.title = sp.detail || sp.label;
  });
  const activeBtn = strip.children[activeSi];
  if (activeBtn && typeof activeBtn.scrollIntoView === 'function') activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/* ---------- Layout icons ---------- */
function layoutIconSvg(key, group, formatKey) {
  const L = LAYOUTS[key]; const F = formatOf(formatKey);
  const W = 40, H = 40 * F.h / F.w;
  const cover = group === 'cover';
  const pageBg = cover ? '#002b3c' : '#faf7f1';
  let s = `<rect x="0.6" y="0.6" width="${(W - 1.2).toFixed(2)}" height="${(H - 1.2).toFixed(2)}" fill="${pageBg}" stroke="rgba(15,23,42,.22)" stroke-width="0.6"/>`;
  if (L.n) {
    L.slots.forEach(([x, y, w, h]) => {
      const m = L.bleed ? 0.6 : 3;
      const bw = W - 2 * m, bh = H - 2 * m;
      const rx = m + x * bw + 0.5, ry = m + y * bh + 0.5, rw = Math.max(1, w * bw - 1), rh = Math.max(1, h * bh - 1);
      s += `<rect x="${rx.toFixed(2)}" y="${ry.toFixed(2)}" width="${rw.toFixed(2)}" height="${rh.toFixed(2)}" rx=".8" fill="${cover ? 'rgba(255,255,255,.55)' : '#8f9aa1'}"/>`;
    });
  }
  if (L.overlay) {
    s += `<rect x="0.6" y="${(H - 8).toFixed(2)}" width="${W - 1.2}" height="7.4" fill="rgba(0,16,24,.45)"/><path d="M3.5 ${(H - 3.4).toFixed(2)} h${(W * 0.42).toFixed(1)}" stroke="#fff" stroke-width="2" stroke-linecap="round"/>`;
  } else if (L.text) {
    const tx = L.text.x * W, tw = L.text.w * W;
    const ty = L.text.top !== undefined ? (L.text.top + L.text.h / 2) * H : H / 2;
    const col = cover ? '#fff' : '#25313b';
    s += `<path d="M${(tx + tw * .12).toFixed(2)} ${(ty - 2.4).toFixed(2)} h${(tw * .76).toFixed(2)} M${(tx + tw * .24).toFixed(2)} ${(ty + 2.6).toFixed(2)} h${(tw * .52).toFixed(2)}" stroke="${col}" stroke-width="2" stroke-linecap="round" opacity=".8"/>`;
  } else if (!L.n) {
    s += `<path d="M12 ${(H / 2).toFixed(2)} h16" stroke="rgba(15,23,42,.2)" stroke-width="1" stroke-dasharray="2 2"/>`;
  }
  return `<svg viewBox="0 0 ${W} ${H.toFixed(2)}" aria-hidden="true">${s}</svg>`;
}

/* ---------- Inspector ---------- */
function swatchesHtml(overlayValue, effectiveBg, action) {
  return BACKGROUNDS.map((b) => `<button class="swatch${effectiveBg === b.c ? ' on' : ''}" type="button" data-action="${action}" data-color="${b.c}" style="background:${b.c}" title="${esc(b.n)}" aria-label="${esc(b.n)}"></button>`).join('');
}
function bindEditorTextInput(el, page, field, mirrorSel = null) {
  if (!el) return;
  let before = null;
  el.addEventListener('focus', () => { before = snapshotEditorState(); });
  el.addEventListener('input', () => {
    const ed = editorState(); if (!ed) return;
    if (before) { pushUndo(before); before = null; }
    page[field] = el.value;
    if (field === 'caption' && pageKind(page) === 'inner' && page.auto) {
      page.auto = false; const cb = $('#ed-auto'); if (cb) cb.checked = false;
    }
    if (mirrorSel) { const m = $(mirrorSel); if (m && m !== el && document.activeElement !== m) m.value = el.value; }
    markDirty();
    refreshEditorChrome();
    refreshEditorPreview();
    refreshEditorStrip();
  });
  el.addEventListener('blur', () => { before = null; });
}
function renderEditorInspector() {
  const ed = editorState(); if (!ed) return;
  const insp = $('#ed-inspector'); if (!insp) return;
  const abs = ed.sel.abs; const page = pageObjectByAbs(ed, abs); const kind = pageKind(page); const group = pageGroup(kind); const inner = kind === 'inner';
  const layout = normalizeLayout(page.layout, group); const L = LAYOUTS[layout];
  const N = ed.pages.length;
  const slotIdx = ed.sel.slot;
  const s = (slotIdx >= 0 && page.slots[slotIdx]) ? page.slots[slotIdx] : null;
  const sPhoto = s ? photoById(s.photo_id) : null;
  const geom = pageGeometry(layout, ed.book.format, ed.book.gap, { title: page.title || '', caption: page.caption || '' }, group);
  const pageScroll = insp.scrollTop;
  let h = '';

  if (s && sPhoto) {
    const r = geom.slots[slotIdx]; const dpi = r ? slotDpi(sPhoto.width || 0, sPhoto.height || 0, r, s) : 0;
    h += `<div class="insp-block"><span class="insp-label">Foto</span>
      <div class="ed-f"><label for="ed-zoom">Ausschnitt vergrößern</label><input type="range" id="ed-zoom" min="1" max="4" step="0.02" value="${Number(s.z || 1).toFixed(2)}" ${s.whole ? 'disabled' : ''}></div>
      <label class="ed-check"><input type="checkbox" id="ed-whole" ${s.whole ? 'checked' : ''}><span>Ganzes Foto zeigen</span></label>
      <div class="insp-btns" style="margin-top:10px"><button class="btn-quiet btn-danger" type="button" data-action="editor-remove-slot">Aus Feld nehmen</button></div>
      <p class="ed-f-hint">${dpi ? `Druckauflösung: ≈ ${Math.round(dpi)} dpi${dpi < 130 ? ' · unscharf im Druck' : ''}` : ''}</p>
      <p class="ed-f-hint">Ziehe im Foto, um den Ausschnitt zu verschieben. Klicke links ein anderes Foto an, um es zu tauschen${s.whole ? '' : '; mit dem Mausrad zoomst du'}.</p>
    </div>`;
  }
  const layouts = inner ? INNER_LAYOUT_KEYS : COVER_LAYOUT_KEYS;
  const titleLabel = inner ? 'Überschrift' : kind === 'cover' ? 'Titel' : 'Überschrift';
  const capLabel = inner ? 'Beschriftung' : kind === 'cover' ? 'Untertitel' : 'Text';
  const pageTitle = inner ? `Seite ${abs}` : kind === 'cover' ? 'Titelseite' : 'Rückseite';
  h += `<div class="insp-block"><span class="insp-label">${pageTitle}</span>
    <div class="lay-grid">${layouts.map((k) => { const LL = LAYOUTS[k]; const nl = LL.n ? `${LL.n} Foto${LL.n > 1 ? 's' : ''}` : 'ohne Foto'; return `<button type="button" class="lay-btn${k === layout ? ' on' : ''}" data-action="editor-layout" data-layout="${k}" title="${esc(LL.label)} · ${nl}" aria-label="${esc(LL.label)}">${layoutIconSvg(k, group, ed.book.format)}</button>`; }).join('')}</div>
    <div class="ed-f" style="margin-top:14px"><label for="ed-page-title">${titleLabel}</label><input type="text" id="ed-page-title" maxlength="300" value="${esc(page.title || '')}" autocomplete="off"></div>
    <div class="ed-f"><label for="ed-page-caption">${capLabel}</label><textarea id="ed-page-caption" rows="${inner ? 3 : 5}" maxlength="12000">${esc(page.caption || '')}</textarea></div>
    ${inner ? `<label class="ed-check"><input type="checkbox" id="ed-auto" ${page.auto ? 'checked' : ''}><span>Automatisch aus Datum und Ort</span></label>` : ''}
    <div class="ed-f" style="margin-top:14px"><label>Hintergrund dieser Seite</label><div class="swatches">${swatchesHtml(page.background, effectivePageBg(page, kind, ed.book), 'editor-page-bg')}</div></div>
    ${inner ? `<div class="insp-btns" style="margin-top:14px">
      <button class="btn-quiet" type="button" data-action="editor-move-page" data-dir="-1" ${abs <= 1 ? 'disabled' : ''}>← Nach vorn</button>
      <button class="btn-quiet" type="button" data-action="editor-move-page" data-dir="1" ${abs >= N ? 'disabled' : ''}>Nach hinten →</button>
      <button class="btn-quiet" type="button" data-action="editor-insert-page">Seite einfügen</button>
      <button class="btn-quiet btn-danger" type="button" data-action="editor-delete-page">Seite löschen</button>
    </div>` : `<div class="insp-btns" style="margin-top:14px"><button class="btn-quiet" type="button" data-action="editor-insert-page">${N ? 'Seite anhängen' : 'Erste Seite anlegen'}</button></div>`}
  </div>`;
  h += `<div class="insp-block"><span class="insp-label">Ganzes Album</span>
    <div class="ed-f"><label for="ed-book-title">Albumtitel</label><input type="text" id="ed-book-title" maxlength="160" value="${esc(ed.cover.title || '')}" autocomplete="off"></div>
    <div class="ed-row-2">
      <div class="ed-f"><label for="ed-book-status">Status</label><select id="ed-book-status">${[['draft', 'Entwurf'], ['in_progress', 'In Arbeit'], ['ready', 'Druckbereit'], ['printed', 'Gedruckt']].map(([v, l]) => `<option value="${v}" ${v === ed.book.status ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="ed-f"><label for="ed-book-format">Format</label><select id="ed-book-format">${Object.values(FORMATS).map((f) => `<option value="${f.key}" ${f.key === ed.book.format ? 'selected' : ''}>${f.label}</option>`).join('')}</select></div>
    </div>
    <div class="ed-f"><label for="ed-book-font">Schrift der Überschriften</label><select id="ed-book-font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}" ${k === (ed.book.font || 'serif') ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select></div>
    <div class="ed-f"><label for="ed-gap"><span style="display:flex;justify-content:space-between;gap:10px"><span>Abstand zwischen Fotos</span><span id="ed-gap-val">${Number(ed.book.gap || 1).toFixed(1)}</span></span></label><input type="range" id="ed-gap" min="0" max="2.5" step="0.1" value="${Number(ed.book.gap || 1).toFixed(1)}"></div>
    <div class="ed-f"><label>Hintergrund der Buchseiten</label><div class="swatches">${swatchesHtml('', ed.book.background || DEFAULT_PAGE_BG, 'editor-book-bg')}</div></div>
    <p class="ed-f-hint">${N} ${N === 1 ? 'Innenseite' : 'Innenseiten'}.${N % 2 ? ' Für den Druck ist eine gerade Seitenzahl üblich.' : ''}</p>
    <div class="insp-btns" style="margin-top:10px"><button class="btn-quiet btn-danger" type="button" data-action="editor-delete-book">Album löschen</button></div>
  </div>`;
  insp.innerHTML = h;
  insp.scrollTop = pageScroll;

  bindEditorTextInput($('#ed-page-title', insp), page, 'title', kind === 'cover' ? '#ed-book-title' : null);
  bindEditorTextInput($('#ed-page-caption', insp), page, 'caption');
  if (kind === 'cover') bindEditorTextInput($('#ed-book-title', insp), ed.cover, 'title', '#ed-page-title');
  $('#ed-auto', insp)?.addEventListener('change', (e) => commitEditor(() => { page.auto = e.target.checked; }));
  const zoom = $('#ed-zoom', insp);
  if (zoom) zoom.addEventListener('change', (e) => commitEditor(() => { s.z = clampV(+e.target.value || 1, 1, 4); }));
  $('#ed-whole', insp)?.addEventListener('change', (e) => commitEditor(() => { s.whole = e.target.checked; }));
  const statusSel = $('#ed-book-status', insp);
  if (statusSel) statusSel.addEventListener('change', (e) => commitEditor(() => { ed.book.status = e.target.value; }));
  const formatSel = $('#ed-book-format', insp);
  if (formatSel) formatSel.addEventListener('change', (e) => commitEditor(() => { if (FORMATS[e.target.value]) ed.book.format = e.target.value; }));
  const fontSel = $('#ed-book-font', insp);
  if (fontSel) fontSel.addEventListener('change', (e) => commitEditor(() => { if (FONTS[e.target.value]) ed.book.font = e.target.value; }));
  const gapEl = $('#ed-gap', insp);
  if (gapEl) {
    let gapBefore = null;
    gapEl.addEventListener('focus', () => { gapBefore = snapshotEditorState(); });
    gapEl.addEventListener('input', () => {
      const cur = editorState(); if (!cur) return;
      cur.book.gap = clampV(+gapEl.value || 0, 0, 2.5);
      const lab = $('#ed-gap-val'); if (lab) lab.textContent = (+cur.book.gap).toFixed(1);
      refreshEditorPreview(); refreshEditorStrip(); refreshEditorChrome();
      markDirty();
    });
    gapEl.addEventListener('change', () => {
      if (gapBefore) { pushUndo(gapBefore); gapBefore = null; const edNow = editorState(); if (edNow) { edNow.version = (edNow.version || 0) + 1; refreshEditorChrome(); refreshEditorStrip(); } }
    });
    gapEl.addEventListener('blur', () => { gapBefore = null; });
  }
}

function refreshEditorAll() {
  const ed = editorState(); if (!ed) return;
  refreshEditorTray(); refreshEditorPreview(); refreshEditorStrip(); renderEditorInspector(); refreshEditorChrome();
}

/* ---------- Editor-Aktionen ---------- */
function placeTrayPhoto(photoId) {
  const ed = editorState(); if (!ed) return;
  const photo = photoById(photoId); if (!photo) return;
  const page = pageObjectByAbs(ed, ed.sel.abs); const group = pageGroup(pageKind(page)); const L = LAYOUTS[normalizeLayout(page.layout, group)];
  if (!L.n) { toast('Dieses Layout hat kein Foto. Wähle zuerst ein anderes Layout.'); return; }
  let i = ed.sel.slot;
  if (i < 0) i = page.slots.findIndex((s) => !s);
  if (i < 0 || i >= L.n) { toast('Wähle zuerst ein Feld auf der Seite, dann kommt das Foto dorthin.'); return; }
  commitEditor(() => { page.slots[i] = makeSlot(photo); ed.sel.slot = i; });
}
function editorTurn(dir) {
  const ed = editorState(); if (!ed) return;
  const spreads = buildSpreads(ed); const si = spreadIndexOfAbs(ed, ed.sel.abs);
  const ns = clampV(si + dir, 0, spreads.length - 1); if (ns === si) return;
  ed.sel = { abs: spreads[ns].defAbs, slot: -1 };
  refreshEditorAll();
}
async function openRebuildModal(restoreDraft = null) {
  const ed = editorState(); if (!ed) return;
  let draft = restoreDraft || readUI().rebuild || null;
  if (draft && draft.bookId !== ed.book.id) draft = null;
  closeOverlays();
  const draftTitle = draft?.title ?? ed.cover.title ?? '';
  const draftTarget = draft?.target ?? 64;
  const draftYear = draft?.year ?? '';
  const draftFormat = FORMATS[draft?.format] ? draft.format : ed.book.format;
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.id = 'rebuild-modal';
  layer.innerHTML = `<div class="modal-sheet" role="dialog" aria-modal="true" aria-label="Album neu erstellen">
    <div class="modal-head"><div><p class="eyebrow">Neu erstellen</p><h2 class="display">Album neu erstellen</h2></div><button class="icon-btn" type="button" data-close-overlay aria-label="Schließen">×</button></div>
    <form class="form-grid" id="rebuild-form">
      <div class="form-field"><label for="rb-title">Titel auf dem Cover</label><input class="input" id="rb-title" type="text" maxlength="160" value="${esc(draftTitle)}"></div>
      <div class="form-row"><div class="form-field"><label for="rb-target">Fotos im Album, ungefähr</label><input class="input" id="rb-target" type="number" min="6" max="600" value="${esc(draftTarget)}"></div><div class="form-field"><label for="rb-year">Nur Fotos aus dem Jahr</label><input class="input" id="rb-year" type="number" min="1980" max="2100" placeholder="alle Jahre" value="${esc(draftYear)}"></div></div>
      <div class="form-field"><label for="rb-format">Format</label><select class="input" id="rb-format">${Object.values(FORMATS).map((f) => `<option value="${f.key}" ${f.key === draftFormat ? 'selected' : ''}>${f.label}</option>`).join('')}</select></div>
      <p class="fine" style="margin:0">Fotos werden aus eurer Bibliothek gewählt und auf Seiten verteilt. Das jetzige Album wird ersetzt; mit „Rückgängig“ holst du es zurück.</p>
    </form>
    <div class="modal-foot"><span class="fine" id="rb-error"></span><div style="display:flex;align-items:center;gap:16px"><button type="button" class="text-link" data-close-overlay>Abbrechen</button><button class="btn btn-dark" type="button" id="rb-go"><span>Album erstellen</span><span class="arr">→</span></button></div></div>
  </div>`;
  $('#overlays').appendChild(layer);
  const persistRebuildDraft = () => writeUI({ rebuild: {
    bookId: ed.book.id, title: $('#rb-title', layer).value, target: $('#rb-target', layer).value || '64',
    year: $('#rb-year', layer).value || '', format: $('#rb-format', layer).value,
  } });
  for (const sel of ['#rb-title', '#rb-target', '#rb-year', '#rb-format']) {
    $(sel, layer)?.addEventListener('input', persistRebuildDraft);
    $(sel, layer)?.addEventListener('change', persistRebuildDraft);
  }
  persistRebuildDraft();
  layer.addEventListener('click', (e) => { if (e.target === layer || e.target.closest('[data-close-overlay]')) closeOverlays(); });
  $('#rebuild-form', layer).addEventListener('submit', (e) => e.preventDefault());
  const go = $('#rb-go', layer);
  go.addEventListener('click', async () => {
    const title = $('#rb-title', layer).value.trim() || 'Ohne Titel';
    const target = Number($('#rb-target', layer).value) || 64;
    const year = Number($('#rb-year', layer).value) || null;
    const format = $('#rb-format', layer).value;
    const errEl = $('#rb-error', layer); errEl.textContent = '';
    go.disabled = true; const goLabel = go.querySelector('span'); if (goLabel) goLabel.textContent = 'Erstellt …';
    const cur = editorState();
    try {
      const before = snapshotEditorState(cur);
      const r = await api(`/api/books/${encodeURIComponent(cur.book.id)}/rebuild`, { method: 'POST', body: { title, target, year, format } });
      const photos = await loadPhotos(true);
      if (editorState() !== cur) { closeOverlays(); return; }
      const fresh = editorFromDetail(r, photos, null);
      fresh.undo = (cur.undo || []).slice(); fresh.undo.push(before); if (fresh.undo.length > 60) fresh.undo.shift();
      fresh.onlyFree = cur.onlyFree; fresh.dirty = false; fresh.saving = false; fresh.version = 0; fresh.saveTimer = null;
      fresh.sel = { abs: fresh.pages.length ? 1 : 0, slot: -1 };
      state.editor = fresh; state.photos = photos; state.editorPhotos = photos; invalidateData();
      closeOverlays(); refreshEditorAll();
      toast(r.suggestion ? `${r.suggestion.pages} Seiten aus ${r.suggestion.selected} Fotos erstellt.` : 'Album neu erstellt.');
    } catch (err) {
      errEl.textContent = err.message || 'Album konnte nicht erstellt werden.';
      go.disabled = false; if (goLabel) goLabel.textContent = 'Album erstellen';
    }
  });
  layer.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.shiftKey) { e.preventDefault(); go.click(); } });
  setTimeout(() => $('#rb-title', layer)?.focus(), 40);
}
function editorAction(action, el) {
  const ed = editorState(); if (!ed) return;
  if (action === 'editor-delete-book') { deleteBookFlow(ed.book.id, ed.cover.title || ed.book.title || ''); return; }
  if (action === 'editor-undo') { doUndo(); return; }
  if (action === 'editor-save') { saveEditor(true).then(() => { if (editorState() === ed && !ed.dirty) toast('Gespeichert.'); }); return; }
  if (action === 'editor-prev') { editorTurn(-1); return; }
  if (action === 'editor-next') { editorTurn(1); return; }
  if (action === 'editor-goto-spread') {
    const si = clampV(+el.dataset.spread || 0, 0, buildSpreads(ed).length - 1);
    const sp = buildSpreads(ed)[si]; if (!sp) return;
    ed.sel = { abs: sp.defAbs, slot: -1 }; refreshEditorAll(); return;
  }
  if (action === 'editor-rebuild') { openRebuildModal(); return; }
  if (action === 'editor-add-photos') { saveEditor(true).finally(() => { if (editorState() === ed) openUploadModal(); }); return; }
  if (action === 'tray-photo' || action === 'editor-tray-photo') { placeTrayPhoto(el.dataset.id); return; }
  if (action === 'editor-remove-slot') {
    const page = pageObjectByAbs(ed, ed.sel.abs); const i = ed.sel.slot;
    if (page && i >= 0 && i < page.slots.length) commitEditor(() => { page.slots[i] = null; });
    return;
  }
  if (action === 'editor-layout') {
    const key = el.dataset.layout; if (!LAYOUTS[key]) return;
    const page = pageObjectByAbs(ed, ed.sel.abs); const group = pageGroup(pageKind(page));
    if (LAYOUTS[key].group !== group) return;
    commitEditor(() => {
      const have = (page.slots || []).filter(Boolean).map((s) => ({ ...s }));
      const n = LAYOUTS[key].n;
      page.layout = key; page.slots = Array.from({ length: n }, (_, i) => have[i] || null);
      ed.sel.slot = -1;
    });
    return;
  }
  if (action === 'editor-page-bg') {
    const c = el.dataset.color; if (!/^#[0-9a-f]{6}$/i.test(c || '')) return;
    const page = pageObjectByAbs(ed, ed.sel.abs); const kind = pageKind(page); const def = kind === 'inner' ? (ed.book.background || DEFAULT_PAGE_BG) : DEFAULT_COVER_BG;
    commitEditor(() => { const cur = page.background || def; page.background = (cur === c) ? '' : c; });
    return;
  }
  if (action === 'editor-book-bg') {
    const c = el.dataset.color; if (!/^#[0-9a-f]{6}$/i.test(c || '')) return;
    commitEditor(() => { ed.book.background = c; });
    return;
  }
  if (action === 'editor-move-page') {
    if (ed.sel.abs <= 0 || ed.sel.abs > ed.pages.length) return;
    const dir = +el.dataset.dir; const i = ed.sel.abs - 1; const j = i + dir;
    if (j < 0 || j >= ed.pages.length) return;
    commitEditor(() => { [ed.pages[i], ed.pages[j]] = [ed.pages[j], ed.pages[i]]; ed.sel.abs = j + 1; ed.sel.slot = -1; });
    return;
  }
  if (action === 'editor-insert-page') {
    const abs = ed.sel.abs; const N = ed.pages.length;
    commitEditor(() => {
      if (abs <= 0) { ed.pages.unshift(newEdPage('leer')); ed.sel = { abs: 1, slot: -1 }; }
      else if (abs > N) { ed.pages.push(newEdPage('leer')); ed.sel = { abs: ed.pages.length, slot: -1 }; }
      else { const i = abs - 1; ed.pages.splice(i + 1, 0, newEdPage('leer')); ed.sel = { abs: abs + 1, slot: -1 }; }
    });
    return;
  }
  if (action === 'editor-delete-page') {
    if (ed.sel.abs <= 0 || ed.sel.abs > ed.pages.length) return;
    const i = ed.sel.abs - 1;
    commitEditor(() => {
      ed.pages.splice(i, 1);
      if (!ed.pages.length) ed.sel = { abs: 0, slot: -1 };
      else ed.sel = { abs: Math.min(i + 1, ed.pages.length), slot: -1 };
    });
    return;
  }
}

/* ================= READER ================= */
const readerPreloadCache = new Map();
function readerPreloadImage(url) {
  if (!url) return Promise.resolve(true);
  const hit = readerPreloadCache.get(url);
  if (hit) return hit.promise;
  const img = new Image();
  img.decoding = 'async';
  const entry = { img, promise: null };
  img.src = url;
  entry.promise = (img.decode
    ? img.decode()
    : new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; })
  ).then(() => true).catch(() => false);
  readerPreloadCache.set(url, entry);
  return entry.promise;
}
function readerSpreadUrls(r, pos) {
  const sp = r.spreads[pos]; if (!sp) return [];
  const urls = new Set();
  const addSide = (sd) => {
    if (!sd || !sd.page) return;
    const kind = sd.kind || pageKind(sd.page);
    const group = pageGroup(kind);
    const slots = normalizeSlots(sd.page, group);
    for (const s of slots) {
      if (!s) continue;
      const photo = photoById(s.photo_id);
      if (photo) urls.add(photoSrc(photo, 'preview'));
    }
  };
  addSide(sp.left); addSide(sp.right);
  return [...urls];
}
function readerPreloadWindow(r, center) {
  const urls = new Set();
  for (const d of [0, 1, -1, 2, -2]) {
    const pos = center + d;
    if (pos < 0 || pos >= r.spreads.length) continue;
    for (const u of readerSpreadUrls(r, pos)) urls.add(u);
  }
  return Promise.all([...urls].map(readerPreloadImage));
}
async function waitReaderSpreadReady(r, pos) {
  const urls = readerSpreadUrls(r, pos);
  if (!urls.length) return true;
  await Promise.all(urls.map(readerPreloadImage));
  return state.reader === r;
}
function openReader(startPos = 0) {
  const ed = editorState(); if (!ed) return;
  closeReader();
  const book = { ...ed.book };
  syncBookFromState({ ...ed, book });
  const r = { book, cover: clonePageObj(ed.cover), back: clonePageObj(ed.back), pages: ed.pages.map(clonePageObj), pos: 0, spreads: [], single: false, autoTimer: null, pending: false };
  r.spreads = buildSpreads(r);
  r.pos = Math.max(0, Math.min(r.spreads.length - 1, Math.round(Number(startPos) || 0)));
  state.reader = r;
  writeUI({ reader: { bookId: book.id, pos: r.pos } });
  const el = document.createElement('div'); el.className = 'reader-overlay'; el.id = 'reader';
  el.innerHTML = `<div class="reader-top"><span class="wordmark">Fotobuch</span><span class="reader-title">${esc(book.title)}</span><button class="reader-close" type="button" data-close-reader aria-label="Reader schließen">×</button></div><div class="reader-stage" id="reader-stage"></div><div class="reader-bar"><button class="round" type="button" data-action="reader-prev" aria-label="Zurückblättern">←</button><span class="reader-count" id="reader-count"></span><button class="round" type="button" data-action="reader-next" aria-label="Weiterblättern">→</button><button type="button" data-action="reader-auto" id="reader-auto-btn">Auto</button><button type="button" data-action="reader-full" id="reader-full-btn">Vollbild</button><button type="button" data-hide-mobile data-action="reader-close">Schließen</button></div>`;
  $('#overlays').appendChild(el);
  el.addEventListener('click', (e) => { if (e.target.closest('[data-close-reader]')) closeReader(); });
  document.addEventListener('keydown', readerKey);
  renderReader();
}
function readerKey(e) {
  const r = state.reader; if (!r) return;
  const tag = e.target?.tagName;
  if (e.key === 'Escape') { closeReader(); return; }
  if (/INPUT|TEXTAREA|SELECT/.test(tag || '')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && tag !== 'BUTTON')) { e.preventDefault(); readerGo(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); readerGo(-1); }
  else if (e.key === 'Home') { e.preventDefault(); readerShow(0); }
  else if (e.key === 'End') { e.preventDefault(); readerShow(r.spreads.length - 1); }
  else if (e.key === 'f' || e.key === 'F') readerFullscreen();
  else if (e.key === 'p' || e.key === 'P') readerToggleAuto();
}
function readerToggleAuto() {
  const r = state.reader; if (!r) return;
  const btn = $('#reader-auto-btn');
  if (r.autoTimer) { clearInterval(r.autoTimer); r.autoTimer = null; if (btn) btn.textContent = 'Auto'; return; }
  if (r.pos >= r.spreads.length - 1) readerShow(0);
  if (btn) btn.textContent = 'Anhalten';
  r.autoTimer = setInterval(() => { const cur = state.reader; if (!cur) return; if (cur.pos >= cur.spreads.length - 1) { readerToggleAuto(); return; } readerGo(1); }, 6500);
}
function readerFullscreen() {
  const el = $('#reader'); if (!el) return;
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  } catch {}
}
async function readerGo(dir) {
  const r = state.reader; if (!r || r.animating || r.pending) return;
  const next = Math.max(0, Math.min(r.spreads.length - 1, r.pos + dir));
  if (next === r.pos) return;
  r.pending = true;
  await waitReaderSpreadReady(r, next);
  r.pending = false;
  if (state.reader !== r || r.animating) return;
  if (r.pos === next) return;
  r.pos = next; renderReader(dir);
}
async function readerShow(pos) {
  const r = state.reader; if (!r || r.animating || r.pending) return;
  const next = Math.max(0, Math.min(r.spreads.length - 1, pos));
  if (next === r.pos) return;
  r.pending = true;
  await waitReaderSpreadReady(r, next);
  r.pending = false;
  if (state.reader !== r || r.animating) return;
  if (r.pos === next) return;
  const dir = next > r.pos ? 1 : -1; r.pos = next; renderReader(dir);
}
function readerSideHtml(r, sd, forFlip = false) {
  const F = formatOf(r.book.format);
  if (!sd) return forFlip ? `<div class="reader-page blank" style="aspect-ratio:${F.w}/${F.h}"></div>` : '<div class="reader-page void"></div>';
  if (sd.blank) return `<div class="reader-page blank" style="aspect-ratio:${F.w}/${F.h}"></div>`;
  return `<div class="reader-page">${pageRender(sd.page, sd.kind, r.book, { q: 'preview', edit: false, eager: true })}</div>`;
}
function readerSpreadHtml(r, sp) {
  const side = (sd) => readerSideHtml(r, sd, false);
  const single = (sp.left == null || sp.right == null);
  if (single) {
    const only = sp.left && sp.left.page ? side(sp.left) : side(sp.right);
    return `<div class="reader-book single">${only}</div>`;
  }
  return `<div class="reader-book">${side(sp.left)}${side(sp.right)}</div>`;
}
function readerUpdateBar(r, sp) {
  const total = r.pages.length;
  const label = r.pos === 0 ? 'Titel' : r.pos === r.spreads.length - 1 ? 'Rückseite' : `Seite ${sp.label} von ${total}`;
  const c = $('#reader-count'); if (c) c.textContent = label;
  const prev = $('[data-action="reader-prev"]', $('#reader')); const next = $('[data-action="reader-next"]', $('#reader'));
  if (prev) prev.disabled = r.pos === 0; if (next) next.disabled = r.pos === r.spreads.length - 1;
}
function renderReader(dir = 0) {
  const r = state.reader; if (!r) return;
  writeUI({ reader: { bookId: r.book.id, pos: r.pos } });
  const stage = $('#reader-stage'); const sp = r.spreads[r.pos];
  if (!stage || !sp) return;
  void readerPreloadWindow(r, r.pos);
  readerUpdateBar(r, sp);
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prevPos = dir ? r.pos - dir : -1;
  if (!dir || calm || prevPos < 0 || prevPos >= r.spreads.length) { stage.innerHTML = readerSpreadHtml(r, sp); return; }
  const prevSp = r.spreads[prevPos]; const nextSp = sp;
  const F = formatOf(r.book.format);
  const flipW = 760;
  // Behind pages + flipping sheet; matches physical page turn incl. opening cover and closing back cover.
  const behindLeft = dir > 0 ? prevSp.left : nextSp.left;
  const behindRight = dir > 0 ? nextSp.right : prevSp.right;
  const frontSide = dir > 0 ? prevSp.right : nextSp.right;
  const backSide = dir > 0 ? nextSp.left : prevSp.left;
  const sideOrBlank = (sd) => readerSideHtml(r, sd, true);
  r.animating = true;
  stage.innerHTML = `<div class="reader-flip-wrap"><div class="reader-book">
      ${sideOrBlank(behindLeft)}${sideOrBlank(behindRight)}
    </div><div class="reader-flip-sheet" id="reader-sheet" aria-hidden="true">
      <div class="reader-flip-face front">${sideOrBlank(frontSide)}</div>
      <div class="reader-flip-face back">${sideOrBlank(backSide)}</div>
    </div></div>`;
  const sheet = $('#reader-sheet', stage);
  if (!sheet) { r.animating = false; stage.innerHTML = readerSpreadHtml(r, sp); return; }
  sheet.style.transition = 'none';
  sheet.style.transform = `rotateY(${dir > 0 ? 0 : -180}deg)`;
  void sheet.offsetWidth;
  sheet.style.transition = `transform ${flipW}ms cubic-bezier(.42,.02,.28,1)`;
  requestAnimationFrame(() => { sheet.style.transform = `rotateY(${dir > 0 ? -180 : 0}deg)`; });
  const finish = () => {
    if (state.reader !== r) return;
    clearTimeout(timer); r.animating = false;
    if (r.pos === r.spreads.length - 1) { /* noop */ }
    const cur = r.spreads[r.pos]; if (cur) stage.innerHTML = readerSpreadHtml(r, cur);
  };
  const timer = setTimeout(finish, flipW + 90);
  sheet.addEventListener('transitionend', finish, { once: true });
}
function closeReader() {
  if (state.reader) {
    if (state.reader.autoTimer) clearInterval(state.reader.autoTimer);
    document.removeEventListener('keydown', readerKey);
    state.reader = null;
  }
  try { if (document.fullscreenElement) document.exitFullscreen(); } catch {}
  $('#reader')?.remove();
  readerPreloadCache.clear();
  clearUIKeys('reader');
}

/* ================= PRINT ================= */
function dpiStatsForBook(book, cover, pages, back) {
  let low = 0; const used = new Set();
  const scan = (page, kind) => {
    const group = pageGroup(kind); const L = normalizeLayout(page.layout, group);
    const geom = pageGeometry(L, book.format, book.gap, { title: page.title || '', caption: page.caption || '' }, group);
    const slots = normalizeSlots({ layout: L, slots: page.slots }, group);
    geom.slots.forEach((r, i) => {
      const s = slots[i]; if (!s) return; const p = photoById(s.photo_id); if (!p) return;
      used.add(p.id);
      const dpi = slotDpi(p.width || 0, p.height || 0, r, s);
      if (dpi > 0 && dpi < 300) low++;
    });
  };
  scan(cover, 'cover'); pages.forEach((p) => scan(p, 'inner')); scan(back, 'back');
  return { low, used };
}
async function viewPrint(bookId) {
  destroyMap();
  if (!bookId) return navigate('books');
  const [detail, photos] = await Promise.all([api(`/api/books/${encodeURIComponent(bookId)}`), loadPhotos(true)]);
  state.photos = photos;
  const { book, pages } = detail;
  const cover = coverObjectFromBook(book); const back = backObjectFromBook(book);
  const normPages = pages.map((p) => ({ ...p, kind: 'inner', layout: normalizeLayout(p.layout, 'inner'), slots: normalizeSlots(p, 'inner'), title: p.title || '', caption: p.caption || '', background: p.background || '', auto: !!p.auto }));
  const { low, used } = dpiStatsForBook(book, cover, normPages, back);
  const F = formatOf(book.format);
  const hasPages = normPages.length > 0;
  const coverHasPhoto = cover.slots.some((s) => s && photoById(s.photo_id));
  const backHas = back.slots.some((s) => s && photoById(s.photo_id)) || !!(back.title || back.caption);
  const checks = [];
  checks.push({ ok: hasPages, text: hasPages ? `${normPages.length} ${normPages.length === 1 ? 'Seite' : 'Seiten'} angelegt.` : 'Noch keine Seiten angelegt.' });
  checks.push({ ok: low === 0, text: low === 0 ? 'Alle Fotos haben mindestens 300 dpi.' : `${low} ${low === 1 ? 'Foto hat' : 'Fotos haben'} weniger als 300 dpi.` });
  checks.push({ ok: true, text: `Format ${F.label} mit ${F.bleed} mm Beschnitt.` });
  checks.push({ ok: coverHasPhoto || !!(cover.title || '').trim(), text: coverHasPhoto ? 'Cover mit Foto gestaltet.' : 'Cover ohne Foto gestaltet.' });
  checks.push({ ok: true, text: backHas ? 'Rückseite gestaltet.' : 'Rückseite leer.' });
  const checksHtml = checks.map((c) => `<li><span class="dot ${c.ok ? '' : 'warn'}">${c.ok ? '✓' : '!'}</span><span>${esc(c.text)}</span></li>`).join('');
  $('#view').innerHTML = `<div class="print-wrap"><div class="print-info"><div class="print-head rise"><p class="eyebrow">Druck</p><h1 class="display page-title">${esc(book.title)}</h1><p class="lede">PDFs für den Druck erzeugen.</p></div><section class="print-section rise rise-1"><div class="product-row"><span class="k">Format</span><span class="v">${esc(F.label)}<small>+ ${F.bleed} mm Beschnitt</small></span></div><div class="product-row"><span class="k">Seiten</span><span class="v">${normPages.length}<small>Innenseiten</small></span></div><div class="product-row"><span class="k">Fotos</span><span class="v">${used.size}<small>verwendet</small></span></div></section><section class="print-section rise rise-2"><p class="eyebrow">Prüfung</p><ul class="checklist">${checksHtml}</ul></section><div class="print-actions rise rise-2"><a class="btn btn-dark ${hasPages ? '' : 'disabled'}" href="${BASE}/api/books/${esc(book.id)}/export/inside.pdf" ${hasPages ? '' : 'aria-disabled="true" onclick="return false;"'}><span>Innenseiten-PDF</span><span class="arr">↓</span></a><a class="btn btn-outline" href="${BASE}/api/books/${esc(book.id)}/export/cover.pdf"><span>Umschlag-PDF</span><span class="arr">↓</span></a><button class="btn btn-ghost" type="button" data-view="editor" data-id="${esc(book.id)}">Zurück zum Album</button></div></div><aside class="print-stage"><div class="print-covers"><div class="print-cover rise rise-1">${pageRender(cover, 'cover', book, { q: 'preview', edit: false })}</div><div class="print-cover rise rise-2">${pageRender(back, 'back', book, { q: 'preview', edit: false })}</div></div><div class="pdf-row"><span><b>Innenseiten</b> · ${normPages.length} Seiten</span><span>PDF</span></div><div class="pdf-row"><span><b>Umschlag</b> · Vorder- und Rückseite</span><span>PDF</span></div></aside></div>`;
}

/* ================= ACTIONS ================= */
function handleAction(action, el) {
  if (action === 'pick-photos') { $('#file-input').click(); return; }
  if (action === 'pick-folder') { $('#folder-input').click(); return; }
  if (action === 'open-upload') { openUploadModal(); return; }
  if (action === 'open-nextcloud') { openNextcloudModal(); return; }
  if (action === 'nc-folder') { ncList(el.dataset.path); return; }
  if (action === 'nc-select-all') { ncToggleAll(); return; }
  if (action === 'nc-toggle') {
    const st = state.nc; if (!st) return;
    const p = el.dataset.path;
    if (st.selected.has(p)) st.selected.delete(p); else st.selected.set(p, true);
    const sel = st.selected.has(p);
    el.classList.toggle('sel', sel);
    const check = el.querySelector('.nc-check'); if (check) check.textContent = sel ? '✓' : '';
    ncSyncSelection(); return;
  }
  if (action === 'delete-photo') { deletePhotoFlow(el.dataset.id); return; }
  if (action === 'lightbox-prev') { lightboxStep(-1); return; }
  if (action === 'lightbox-next') { lightboxStep(1); return; }
  if (action === 'toggle-select-photo') { togglePhotoSelection(el.dataset.id); return; }
  if (action === 'select-all-photos') { selectAllPhotos(); return; }
  if (action === 'clear-photo-selection') { state.photoSel = new Set(); updatePhotoSelectionUi(); return; }
  if (action === 'toggle-noplace-filter') { toggleNoPlaceFilter(); return; }
  if (action === 'toggle-last-upload-filter') { toggleLastUploadFilter(); return; }
  if (action === 'sort-photos-date') { setPhotoSort('date'); return; }
  if (action === 'sort-photos-place') { setPhotoSort('place'); return; }
  if (action === 'reset-photo-filters') { resetPhotoFilters(); return; }
  if (action === 'set-selection-place') { openBulkPlaceModal(); return; }
  if (action === 'bulk-delete-photos') { bulkDeletePhotos(); return; }
  if (action === 'add-selection-to-album') { openAddToAlbumModal(); return; }
  if (action === 'append-to-album') { appendSelectionToAlbum(el.dataset.id); return; }
  if (action === 'delete-book') { deleteBookFlow(el.dataset.id, el.dataset.title || ''); return; }
  if (action === 'new-book') { openNewBook(); return; }
  if (action === 'open-photo') { openLightbox(el.dataset.id); return; }
  if (action === 'map-place') { state.mapSelect?.(el.dataset.name, true); return; }
  if (action === 'reader-prev') { readerGo(-1); return; }
  if (action === 'reader-next') { readerGo(1); return; }
  if (action === 'reader-auto') { readerToggleAuto(); return; }
  if (action === 'reader-full') { readerFullscreen(); return; }
  if (action === 'reader-close') { closeReader(); return; }
  if (action === 'open-reader') { openReader(); return; }
  if (action === 'tray-photo' || action.startsWith('editor-')) { editorAction(action, el); return; }
}
document.addEventListener('keydown', (e) => {
  if ($('#lightbox') && state.lightbox) {
    const tag = e.target?.tagName || '';
    if (!/INPUT|TEXTAREA|SELECT/.test(tag)) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); lightboxStep(-1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); lightboxStep(1); return; }
    }
  }
  if (e.key !== 'Escape') return;
  if ($('#lightbox')) { closeLightbox(); return; }
  if ($('#reader')) { closeReader(); return; }
  if ($('#place-modal')) { closePlacePrompt(); return; }
  if ($('#bulk-place-modal')) { closeOverlays(); return; }
  if ($('#newbook-modal') || $('#nc-modal') || $('#upload-modal') || $('#rebuild-modal') || $('#add-album-modal')) { if (!uploading) closeOverlays(); }
});
document.addEventListener('keydown', (e) => {
  const ed = editorState(); if (!ed || state.view !== 'editor') return;
  if ($('#reader') || $('#lightbox') || $('.modal-layer')) return;
  const tag = e.target?.tagName || ''; if (/INPUT|TEXTAREA|SELECT/.test(tag) || e.target?.isContentEditable) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); editorTurn(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); editorTurn(-1); }
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    const page = pageObjectByAbs(ed, ed.sel.abs);
    if (page && ed.sel.slot >= 0 && page.slots[ed.sel.slot]) { e.preventDefault(); commitEditor(() => { page.slots[ed.sel.slot] = null; }); }
  }
});
window.addEventListener('beforeunload', (e) => {
  if (state.editor?.dirty || uploading) { e.preventDefault(); e.returnValue = ''; }
});
// drag and drop upload onto the window while logged in
window.addEventListener('dragover', (e) => {
  if (!state.user) return;
  const types = [...(e.dataTransfer?.types || [])];
  if (edDrag || types.includes('text/photo-id') || types.includes('text/x-slot')) {
    e.preventDefault();
    try { e.dataTransfer.dropEffect = edDrag?.kind === 'slot' ? 'move' : 'copy'; } catch {}
    return;
  }
  if (types.includes('Files')) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  const types = [...(e.dataTransfer?.types || [])];
  // A photo/layout dragged inside the editor is never a file upload and must
  // never open the upload/place prompt, even if it was dropped outside a slot.
  if (edDrag || types.includes('text/photo-id') || types.includes('text/x-slot')) {
    e.preventDefault();
    edDrag = null;
    return;
  }
  if (!state.user || !types.includes('Files')) return;
  e.preventDefault();
  if ($('#lightbox') || $('#reader')) return;
  const files = [...e.dataTransfer.files];
  if (files.length) openUploadModal(files);
});
window.addEventListener('resize', () => { state.map?.resize?.(); });
document.addEventListener('dragend', () => { edDrag = null; });

boot();
