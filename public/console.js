// FamilyLife console: the page for a shared tablet on the kitchen wall.
//
// With nobody signed in it shows what the whole family may see: the dates
// coming up, three large actions (a photo of a new paper, a question by voice,
// how many documents wait to be checked) and the family's faces. A tap on a
// face and a PIN on the on-screen keypad open that person's own view; two
// minutes without a touch bring the family's view back (the server ends such
// a sign-in after 15 minutes in any case). The admin pairs the tablet once,
// from the tablet itself; an unpaired browser only sees the pairing screen.

import { t, setLang, detectLang, storedLang, getLang, fmtDate, locale } from './i18n.js';
import './console-i18n.js';
import './notes-i18n.js';
import { Recorder, Reader, micSupported } from './voice.js';

const IDLE_MS = 120_000;
const WARN_MS = 15_000;
const REFRESH_MS = 60_000;
const DAYS = 30;
const MODULE_COLORS = { health: '#2a78d6', taxes: '#c29b1a', holidays: '#1aa3b3', car: '#d9480f', home: '#2b8a3e', school: '#8c6ad6', family: '#8c98a3' };

const $ = (id) => document.getElementById(id);
const screen = $('screen');
const sheet = $('sheet');
const state = { session: null, status: null, home: null, lastTouch: Date.now(), offline: false };

// Helpers ---------------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'style') Object.assign(n.style, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) n.append(c);
  return n;
}

const ICONS = {
  camera: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.3-2h5.2l1.3 2h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.6"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
  check: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  due: '<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2a3.6 3.6 0 1 0 0 5.6M7.5 11h5.5M7.5 13.2h5.5"/>',
  appointment: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><circle cx="12" cy="15" r="1.6" fill="currentColor"/>',
  expiry: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9"/>',
  travel: '<path d="M10.5 13.5 4 11l1.5-1.5 7 .5 4-4c.8-.8 2.2-.8 2.5 0 .3.8-.2 1.7-1 2.5l-4 4 .5 7L13 21l-2.5-6.5L8 17v2.5L6.5 21 5 17.5 1.5 16 3 14.5h2.5z"/>',
  other: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="m7.5 12.5 3 3 6-6.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
};
const icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.7');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] ?? ICONS.other;
  return s;
};
const initials = (name) => name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
const firstName = (name) => String(name).split(/\s+/)[0];
const avatar = (p, big = false) => el('span', { class: `av${big ? ' big' : ''}`, style: { background: p.color || '#8c98a3' }, text: initials(p.name), 'aria-hidden': 'true' });

async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const res = await fetch(`api/${path}`, {
    method,
    headers: body !== undefined && !raw ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error || `HTTP ${res.status}`), { status: res.status, retryAfter: j.retryAfter, body: j });
  return j;
}

let toastTimer = null;
function toast(text, action = null) {
  const n = $('toast');
  n.replaceChildren(...[el('span', { text }), action ? el('button', { type: 'button', text: action.label, onclick: action.run }) : null].filter(Boolean));
  n.hidden = false;
  clearTimeout(toastTimer);
  if (!action) toastTimer = setTimeout(() => (n.hidden = true), 4000);
}
const hideToast = () => ($('toast').hidden = true);

// Day and night ----------------------------------------------------------------

function applyTheme() {
  const d = new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
  const day = mins >= 7 * 60 && mins < 19 * 60 + 30;
  document.body.classList.toggle('day', day);
  document.body.classList.toggle('night', !day);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', day ? '#f4f1ea' : '#101316');
}

// The screen stays on while the console is in use (Safari 16.4+, Chrome).
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && !wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    }
  } catch {
    /* not allowed now: the next tap tries again */
  }
}

// Who is here -------------------------------------------------------------------

const me = () => state.session?.person ?? null;
const isConsole = () => !!state.session?.console;

async function loadSession() {
  state.session = await api('session');
  return state.session;
}

async function signOut() {
  closeSheet();
  hideToast();
  await api('session', { method: 'DELETE' }).catch(() => {});
  await loadSession().catch(() => {});
  await render();
}

/** Two minutes without a touch on a console: back to the family's view. */
function idleTick() {
  if (!me() || !isConsole()) return;
  if (rec?.active || reading) state.lastTouch = Date.now();
  const left = IDLE_MS - (Date.now() - state.lastTouch);
  const bar = document.querySelector('.idle-bar > i');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, (left / IDLE_MS) * 100))}%`;
  if (left <= 0) return signOut();
  if (left <= WARN_MS) toast(t('console.idle', { s: Math.ceil(left / 1000) }), { label: t('console.stay'), run: () => ((state.lastTouch = Date.now()), hideToast()) });
}
const touched = () => {
  const wasWarning = me() && isConsole() && IDLE_MS - (Date.now() - state.lastTouch) <= WARN_MS;
  state.lastTouch = Date.now();
  if (wasWarning) hideToast();
  keepAwake();
};

// Rendering ---------------------------------------------------------------------

async function render() {
  const s = state.session;
  if (!s) return;
  // sign-in off (a test copy): the console works on everything, without faces
  if (s.auth && s.setup) return renderSetupNeeded();
  if (s.auth && !s.console) return renderPairing();
  try {
    [state.home, state.status] = await Promise.all([api(`console/home?days=${DAYS}`), api('status')]);
    state.offline = false;
  } catch (e) {
    if (e.status === 401) {
      await loadSession().catch(() => {});
      if (state.session?.auth && !state.session.console) return renderPairing();
    }
    state.offline = true;
    toast(t('console.offline'));
    return;
  }
  screen.replaceChildren(header(), el('div', { class: 'main' }, upcoming(), kitchen(), actions()), peopleRow());
}

function greeting() {
  const h = new Date().getHours();
  return t(h < 12 ? 'console.morning' : h < 18 ? 'console.afternoon' : 'console.evening');
}

function header() {
  const p = me();
  const fam = state.status?.familyName;
  const who = p
    ? el('div', { class: 'who' },
      el('div', { class: 'idle-bar', 'aria-hidden': 'true', hidden: !isConsole() }, el('i', { style: { width: '100%' } })),
      p.role === 'admin' && isConsole() ? el('button', { type: 'button', class: 'pill-btn ghost', 'aria-label': t('console.settings'), onclick: settingsSheet }, icon('gear')) : null,
      el('button', { type: 'button', class: 'pill-btn', onclick: () => (location.href = './') }, t('console.archive')),
      el('button', { type: 'button', class: 'pill-btn accent', onclick: signOut }, avatar(p), t('console.signout')))
    : null;
  return el('header', { class: 'head' },
    el('div', { class: 'clock', id: 'clock', text: clockText() }),
    el('div', { class: 'today' },
      el('div', { class: 'day-name', id: 'day-name', text: new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }) }),
      el('div', { class: 'greet', text: p ? `${greeting()}, ${firstName(p.name)}` : fam ? `${greeting()} · ${t('console.family', { name: fam })}` : greeting() })),
    who);
}
const clockText = () => new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function upcoming() {
  const h = state.home;
  const today = h.today;
  const tomorrow = addDays(today, 1);
  const people = new Map(h.people.map((p) => [p.id, p]));
  const groups = new Map();
  for (const d of h.upcoming) {
    const key = d.date < today ? 'late' : d.date;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  const title = (key) => (key === 'late' ? t('console.late') : key === today ? t('console.today') : key === tomorrow ? t('console.tomorrow') : fmtDate(key, { weekday: 'long', day: 'numeric', month: 'long' }));
  const row = (d) => {
    const late = d.date < today;
    const person = d.personId ? people.get(d.personId) : null;
    const body = [
      el('span', { class: 'ico' }, icon(d.type)),
      el('span', {},
        el('div', { class: 'what', text: d.what || d.title || t(`console.type.${d.type}`) }),
        el('div', { class: 'meta' },
          person ? el('span', {}, el('span', { class: 'dot', style: { background: person.color } }), ' ', firstName(person.name)) : null,
          d.title && d.what ? el('span', { text: d.title }) : null,
          d.state === 'review' ? el('span', { class: 'tag pending', text: t('console.pending') }) : null)),
      // a time when there is one; a past date when it is late; otherwise only what kind of date it is
      d.time || late
        ? el('span', { class: 'when' }, d.time || fmtDate(d.date, { day: 'numeric', month: 'short' }), el('small', { text: t(`console.type.${d.type}`) }))
        : el('span', { class: 'when label', text: t(`console.type.${d.type}`) }),
    ];
    const cls = `date-row ${d.type}${late ? ' late' : ''}`;
    // a signed-in person opens the document in the archive; the family's view only shows the date
    return me() ? el('button', { type: 'button', class: cls, onclick: () => (location.href = `./#/doc/${d.documentId}`) }, body) : el('div', { class: cls }, body);
  };
  const list = h.upcoming.length
    ? el('div', { class: 'dates' }, [...groups.entries()].map(([key, items]) => el('section', { class: `group${key === today ? ' today-group' : ''}` }, el('h3', { text: title(key) }), items.map(row))))
    : el('div', { class: 'dates' }, el('p', { class: 'empty' }, el('strong', { text: t('console.empty.title') }), me() || !state.session.auth ? t('console.empty.person', { n: DAYS }) : t('console.empty.family')));
  return el('section', { class: 'card upcoming' }, el('h2', {}, t('console.upcoming'), el('span', { class: 'sub', text: t('console.upcoming.sub', { n: DAYS }) })), list);
}

function actions() {
  const n = state.home.review ?? 0;
  return el('div', { class: 'actions' },
    el('button', { type: 'button', class: 'action primary', onclick: () => $('camera').click() },
      el('span', { class: 'big-ico' }, icon('camera')),
      el('span', {}, el('div', { class: 'label', text: t('console.photo') }), el('div', { class: 'hint', text: t('console.photo.hint') }))),
    el('button', { type: 'button', class: 'action', onclick: voiceSheet },
      el('span', { class: 'big-ico' }, icon('mic')),
      el('span', {}, el('div', { class: 'label', text: t('console.voice') }), el('div', { class: 'hint', text: me() ? t('console.voice.hint.person') : t('console.voice.hint') }))),
    el('button', { type: 'button', class: 'action', onclick: openReview },
      el('span', { class: 'big-ico' }, icon('check')),
      el('span', {}, el('div', { class: 'label', text: t('console.review') }), el('div', { class: 'hint', text: t('console.review.hint') })),
      el('span', { class: `count${n ? '' : ' zero'}`, text: String(n) })));
}

function peopleRow() {
  if (!state.session.auth) return el('div');
  const p = me();
  return el('nav', { class: 'people', 'aria-label': t('console.who') },
    el('span', { class: 'label', text: t('console.who') }),
    state.home.people.map((x) => el('button', { type: 'button', class: `face${p?.id === x.id ? ' me' : ''}`, onclick: () => (p?.id === x.id ? null : pinSheet(x, { then: () => render() })) }, avatar(x), firstName(x.name))));
}

// The board and the lists ------------------------------------------------------------
//
// Everyone at the console reads the post-its and may tick, add or clear a list's lines;
// writing a post-it needs a person (a face and a PIN), so the board says who wrote what.

const NOTE_COLORS = ['yellow', 'pink', 'blue', 'green', 'orange'];

function kitchen() {
  // a server not yet restarted after an update sends no board: an empty one, not a broken screen
  const h = { board: [], lists: [], ...state.home };
  const people = new Map(h.people.map((p) => [p.id, p]));
  const post = (n) => el('article', { class: `postit c-${n.color || 'yellow'}${n.canEdit ? ' editable' : ''}` },
    el('p', { class: 'txt', text: n.body }),
    el('footer', {}, n.createdBy && people.get(n.createdBy) ? firstName(people.get(n.createdBy).name) : '', n.until ? el('span', { text: ` · ${fmtDate(n.until, { day: 'numeric', month: 'short' })}` }) : null),
    n.canEdit ? el('button', { type: 'button', class: 'x', 'aria-label': t('board.remove'), text: '×', onclick: () => noteCall(`notes/${n.id}`, { method: 'DELETE' }) }) : null);
  const board = el('section', { class: 'card board' },
    el('h2', {}, t('console.board'), el('button', { type: 'button', class: 'pill-btn small', onclick: newPost }, '+ ', t('console.board.add'))),
    h.board.length ? el('div', { class: 'postits' }, h.board.map(post)) : el('p', { class: 'empty small', text: t('console.board.empty') }));
  const lists = el('section', { class: 'card lists' },
    el('h2', {}, t('console.lists')),
    h.lists.length ? el('div', { class: 'list-scroll' }, h.lists.map(listCard)) : el('p', { class: 'empty small', text: t('console.lists.empty') }));
  return el('div', { class: 'kitchen' }, board, lists);
}

function listCard(n) {
  const done = n.items.filter((x) => x.done).length;
  const add = el('input', { type: 'text', maxlength: '200', placeholder: t('notes.addItem'), enterkeyhint: 'done' });
  return el('div', { class: 'klist' },
    el('h3', {}, n.title || t('notes.untitledList'), done ? el('button', { type: 'button', class: 'clear', onclick: () => noteCall(`notes/${n.id}/clear`, { method: 'POST' }), text: t('notes.clearDone', { n: done }) }) : null),
    el('ul', {}, n.items.map((x) => el('li', {},
      el('button', { type: 'button', class: `item${x.done ? ' done' : ''}`, 'aria-pressed': String(x.done), onclick: () => noteCall(`notes/${n.id}/items/${x.id}`, { method: 'PATCH', body: { done: !x.done } }) },
        el('span', { class: 'box', 'aria-hidden': 'true', text: x.done ? '✓' : '' }), el('span', { class: 'txt', text: x.text }))))),
    el('form', { class: 'add-line', onsubmit: (e) => {
      e.preventDefault();
      if (add.value.trim()) noteCall(`notes/${n.id}/items`, { method: 'POST', body: { text: add.value } });
    } }, add, el('button', { type: 'submit', class: 'pill-btn small', text: '+' })));
}

async function noteCall(path, opts) {
  try {
    await api(path, opts);
    await render();
  } catch (e) {
    toast(e.message);
  }
}

/** A new post-it: with nobody signed in, first who is writing (a face, then the PIN). */
function newPost() {
  if (me() || !state.session.auth) return postSheet();
  openSheet(el('div', { class: 'panel' },
    closeBtn(),
    el('h2', { text: t('console.board.who') }),
    el('div', { class: 'people', style: { flexWrap: 'wrap', marginTop: '22px' } },
      state.home.people.map((p) => el('button', { type: 'button', class: 'face', onclick: () => pinSheet(p, { then: async () => (await render(), postSheet()) }) }, avatar(p), firstName(p.name))))));
}

function postSheet() {
  let color = 'yellow';
  const text = el('textarea', { rows: '4', maxlength: '500', placeholder: t('board.placeholder'), class: 'post-text' });
  const sw = el('div', { class: 'swatches' });
  const paint = () => {
    for (const b of sw.children) b.classList.toggle('on', b.dataset.c === color);
  };
  for (const c of NOTE_COLORS) {
    const b = el('button', { type: 'button', class: `sw c-${c}`, 'aria-label': t(`board.c.${c}`), onclick: () => ((color = c), paint()) });
    b.dataset.c = c;
    sw.append(b);
  }
  paint();
  const save = el('button', { type: 'button', class: 'pill-btn accent', text: t('notes.save'), onclick: async () => {
    if (!text.value.trim()) return text.focus();
    save.disabled = true;
    try {
      await api('notes', { method: 'POST', body: { kind: 'post', body: text.value, color } });
      closeSheet();
      await render();
    } catch (e) {
      save.disabled = false;
      toast(e.message);
    }
  } });
  openSheet(el('div', { class: 'panel post-panel' },
    closeBtn(),
    el('h2', { text: t('board.add') }),
    el('p', { class: 'lead', text: t('board.everyone') }),
    text, sw,
    el('div', { class: 'row-btns' }, save)));
  setTimeout(() => text.focus(), 50);
}

// Sheets --------------------------------------------------------------------------

function openSheet(panel) {
  sheet.replaceChildren(panel);
  sheet.hidden = false;
}
function closeSheet() {
  rec?.cancel();
  rec = null;
  reader?.stop();
  sheet.hidden = true;
  sheet.replaceChildren();
}
sheet.addEventListener('click', (e) => {
  if (e.target === sheet) closeSheet();
});
const closeBtn = () => el('button', { type: 'button', class: 'close', 'aria-label': t('console.close'), onclick: closeSheet, text: '×' });

/** The PIN keypad for one person; `then` runs once they are signed in. */
function pinSheet(person, { then, lead = null } = {}) {
  let pin = '';
  const dots = el('div', { class: 'pin-dots', 'aria-hidden': 'true' });
  const msg = el('div', { class: 'pin-msg', role: 'status' });
  const panel = el('div', { class: 'panel pin-panel' });
  const ok = el('button', { type: 'button', class: 'key ok', text: '✓', 'aria-label': t('console.pin.ok'), disabled: true, onclick: () => submit() });
  const paint = () => {
    dots.replaceChildren(...Array.from({ length: Math.max(4, pin.length) }, (_, i) => el('i', { class: i < pin.length ? 'on' : '' })));
    ok.disabled = pin.length < 4;
  };
  const press = (k) => {
    msg.textContent = '';
    if (k === 'del') pin = pin.slice(0, -1);
    else if (pin.length < 12) pin += k;
    paint();
  };
  const submit = async () => {
    if (pin.length < 4) return;
    ok.disabled = true;
    try {
      await api('session', { method: 'POST', body: { personId: person.id, pin } });
      document.removeEventListener('keydown', onKey);
      await loadSession();
      state.lastTouch = Date.now();
      closeSheet();
      await then?.();
    } catch (e) {
      pin = '';
      paint();
      panel.classList.remove('shake');
      void panel.offsetWidth;
      panel.classList.add('shake');
      msg.textContent = e.status === 429 || e.retryAfter ? t('auth.locked', { s: e.retryAfter ?? '' }) : e.status === 401 ? t('auth.wrong') : e.status === 409 ? t('auth.nopin') : e.message;
    }
  };
  const onKey = (e) => {
    if (sheet.hidden) return document.removeEventListener('keydown', onKey);
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
    else if (e.key === 'Enter') submit();
  };
  document.addEventListener('keydown', onKey);
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => el('button', { type: 'button', class: 'key', text: k, onclick: () => press(k) }));
  panel.append(...[
    closeBtn(),
    avatar(person, true),
    el('h2', { text: t('console.pin.for', { name: firstName(person.name) }) }),
    lead ? el('p', { class: 'lead', text: lead }) : null,
    state.session?.demoPin ? el('p', { class: 'lead', text: t('auth.demo', { pin: state.session.demoPin }) }) : null,
    dots, msg,
    el('div', { class: 'keypad' }, keys, el('button', { type: 'button', class: 'key soft', text: '⌫', 'aria-label': t('console.pin.delete'), onclick: () => press('del') }), el('button', { type: 'button', class: 'key', text: '0', onclick: () => press('0') }), ok),
  ].filter(Boolean));
  paint();
  openSheet(panel);
}

/** "To check": the archive's review list, for a signed-in adult. */
function openReview() {
  if (me() || !state.session.auth) return (location.href = './#/review');
  const adults = state.home.people.filter((p) => p.role === 'admin' || p.role === 'adult');
  openSheet(el('div', { class: 'panel' },
    closeBtn(),
    el('h2', { text: t('console.review') }),
    el('p', { class: 'lead', text: t('console.review.who') }),
    el('div', { class: 'people', style: { flexWrap: 'wrap', marginTop: '22px' } },
      adults.map((p) => el('button', { type: 'button', class: 'face', onclick: () => pinSheet(p, { then: () => (location.href = './#/review') }) }, avatar(p), firstName(p.name))))));
}

// Photo -----------------------------------------------------------------------------

$('camera').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const thumb = file.type.startsWith('image/') ? el('img', { class: 'thumb', src: URL.createObjectURL(file), alt: '' }) : null;
  openSheet(el('div', { class: 'panel photo-panel' }, el('div', { class: 'spinner' }), el('h2', { text: t('console.sending') }), thumb));
  try {
    await api('documents', { method: 'POST', raw: true, body: file, headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name || 'photo.jpg') } });
    openSheet(el('div', { class: 'panel photo-panel' },
      closeBtn(),
      el('div', { class: 'big-ico ok' }, icon('ok')),
      el('h2', { text: t('console.sent') }),
      el('p', { class: 'lead', text: me() ? t('console.sent.person') : t('console.sent.family') }),
      thumb,
      el('div', { class: 'row-btns' },
        el('button', { type: 'button', class: 'pill-btn', onclick: () => $('camera').click() }, icon('camera'), t('console.another')),
        el('button', { type: 'button', class: 'pill-btn accent', onclick: () => (closeSheet(), render()), text: t('console.done') }))));
  } catch (err) {
    const why = err.status === 409 ? t('console.dup') : err.status === 413 ? t('console.toobig') : err.status === 415 ? t('console.badtype') : err.message;
    openSheet(el('div', { class: 'panel photo-panel' }, closeBtn(), el('h2', { text: why }), thumb,
      el('div', { class: 'row-btns' }, el('button', { type: 'button', class: 'pill-btn accent', onclick: () => $('camera').click() }, icon('camera'), t('console.another')))));
  }
});

// Voice -----------------------------------------------------------------------------

let rec = null;
let reading = false;
const reader = new Reader({
  fetchAudio: (text, signal) => fetch('api/voice/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang: getLang() }), signal }),
  onState: (s) => {
    reading = s === 'loading' || s === 'playing';
    const b = document.getElementById('read-btn');
    if (b) b.textContent = reading ? t('console.stopreading') : t('console.readaloud');
  },
});

function voiceSheet() {
  const voice = state.status?.voice?.[getLang()] ?? {};
  const canTalk = micSupported() && !!voice.stt;
  const mic = el('button', { type: 'button', class: 'mic-big', 'aria-label': t('console.tap.talk') }, icon('mic'));
  const stateLine = el('div', { class: 'voice-state', text: canTalk ? t('console.tap.talk') : '' });
  const hint = el('div', { class: 'voice-hint', text: me() ? '' : t('console.voice.family') });
  const out = el('div');
  const typed = el('textarea', { rows: 2, placeholder: t('console.type'), 'aria-label': t('console.type') });
  const askBtn = el('button', { type: 'button', class: 'pill-btn accent', text: t('console.ask'), onclick: () => typed.value.trim() && ask(typed.value.trim(), false) });

  const paintMic = (mode) => {
    mic.dataset.mode = mode;
    mic.replaceChildren(icon(mode === 'rec' ? 'stop' : 'mic'));
    mic.disabled = mode === 'busy';
    mic.setAttribute('aria-label', mode === 'rec' ? t('console.tap.stop') : t('console.tap.talk'));
  };
  const ask = async (question, spoken) => {
    out.replaceChildren(el('div', { class: 'heard', text: `“${question}”` }), el('div', { class: 'spinner' }));
    stateLine.textContent = t('console.thinking');
    paintMic('busy');
    try {
      const r = await api('ask', { method: 'POST', body: { question, lang: getLang() } });
      stateLine.textContent = '';
      // nothing found: the family's view says where else to look
      const text = r.found && r.answer ? r.answer : r.answer || (me() ? t('ask.notFound') : t('console.notfound.family'));
      const readBtn = voice.tts && r.answer ? el('button', { type: 'button', id: 'read-btn', class: 'pill-btn', text: t('console.readaloud'), onclick: () => (reading ? reader.stop() : reader.read(text)) }) : null;
      out.replaceChildren(...[
        el('div', { class: 'heard', text: `“${question}”` }),
        el('div', { class: `answer${r.advice ? ' advice' : ''}`, text }),
        r.citations?.length ? el('div', { class: 'sources' }, el('div', { text: t('console.sources') }), el('ul', {}, r.citations.map((c) => el('li', { text: `[${c.n}] ${c.title ?? ''}` })))) : null,
        el('div', { class: 'row-btns' }, readBtn, el('button', { type: 'button', class: 'pill-btn accent', text: t('console.again'), onclick: () => (reader.stop(), out.replaceChildren(), (stateLine.textContent = canTalk ? t('console.tap.talk') : '')) })),
      ].filter(Boolean));
      // a spoken question gets a spoken answer
      if (spoken && voice.tts) reader.read(text);
    } catch (e) {
      stateLine.textContent = '';
      out.replaceChildren(el('div', { class: 'answer', text: e.message }));
    }
    paintMic('idle');
  };
  const stopAndSend = async () => {
    const r = rec?.stop();
    rec = null;
    mic.style.setProperty('--level', '0');
    if (!r) return paintMic('idle');
    paintMic('busy');
    stateLine.textContent = t('console.transcribing');
    try {
      const res = await fetch(`api/voice/transcribe?lang=${getLang()}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: r.wav });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      if (!j.text) {
        stateLine.textContent = t('console.tap.talk');
        return paintMic('idle');
      }
      await ask(j.text, true);
    } catch (e) {
      paintMic('idle');
      stateLine.textContent = e.message;
    }
  };
  mic.addEventListener('click', async () => {
    if (rec) return stopAndSend();
    reader.stop();
    reader.unlock(); // inside the tap, so the answer may be read aloud later
    rec = new Recorder({
      maxSeconds: 20,
      onLevel: (lv, sec) => {
        mic.style.setProperty('--level', lv.toFixed(2));
        stateLine.textContent = t('console.listening', { s: Math.floor(sec) });
      },
      onMax: () => stopAndSend(),
    });
    try {
      await rec.start();
      paintMic('rec');
    } catch (e) {
      rec = null;
      paintMic('idle');
      stateLine.textContent = e.message;
    }
  });
  paintMic('idle');
  openSheet(el('div', { class: 'panel voice-panel' },
    closeBtn(),
    el('h2', { text: t('console.voice') }),
    canTalk ? mic : el('p', { class: 'lead', text: t('console.mic.off') }),
    stateLine, hint, out,
    el('div', { class: 'typed' }, typed, askBtn)));
}

// Pairing and settings ----------------------------------------------------------------

function renderSetupNeeded() {
  screen.replaceChildren(el('div', { class: 'pair' }, el('div', { class: 'panel' },
    el('h2', { text: t('auth.setup.title') }),
    el('p', { class: 'lead', text: t('auth.setup.lead') }),
    el('div', { class: 'row-btns' }, el('button', { type: 'button', class: 'pill-btn accent', onclick: () => (location.href = './'), text: t('console.archive') })))));
}

/** Not a console yet: the admin signs in here and pairs this browser. */
function renderPairing() {
  const p = me();
  const panel = el('div', { class: 'panel' }, el('h2', { text: t('console.pair.title') }), el('p', { class: 'lead', text: t('console.pair.lead') }));
  if (!p) {
    const people = state.session.people ?? [];
    panel.append(el('div', { class: 'faces' }, people.map((x) => el('button', { type: 'button', class: 'face', onclick: () => pinSheet(x, { then: render }) }, avatar(x), firstName(x.name)))));
  } else if (p.role !== 'admin') {
    panel.append(el('p', { class: 'lead', text: t('console.pair.admin') }), el('div', { class: 'row-btns' }, el('button', { type: 'button', class: 'pill-btn', onclick: signOut, text: t('console.signout') })));
  } else {
    const name = el('input', { class: 'name-in', type: 'text', maxlength: 40, value: t('console.pair.default'), 'aria-label': t('console.pair.name') });
    panel.append(
      name,
      el('div', { class: 'row-btns' },
        el('button', { type: 'button', class: 'pill-btn', onclick: signOut, text: t('console.signout') }),
        el('button', { type: 'button', class: 'pill-btn accent', text: t('console.pair.go'), onclick: async () => {
          try {
            await api('console', { method: 'POST', body: { name: name.value } });
            await loadSession();
            await render();
          } catch (e) {
            toast(e.message);
          }
        } })));
  }
  screen.replaceChildren(el('div', { class: 'pair' }, panel));
}

function settingsSheet() {
  openSheet(el('div', { class: 'panel' },
    closeBtn(),
    el('h2', { text: `${t('console.settings')} · ${state.session.console?.name ?? ''}` }),
    el('p', { class: 'lead', text: t('console.unpair.lead') }),
    el('div', { class: 'row-btns' }, el('button', { type: 'button', class: 'pill-btn danger', text: t('console.unpair'), onclick: async () => {
      try {
        await api('console', { method: 'DELETE' });
        closeSheet();
        await loadSession();
        await render();
      } catch (e) {
        toast(e.message);
      }
    } }))));
}

// Boot ---------------------------------------------------------------------------------

(async () => {
  setLang(detectLang({ stored: storedLang(), browser: navigator.language }));
  applyTheme();
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, touched, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    keepAwake();
    if (sheet.hidden) loadSession().then(render).catch(() => {});
  });
  try {
    await loadSession();
  } catch {
    toast(t('console.offline'));
  }
  await render();
  let lastDay = new Date().getDate();
  setInterval(() => {
    const c = $('clock');
    if (c) c.textContent = clockText();
    applyTheme();
    idleTick();
    // a new day: new headings ("Today", "Tomorrow") and a new greeting
    if (new Date().getDate() !== lastDay && sheet.hidden) {
      lastDay = new Date().getDate();
      render();
    }
  }, 1000);
  setInterval(() => {
    if (sheet.hidden) loadSession().then(render).catch(() => toast(t('console.offline')));
  }, REFRESH_MS);
})();
