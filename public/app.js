// FamilyLife page: hash routes, no framework. Without a session it shows what the
// whole family may see (the coming days, the board, the lists) and asks for a PIN
// for anything else; before the first setup it shows the setup. Routes:
//   #/                 the landing: a greeting, big buttons, today's events (and the faces, nobody signed in)
//   #/board, #/lists   the board of post-its; the family's notes and lists
//   #/archive          people and the family's documents
//   #/me               one's own space: account, private notes and events, health, personal documents, questions
//   #/signin           who are you? (a face and a PIN)
//   #/add              upload (camera or file)
//   #/review           documents waiting for review
//   #/ask              questions answered from the documents, with sources
//   #/doc/<id>         one document: review and edit, or read
//   #/person/<id>      one person's timeline and values
//   #/person/<id>/series/<analyte>  one value over time

import { implausible } from './plausible.js';
import { Recorder, Reader, micSupported } from './voice.js';
import { t, setLang, getLang, detectLang, storedLang, onLangChange, fmtDate, fmtNumber, UI_LANGS } from './i18n.js';
import * as calendar from './calendar.js';
import * as notes from './notes.js';
import './space-i18n.js';
import * as home from './home.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
const state = { status: null, people: [], docs: [], timer: null, ask: null, session: null, module: '' };
const KIND_COLORS = { lab_report: '#2a78d6', letter: '#1baf7a', prescription: '#eb6834', vaccination: '#8c6ad6', imaging_report: '#1aa3b3', discharge: '#d9480f', invoice: '#8c98a3', insurance: '#c29b1a', other: '#8c98a3' };
// documents outside Health take their module's colour
const MODULE_COLORS = { health: '#2a78d6', taxes: '#c29b1a', holidays: '#1aa3b3', car: '#d9480f', home: '#2b8a3e', school: '#8c6ad6', family: '#8c98a3' };
const dotColor = (d) => (d.module && d.module !== 'health' ? MODULE_COLORS[d.module] : KIND_COLORS[d.kind]) || KIND_COLORS.other;

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k === 'style' && typeof v === 'object') for (const [prop, val] of Object.entries(v)) n.style.setProperty(prop, val);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
const svg = (tag, attrs = {}, ...children) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  for (const c of children.flat(Infinity)) if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};

async function api(path, opts = {}) {
  const res = await fetch(`api/${path}`, { headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, ...opts, body: opts.body && typeof opts.body !== 'string' && !(opts.body instanceof Blob) && !(opts.body instanceof ArrayBuffer) ? JSON.stringify(opts.body) : opts.body });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'session' && state.session?.person) {
    // the session ended (signed out elsewhere, or a new PIN): back to the open home, or the console
    api('session').then(async (s) => {
      if (s.person) return;
      state.session = s;
      if (s.console) return location.replace('console');
      state.docs = [];
      await refresh();
      render();
    }).catch(() => {});
  }
  if (!res.ok) {
    const e = new Error(j.error || `HTTP ${res.status}`);
    e.status = res.status;
    e.retryAfter = j.retryAfter;
    throw e;
  }
  return j;
}

let toastTimer = null;
function toast(text) {
  document.querySelector('.toast')?.remove();
  const n = el('div', { class: 'toast', role: 'status', text });
  document.body.append(n);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => n.remove(), 2600);
}

// Theme and language ----------------------------------------------------------

const THEMES = ['auto', 'light', 'dark'];
function applyTheme(th) {
  if (th === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = th;
  $('theme').textContent = t('theme.label', { theme: t(`theme.${th}`) });
}
let theme = 'auto';
try {
  theme = THEMES.includes(localStorage.getItem('familylife-theme')) ? localStorage.getItem('familylife-theme') : 'auto';
} catch {
  /* no storage */
}
$('theme').addEventListener('click', () => {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  try {
    localStorage.setItem('familylife-theme', theme);
  } catch {
    /* no storage */
  }
  applyTheme(theme);
});
$('lang').addEventListener('change', (e) => setLang(e.target.value, { remember: true }));
onLangChange(() => {
  $('lang').value = getLang();
  applyTheme(theme);
  render();
});

// Data ------------------------------------------------------------------------

const signedOut = () => !!state.session?.auth && !state.session.person;
/** Nobody signed in, the family already set up: the open home. */
const isGuest = () => signedOut() && !state.session.setup;
/** What the open home shows; every other page asks for a PIN first. */
const GUEST_PAGES = ['home', 'calendar', 'board', 'lists'];

async function refresh() {
  if (signedOut() && !isGuest()) return;
  try {
    const [s, p, d] = await Promise.all([api('status'), api('people'), isGuest() ? { documents: [] } : api('documents')]);
    state.status = s;
    state.people = p.people;
    state.docs = d.documents;
  } catch (e) {
    state.status = { error: e.message };
  }
  paintChrome();
}

function paintChrome() {
  const s = state.status;
  const notice = $('notice');
  notice.hidden = true;
  notice.className = 'notice';
  if (s?.error) {
    notice.hidden = false;
    notice.classList.add('bad');
    notice.textContent = s.error;
  } else if (s?.mock) {
    notice.hidden = false;
    notice.textContent = t('status.mock');
  } else if (s && s.qvac !== 'up') {
    notice.hidden = false;
    notice.classList.add('bad');
    notice.textContent = t('status.qvacDown', { why: s.qvac });
  } else if (s?.models?.reader && s.models.reader.state !== 'ready') {
    notice.hidden = false;
    notice.textContent = t('status.readerDown', { model: s.models.reader.id });
  }
  $('privacy').textContent = s && !s.error ? t('status.private') : '';
  // the demo copy says so on every page, so a screenshot or a shared screen never leaves a doubt
  const demo = !!s?.demo;
  document.body.classList.toggle('demo', demo);
  document.title = demo ? 'FamilyLife · Demo' : 'FamilyLife';
  paintMe();
  let banner = $('demo-banner');
  if (demo && !banner) {
    banner = el('p', { class: 'demo-banner', id: 'demo-banner' });
    $('notice').before(banner);
  }
  if (banner) {
    banner.hidden = !demo;
    banner.textContent = demo ? t('demo.banner') : '';
  }
  const toReview = state.docs.filter((d) => d.state === 'review' || d.state === 'failed').length;
  const b = $('review-badge');
  b.hidden = !toReview;
  b.textContent = String(toReview);
}

const personOf = (id) => state.people.find((p) => p.id === id) || null;
const PERSON_COLORS = ['#2f6fed', '#d9480f', '#2b8a3e', '#862e9c', '#c92a2a', '#0b7285'];
/** A person's avatar colour; people added without one get theirs from the palette, by position. */
const colorOf = (p) => p.color || PERSON_COLORS[Math.max(0, state.people.findIndex((x) => x.id === p.id)) % PERSON_COLORS.length];
const initials = (name) => name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
const kindName = (k) => t(`kind.${k || 'other'}`);

// Routing ---------------------------------------------------------------------

function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  let m;
  if (h === '/') return { name: 'home' };
  if (h === '/add') return { name: 'add' };
  if (h === '/review') return { name: 'review' };
  if (h === '/ask') return { name: 'ask' };
  if (h === '/calendar') return { name: 'calendar' };
  if (h === '/me') return { name: 'me' };
  if (h === '/board') return { name: 'board' };
  if (h === '/lists') return { name: 'lists' };
  if (h === '/archive') return { name: 'archive' };
  if (h === '/signin') return { name: 'signin' };
  if ((m = /^\/doc\/([0-9a-f-]{36})$/.exec(h))) return { name: 'doc', id: m[1] };
  if ((m = /^\/person\/([0-9a-f-]{36})\/series\/([a-z0-9_]+)$/.exec(h))) return { name: 'series', id: m[1], analyte: m[2] };
  if ((m = /^\/person\/([0-9a-f-]{36})$/.exec(h))) return { name: 'person', id: m[1] };
  return { name: 'home' };
}

const PAGES = { me: renderMe, board: renderBoard, lists: renderLists, archive: renderArchive, home: renderHome, add: renderAdd, review: renderReview, ask: renderAsk, calendar: () => calendar.renderCalendar(), doc: renderDoc, person: renderPerson, series: renderSeries };
let renderSeq = 0;
async function render() {
  const r = route();
  if (r.name === 'signin' && !signedOut()) return location.replace('#/');
  // the first setup, the sign-in page, or a page that needs a PIN
  if ((signedOut() && !isGuest()) || r.name === 'signin' || (isGuest() && !GUEST_PAGES.includes(r.name))) return showSignIn(r.name === 'signin' ? null : location.hash);
  document.body.classList.remove('signed-out');
  document.body.classList.toggle('guest', isGuest());
  for (const a of document.querySelectorAll('.tabs a')) a.toggleAttribute('aria-current', a.dataset.route === (['doc', 'person', 'series'].includes(r.name) ? 'archive' : ['board', 'lists'].includes(r.name) ? 'home' : r.name)) && a.setAttribute('aria-current', 'page');
  for (const a of document.querySelectorAll('.tabs a')) if (!a.hasAttribute('aria-current')) a.removeAttribute('aria-current');
  const seq = ++renderSeq;
  const nodes = await PAGES[r.name](r);
  if (seq !== renderSeq) return;
  view.replaceChildren(...[nodes].flat());
  window.scrollTo({ top: 0 });
}

// Home ------------------------------------------------------------------------

function docItem(d) {
  const p = personOf(d.personId);
  return el('li', {}, el('a', { class: 'item', href: `#/doc/${d.id}` },
    el('span', { class: 'dot', style: { background: dotColor(d) } }),
    el('span', { class: 't' }, d.title || kindName(d.kind), ' ', el('span', { class: 'kind-tag', text: kindName(d.kind) })),
    el('span', { class: 'r' }, d.date ? fmtDate(d.date) : t('timeline.undated')),
    el('span', { class: 'd' }, [p?.name, d.issuer].filter(Boolean).join(' · ') || t('people.unassigned'), d.state !== 'filed' ? [' ', el('span', { class: `state ${d.state}`, text: t(`timeline.state.${d.state}`) })] : null)));
}

/** Adding people is the admin's, once sign-in is on (the server refuses the others anyway). */
const canAddPeople = () => !state.session?.auth || state.session.person?.role === 'admin';

/** What the family shares: private notes are in each person's own space. */
async function sharedNotes() {
  const board = await notes.load();
  return board ? { ...board, notes: board.notes.filter((n) => n.visibility !== 'owner') } : null;
}

async function renderHome() {
  const toReview = state.docs.filter((d) => d.state === 'review' || d.state === 'failed').length;
  return home.renderLanding({ guest: isGuest(), notes: await sharedNotes(), toReview });
}

/** A page of its own for the board, or for the notes and lists: a back link, the card, a slot for its form. */
async function pageOf(section) {
  const data = await sharedNotes();
  if (!data) return el('p', { class: 'empty', text: t('common.unknown') });
  const slot = el('div', { class: 'home-slot' });
  return [el('p', { class: 'back' }, el('a', { href: '#/', text: `‹ ${t('nav.home')}` })), slot, section(data, slot)];
}
function renderBoard() {
  return pageOf((d, slot) => notes.boardSection(d, slot));
}
function renderLists() {
  return pageOf((d, slot) => notes.notesSection(d, slot, { title: t('land.lists') }));
}

/** People and the family's documents, under the welcome block (what the archive was). */
async function renderArchive() {
  const counts = Object.fromEntries(state.people.map((p) => [p.id, state.docs.filter((d) => d.personId === p.id).length]));
  const people = el('section', { class: 'card' },
    el('h2', {}, t('people.title')),
    el('div', { class: 'people' },
      state.people.map((p) => el('a', { class: 'person', href: `#/person/${p.id}` },
        el('span', { class: 'av', style: { background: colorOf(p) }, text: initials(p.name) }),
        el('span', { class: 'n', text: p.name }),
        el('span', { class: 'm' }, p.born ? fmtDate(p.born, { year: 'numeric' }) + ' · ' : '', t('people.docs', { n: counts[p.id] || 0 })))),
      canAddPeople() ? el('button', { type: 'button', class: 'person add', onclick: () => addPersonDialog() }, '+ ', t('people.add')) : null),
    !state.people.length ? el('p', { class: 'empty', text: t('people.empty') }) : null);
  // one row of chips: all documents, or one module's (only modules that have documents)
  const present = Object.keys(state.status?.modules || {}).filter((m) => state.docs.some((d) => d.module === m));
  if (state.module && !present.includes(state.module)) state.module = '';
  const shown = state.docs.filter((d) => d.visibility !== 'owner' && (!state.module || d.module === state.module));
  const chips = present.length > 1 ? el('div', { class: 'module-chips', role: 'group', 'aria-label': t('timeline.filter') },
    ['', ...present].map((m) => el('button', { type: 'button', class: `chip${state.module === m ? ' primary' : ''}`, 'aria-pressed': String(state.module === m), text: t(`module.${m || 'all'}`), onclick: () => ((state.module = m), render()) }))) : null;
  const docs = el('section', { class: 'card' },
    el('h2', {}, t('timeline.title'), el('span', { class: 'sub', text: t('people.docs', { n: shown.length }) })),
    chips,
    shown.length ? el('ul', { class: 'list' }, shown.slice(0, 60).map(docItem)) : el('p', { class: 'empty', text: t('timeline.empty') }));
  return [hero(), people, docs];
}

/** "Runs locally on QVAC: reads with qwen35-4b, searches with embgemma", with QVAC linked. */
function engineLine(models) {
  const text = t('hero.engine', { reader: models.reader.id, embedder: models.embedder?.id ?? '-' });
  const [before, ...rest] = text.split('QVAC');
  return el('p', { class: 'engine' }, before, el('a', { href: 'https://github.com/tetherto/qvac', target: '_blank', rel: 'noopener', text: 'QVAC' }), rest.join('QVAC'));
}

// The welcome block: title, what it does in one sentence, the numbers, three steps
function hero() {
  const c = state.status?.counts ?? {};
  const filed = c.documents?.filed ?? 0;
  const toReview = state.docs.filter((d) => d.state === 'review' || d.state === 'failed').length;
  const stat = (n, key) => el('div', { class: 'stat' }, el('span', { class: 'num', text: fmtNumber(n) }), el('span', { class: 'lbl', text: t(key) }));
  const step = (icon, title, text) => el('li', { class: 'step' }, el('span', { class: 'ic' }, icon), el('span', { class: 'st', text: t(title) }), el('span', { class: 'sd', text: t(text) }));
  return el('section', { class: 'hero' },
    el('div', { class: 'hero-text' },
      el('h1', { text: t('hero.title') }),
      el('p', { class: 'lead', text: t('hero.lead') }),
      // which QVAC models do the work, from the server's own status
      state.status?.models?.reader ? engineLine(state.status.models) : null,
      el('div', { class: 'hero-actions' },
        el('a', { class: 'btn', href: '#/add' }, iconCamera(), t('hero.cta')),
        toReview ? el('a', { class: 'btn ghost', href: '#/review', text: t('hero.review', { n: toReview }) }) : null),
      el('div', { class: 'stats' }, stat(filed, 'hero.stat.docs'), stat(c.people ?? state.people.length, 'hero.stat.people'), stat(c.measurements ?? 0, 'hero.stat.values'))),
    el('div', { class: 'hero-art', 'aria-hidden': 'true' }, illustration()),
    el('ol', { class: 'steps' },
      step(iconCamera(), 'hero.step1', 'hero.step1d'),
      step(iconCheck(), 'hero.step2', 'hero.step2d'),
      step(iconChart(), 'hero.step3', 'hero.step3d')));
}

const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
const iconCamera = () => svg('svg', { viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': 'true' }, svg('path', { ...stroke, d: 'M4 8h3l1.6-2.4h6.8L17 8h3v11H4z' }), svg('circle', { ...stroke, cx: 12, cy: 13.2, r: 3.4 }));
const iconCheck = () => svg('svg', { viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': 'true' }, svg('path', { ...stroke, d: 'M6 3h9l4 4v14H6z' }), svg('path', { ...stroke, d: 'M9 13.5l2.2 2.2L15.5 11' }));
const iconChart = () => svg('svg', { viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': 'true' }, svg('path', { ...stroke, d: 'M4 4v16h16' }), svg('path', { ...stroke, d: 'M7.5 15l3.5-4 3 2.5 4.5-6' }));

/** A small house holding a stack of documents, a value chart and a check: drawn here, no image files. */
function illustration() {
  const S = (tag, a, ...c) => svg(tag, a, ...c);
  return S('svg', { viewBox: '0 0 320 240', class: 'art' },
    // ground and house
    S('ellipse', { cx: 160, cy: 214, rx: 130, ry: 12, class: 'a-shadow' }),
    S('path', { d: 'M52 112 L160 34 L268 112', class: 'a-roof' }),
    S('rect', { x: 72, y: 104, width: 176, height: 108, rx: 10, class: 'a-house' }),
    // back document with a chart
    S('g', { transform: 'rotate(-8 128 150)' },
      S('rect', { x: 92, y: 96, width: 86, height: 108, rx: 7, class: 'a-paper' }),
      S('rect', { x: 104, y: 110, width: 46, height: 6, rx: 3, class: 'a-ink' }),
      S('rect', { x: 104, y: 166, width: 62, height: 14, rx: 3, class: 'a-band' }),
      S('path', { d: 'M104 186 L120 162 L136 172 L152 140 L166 150', class: 'a-line' }),
      S('circle', { cx: 152, cy: 140, r: 4, class: 'a-dot' })),
    // front document with rows and a check
    S('g', { transform: 'rotate(5 196 156)' },
      S('rect', { x: 150, y: 100, width: 92, height: 114, rx: 7, class: 'a-paper' }),
      S('rect', { x: 162, y: 114, width: 52, height: 7, rx: 3.5, class: 'a-ink strong' }),
      ...[132, 146, 160, 174].map((y, i) => S('g', {}, S('rect', { x: 162, y, width: 40, height: 5, rx: 2.5, class: 'a-ink' }), S('rect', { x: 210, y, width: i === 1 ? 20 : 16, height: 5, rx: 2.5, class: i === 1 ? 'a-flag' : 'a-ink' }))),
      S('circle', { cx: 222, cy: 196, r: 13, class: 'a-check-bg' }),
      S('path', { d: 'M215 196 l5 5 l9 -10', class: 'a-check' })),
    // a small heart above the door line
    S('path', { d: 'M160 74 c-6 -8 -18 -3 -14 6 c2 5 8 9 14 13 c6 -4 12 -8 14 -13 c4 -9 -8 -14 -14 -6 z', class: 'a-heart' }));
}

function addPersonDialog() {
  const name = el('input', { type: 'text', autocomplete: 'off', required: true });
  const born = el('input', { type: 'date' });
  const aliases = el('input', { type: 'text', autocomplete: 'off', maxlength: 120, placeholder: t('people.aliasesHint') });
  const card = el('section', { class: 'card' },
    el('h2', {}, t('people.add')),
    el('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) return;
      try {
        await api('people', { method: 'POST', body: { name: name.value.trim(), born: born.value || null, aliases: aliases.value, color: PERSON_COLORS[state.people.length % PERSON_COLORS.length] } });
        await refresh();
        render();
      } catch (err) {
        toast(err.message);
      }
    } },
      el('div', { class: 'grid-2' }, el('label', { class: 'field' }, el('span', { text: t('people.name') }), name), el('label', { class: 'field' }, el('span', { text: t('people.born') }), born)),
      el('label', { class: 'field mb' }, el('span', { text: t('people.aliases') }), aliases),
      el('div', { class: 'row-actions' }, el('button', { type: 'submit', class: 'chip primary', text: t('common.save') }), el('button', { type: 'button', class: 'chip', text: t('common.cancel'), onclick: () => render() }))));
  view.prepend(card);
  name.focus();
}

// Add -------------------------------------------------------------------------

const uploads = [];
function renderAdd() {
  const person = el('select', {}, el('option', { value: '', text: t('add.personAuto') }), state.people.map((p) => el('option', { value: p.id, text: p.name })));
  const drop = el('div', { class: 'drop' });
  const cam = el('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true, onchange: (e) => sendFiles(e.target.files, person.value) });
  const file = el('input', { type: 'file', accept: 'application/pdf,image/*', multiple: true, onchange: (e) => sendFiles(e.target.files, person.value) });
  drop.append(
    el('p', { text: t('add.hint') }),
    el('div', { class: 'big' }, el('label', {}, '📷 ', t('add.camera'), cam), el('label', { class: 'alt' }, '📄 ', t('add.file'), file)));
  drop.addEventListener('dragover', (e) => (e.preventDefault(), drop.classList.add('over')));
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    sendFiles(e.dataTransfer.files, person.value);
  });
  const list = el('ul', { class: 'uploads', id: 'uploads' });
  paintUploads(list);
  const demoNote = state.status?.demo ? el('p', { class: 'demo-note', text: t('demo.addNote') }) : null;
  return el('section', { class: 'card' }, el('h2', {}, t('add.title')), demoNote, el('label', { class: 'field mb' }, el('span', { text: t('add.person') }), person), drop, list);
}

function paintUploads(list = $('uploads')) {
  if (!list) return;
  list.replaceChildren(...uploads.slice(-8).reverse().map((u) => el('li', { class: u.error ? 'bad' : '' },
    u.phase === 'uploading' || u.phase === 'reading' ? el('span', { class: 'spin' }) : null,
    u.error ? t('add.failed', { name: u.name, why: u.error }) : u.phase === 'uploading' ? t('add.uploading') : u.phase === 'reading' ? t('add.queued', { name: u.name }) : el('a', { href: `#/doc/${u.id}` }, t('add.done', { name: u.name })))));
}

async function sendFiles(files, personId) {
  for (const f of files) {
    const u = { name: f.name, phase: 'uploading' };
    uploads.push(u);
    paintUploads();
    try {
      const res = await fetch('api/documents', { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name), ...(personId ? { 'X-Person-Id': personId } : {}) }, body: f });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      u.id = j.id;
      u.phase = 'reading';
      paintUploads();
      watch(j.id, (d) => {
        if (d.state === 'review' || d.state === 'filed') u.phase = 'done';
        if (d.state === 'failed') u.error = d.error;
        paintUploads();
        refresh();
      });
    } catch (e) {
      u.error = e.message;
      paintUploads();
    }
  }
}

/** Poll a document until it leaves `reading`. */
function watch(id, cb) {
  const tick = async () => {
    try {
      const d = await api(`documents/${id}`);
      if (d.state !== 'reading') return cb(d);
    } catch {
      /* try again */
    }
    setTimeout(tick, state.status?.mock ? 700 : 2000);
  };
  setTimeout(tick, 600);
}

// Review list -----------------------------------------------------------------

function renderReview() {
  const pending = state.docs.filter((d) => d.state !== 'filed');
  return el('section', { class: 'card' },
    el('h2', {}, t('review.title'), el('span', { class: 'sub', text: t('people.docs', { n: pending.length }) })),
    pending.length ? el('ul', { class: 'list' }, pending.map(docItem)) : el('p', { class: 'empty', text: t('review.empty') }));
}

// Document --------------------------------------------------------------------

async function renderDoc({ id }) {
  let d;
  try {
    d = await api(`documents/${id}`);
  } catch (e) {
    return el('p', { class: 'empty', text: e.status === 404 ? t('doc.notfound') : e.message });
  }
  if (d.state === 'reading') {
    watch(id, () => render());
    return el('section', { class: 'card' }, el('h2', {}, d.originalName), el('p', {}, el('span', { class: 'spin inline' }), d.pages ? t('review.readingPages', { n: d.pages }) : t('review.reading')));
  }
  if (d.state === 'failed') {
    return el('section', { class: 'card' }, el('h2', {}, d.originalName), el('p', { class: 'empty', text: t('review.failed', { why: d.error }) }),
      el('div', { class: 'row-actions' },
        el('button', { type: 'button', class: 'chip primary', text: t('review.retry'), onclick: async () => (await api(`documents/${id}/reread`, { method: 'POST' }), render()) }),
        el('a', { class: 'chip', href: `api/documents/${id}/original`, target: '_blank', rel: 'noopener', text: t('doc.original') }),
        deleteButton(d)), historyPanel(d));
  }
  return docEditor(d);
}

function deleteButton(d) {
  return el('button', { type: 'button', class: 'chip danger', text: t('common.delete'), onclick: async () => {
    if (!confirm(t('common.confirmDelete'))) return;
    if (!confirm(t('common.confirmDeleteAgain', { title: d.title || d.originalName }))) return;
    await api(`documents/${d.id}`, { method: 'DELETE' });
    await refresh();
    location.hash = '#/';
  } });
}

function docEditor(d) {
  const reviewing = d.state === 'review';
  const edited = new Set(d.editedFields || []);
  const form = { personId: d.personId, date: d.date, kind: d.kind || 'other', visibility: d.visibility || 'owner', title: d.title || '', issuer: d.issuer || '', measurements: d.measurements.map((m) => ({ ...m })) };

  const pages = el('div', { class: 'pages' }, d.pageList.map((p) => [el('img', { src: `api/documents/${d.id}/page-${p.n}.jpg`, alt: t('common.page', { n: p.n }), loading: 'lazy' }), d.pageList.length > 1 ? el('div', { class: 'pn', text: t('common.page', { n: p.n }) }) : null]));

  const field = (key, input) => {
    input.addEventListener('input', () => (form[key] = input.value || null, input.classList.add('edited')));
    return el('label', { class: 'field' }, el('span', { text: t(key === 'title' ? 'review.title.field' : `review.${key}`) }), input);
  };
  const personSel = el('select', {}, el('option', { value: '', text: t('people.unassigned') }), state.people.map((p) => el('option', { value: p.id, text: p.name, selected: p.id === d.personId })));
  // kinds grouped by module; choosing a kind of another module moves the document there
  const modules = state.status?.modules || {};
  const kindSel = el('select', {}, Object.entries(modules).map(([mod, m]) => el('optgroup', { label: t(`module.${mod}`) }, m.kinds.map((k) => el('option', { value: k, text: kindName(k), selected: k === form.kind })))));
  const visSel = el('select', {}, (state.status?.visibilities || []).map((v) => el('option', { value: v, text: t(`vis.${v}`), selected: v === form.visibility })));
  let visTouched = false;
  visSel.addEventListener('change', () => ((form.visibility = visSel.value), (visTouched = true), visSel.classList.add('edited')));
  const dateIn = el('input', { type: 'date', value: d.date || '' });
  const titleIn = el('input', { type: 'text', value: form.title, maxlength: 80 });
  const issuerIn = el('input', { type: 'text', value: form.issuer, maxlength: 160 });
  personSel.addEventListener('change', () => (form.personId = personSel.value || null));
  kindSel.addEventListener('change', () => {
    form.kind = kindSel.value;
    // until someone chooses it, the visibility follows the module of the kind (as the server does)
    if (!visTouched && !edited.has('visibility')) {
      const mod = Object.entries(modules).find(([, m]) => m.kinds.includes(form.kind));
      if (mod) visSel.value = form.visibility = mod[1].visibility;
    }
  });
  const visField = el('label', { class: 'field' }, el('span', { text: t('vis.label') }), visSel);
  const meta = el('div', { class: 'meta' }, field('person', personSel), field('kind', kindSel), visField, field('date', dateIn), field('title', titleIn), field('issuer', issuerIn));
  dateIn.addEventListener('input', () => (form.date = dateIn.value || null));

  // values table
  const tbody = el('tbody');
  // one impossible row usually means the rows of that table were read shifted: say so once, above it
  const shiftNote = el('p', { class: 'shift-note', hidden: true, role: 'status' });
  const updateShift = () => {
    const n = tbody.querySelectorAll('tr.implausible').length;
    // a row named "?" is the one the reader left without a name after moving shifted names back
    const moved = !n && [...tbody.querySelectorAll('input.name')].some((i) => i.value.trim() === '?');
    shiftNote.hidden = !n && !moved;
    shiftNote.textContent = n ? t('review.shifted', { n }) : moved ? t('review.realigned') : '';
  };
  const addRow = (m, isNew = false) => {
    const row = {
      name: el('input', { class: 'name', value: m.name || '' }), value: el('input', { value: m.value || '' }), unit: el('input', { value: m.unit || '' }), reference: el('input', { value: m.reference || '' }), flag: el('input', { class: 'flag-in', value: m.flag || '', maxlength: 2 }),
    };
    for (const [k, inp] of Object.entries(row)) inp.addEventListener('input', () => ((m[k] = inp.value || null), (m.edited = true), inp.classList.add('edited')));
    const tr = el('tr', {},
      el('td', {}, row.name, m.analyte ? el('span', { class: 'canon-tag', text: m.analyte.replace(/_/g, ' ') }) : null),
      el('td', {}, row.value), el('td', {}, row.unit), el('td', {}, row.reference), el('td', { class: 'flag' }, row.flag),
      reviewing ? el('td', {}, el('button', { type: 'button', class: 'x', 'aria-label': t('review.removeValue'), text: '×', onclick: () => (form.measurements.splice(form.measurements.indexOf(m), 1), tr.remove()) })) : null);
    if (!reviewing) for (const inp of Object.values(row)) inp.readOnly = true;
    // a value no patient has: most likely read into the wrong row
    const check = () => {
      const bad = implausible(m.analyte, row.value.value, row.unit.value, row.reference.value);
      tr.classList.toggle('implausible', bad);
      row.value.title = bad ? t('review.implausible') : '';
      updateShift();
    };
    row.value.addEventListener('input', check);
    row.unit.addEventListener('input', check);
    row.reference.addEventListener('input', check);
    row.name.addEventListener('input', updateShift);
    check();
    tbody.append(tr);
    if (isNew) row.name.focus();
  };
  form.measurements.forEach((m) => addRow(m));
  const values = el('details', { open: form.measurements.length > 0 || d.kind === 'lab_report' },
    el('summary', {}, t('review.values'), ' ', el('span', { class: 'sub', text: `(${t('common.values', { n: form.measurements.length })})` })),
    reviewing ? el('p', { class: 'hint', text: t('review.valuesHint') }) : null,
    shiftNote,
    el('div', { class: 'table-wrap' }, el('table', { class: 'vals' }, el('thead', {}, el('tr', {}, ['name', 'value', 'unit', 'ref', 'flag'].map((c) => el('th', { text: t(`review.col.${c}`) })), reviewing ? el('th') : null)), tbody)),
    reviewing ? el('div', { class: 'row-actions' }, el('button', { type: 'button', class: 'chip', text: `+ ${t('review.addValue')}`, onclick: () => { const m = { name: '', value: '', unit: '', reference: '', flag: '', edited: true }; form.measurements.push(m); addRow(m, true); } })) : null);

  const meds = d.items.filter((i) => i.kind === 'medication');
  const fups = d.items.filter((i) => i.kind === 'follow_up');
  const amount = d.items.find((i) => i.kind === 'amount');
  const dates = d.items.filter((i) => i.kind === 'date');
  const extras = [
    meds.length ? el('div', {}, el('strong', { text: t('review.medications') }), ' ', meds.map((m) => el('span', { class: 'pill', text: [m.name, m.dose, m.schedule].filter(Boolean).join(' · ') }))) : null,
    fups.length ? el('div', {}, el('strong', { text: t('review.followUps') }), ' ', fups.map((f) => el('span', { class: 'pill', text: [f.what, f.when].filter(Boolean).join(': ') }))) : null,
    amount ? el('div', {}, el('strong', { text: t('review.amount') }), ' ', el('span', { class: 'pill', text: `${fmtNumber(amount.total, { minimumFractionDigits: 2 })} ${amount.currency || ''}` })) : null,
    // under review: the dates to put in the calendar, editable; filed: the events they became
    reviewing ? calendar.reviewDates(d, form) : calendar.documentEvents(d) ?? (dates.length ? el('div', {}, el('strong', { text: t('dates.title') }), ' ', dates.map((x) => el('span', { class: 'pill', text: `${fmtDate(x.date)}${x.time ? ` ${x.time}` : ''}: ${x.what}` }))) : null),
  ];

  const save = async (confirmToo) => {
    try {
      const body = { personId: form.personId, date: form.date, kind: form.kind, title: form.title || null, issuer: form.issuer || null, measurements: form.measurements.filter((m) => m.name && m.name.trim()) };
      if (visTouched) body.visibility = form.visibility;
      if (confirmToo && form.dates) body.dates = calendar.datesToSend(form);
      const r = await api(`documents/${d.id}${confirmToo ? '/confirm' : ''}`, { method: confirmToo ? 'POST' : 'PATCH', body });
      await refresh();
      if (r?.hidden) {
        // filed for someone else, who has not shared it: it leaves this person's view
        toast(t('review.confirmedHidden'));
        location.hash = '#/review';
        return;
      }
      toast(confirmToo ? t('review.confirmed') : t('common.save'));
      render();
    } catch (e) {
      toast(e.message);
    }
  };

  const head = el('h2', {}, d.title || kindName(d.kind), el('span', { class: 'sub' }, kindName(d.kind), d.date ? ` · ${fmtDate(d.date)}` : ''));
  const info = el('p', { class: 'hint' },
    d.personHint ? t('review.personHint', { name: d.personHint }) + ' · ' : '',
    t('common.pages', { n: d.pages }),
    d.readerMs ? ' · ' + t('review.readIn', { model: d.readerModel, s: (d.readerMs / 1000).toFixed(1) }) : '',
    d.reviewedAt ? ' · ' + t('doc.filedOn', { date: fmtDate(d.reviewedAt) }) : '',
    edited.size ? ' · ' + t('review.edited', { fields: [...edited].join(', ') }) : '');
  const actions = el('div', { class: 'row-actions' },
    reviewing ? el('button', { type: 'button', class: 'chip primary', text: t('review.confirm'), onclick: () => save(true) }) : el('button', { type: 'button', class: 'chip primary', text: t('common.save'), onclick: () => save(false) }),
    el('a', { class: 'chip', href: `api/documents/${d.id}/original`, target: '_blank', rel: 'noopener', text: t('doc.original') }),
    el('button', { type: 'button', class: 'chip', text: t('doc.reread'), onclick: async () => (await api(`documents/${d.id}/reread`, { method: 'POST' }), render()) }),
    deleteButton(d));

  const right = el('div', { class: 'card' }, head, reviewing ? el('p', { class: 'hint', text: t('review.intro') }) : null, info, meta, values, ...extras.filter(Boolean),
    el('details', {}, el('summary', { text: t('review.text') }), el('pre', { class: 'text-block', text: d.text || '' })), historyPanel(d), actions);
  return el('div', { class: 'doc' }, pages, right);
}

// Decision history ------------------------------------------------------------

/** A recorded value, short: null as a dash, lists joined, a person by name, objects as key: value. */
function shortValue(v) {
  if (v == null || v === '') return '—';
  if (Array.isArray(v)) return v.length ? v.map(shortValue).join(', ') : '—';
  if (typeof v === 'object') {
    if ('name' in v && 'id' in v) return v.name;
    if (v.changed || v.removed || v.added) return [...(v.changed ?? []), ...(v.removed ?? []).map((x) => `− ${x}`), ...(v.added ?? []).map((x) => `+ ${x}`)].join(', ') || '—';
    return Object.entries(v).filter(([, x]) => x != null && x !== '' && x !== 0).map(([k, x]) => `${k}: ${shortValue(x)}`).join(' · ') || '—';
  }
  return String(v);
}

/** Who decided: a model (with the file behind its name), a rule, a person, the app. */
function whoDecided(x) {
  if (x.actor === 'model') return x.modelFile ? `${x.who} (${x.modelFile})` : x.who;
  if (x.actor === 'rule') return t('trace.rule', { name: x.who });
  if (x.actor === 'person') return x.who === 'uploader' ? t('trace.uploader') : t('trace.you');
  return t('trace.app');
}

function decisionRow(x) {
  const fmtTime = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
  const step = t(`trace.step.${x.step}`, { page: x.page ?? '' });
  const change = x.before != null || x.after != null
    ? (x.before != null && x.after != null ? `${x.field ? `${x.field}: ` : ''}${shortValue(x.before)} → ${shortValue(x.after)}` : `${x.field ? `${x.field}: ` : ''}${shortValue(x.after ?? x.before)}`)
    : null;
  const detail = x.detail ? shortValue(Object.fromEntries(Object.entries(x.detail).filter(([k]) => k !== 'attempts'))) : null;
  const attempts = x.detail?.attempts?.length > 1 ? x.detail.attempts.map((a) => `T=${a.temperature} ${a.finish ?? a.error ?? ''}`.trim()).join(' / ') : null;
  const stamp = [x.appVersion ? t('trace.versions', { v: x.appVersion }) : null, x.prompt ? `prompt ${x.prompt}` : null, x.input ? `input ${x.input}` : null, x.ms != null ? `${(x.ms / 1000).toFixed(1)} s` : null].filter(Boolean).join(' · ');
  return el('li', { class: `decision ${x.actor}` },
    el('div', {}, el('strong', { text: step }), ' · ', whoDecided(x), el('span', { class: 'when', text: ` · ${fmtTime(x.at)}` })),
    change ? el('div', { class: 'change', text: change }) : null,
    detail && detail !== '—' ? el('div', { class: 'hint', text: detail }) : null,
    attempts ? el('div', { class: 'hint', text: attempts }) : null,
    stamp ? el('div', { class: 'stamp', text: stamp }) : null);
}

/** The document's decisions and the questions that used it, loaded when opened. */
function historyPanel(d) {
  const body = el('div', {});
  const box = el('details', { class: 'history' }, el('summary', { text: t('trace.title') }), body);
  box.addEventListener('toggle', async () => {
    if (!box.open || body.childElementCount) return;
    try {
      const { decisions, asks } = await api(`documents/${d.id}/trace`);
      body.append(decisions.length ? el('ol', { class: 'decisions' }, decisions.map(decisionRow)) : el('p', { class: 'empty', text: t('trace.empty') }));
      if (asks.length) {
        body.append(el('h3', { text: t('trace.asks') }), el('ul', { class: 'decisions' }, asks.map((a) => el('li', {},
          el('div', {}, el('strong', { text: a.question })),
          el('div', { class: 'hint', text: [fmtDate(a.at), a.cited ? t('trace.cited') : t('trace.used'), t('ask.answeredBy', { who: askWho(a) })].join(' · ') })))));
      }
    } catch (e) {
      body.append(el('p', { class: 'error', text: e.message }));
    }
  });
  return box;
}

const askWho = (a) => (a.actor === 'model' ? (a.modelFile ? `${a.who} (${a.modelFile})` : a.who) : t('trace.rule', { name: a.who }));

// Ask -------------------------------------------------------------------------

/** The answer with its [1] [2] turned into links to the documents. */
function answerText(text, citations) {
  const parts = String(text).split(/\[(\d+)\]/);
  return el('p', { class: 'answer-text' }, parts.map((part, i) => {
    if (i % 2 === 0) return part;
    const c = citations.find((x) => x.n === Number(part));
    return c ? el('a', { class: 'cite', href: `#/doc/${c.id}`, title: [c.title, c.date && fmtDate(c.date)].filter(Boolean).join(' · '), text: part }) : '';
  }));
}

function answerCard(a) {
  if (a.pending) return el('section', { class: 'card answer pending' }, el('p', { class: 'q', text: a.question }), el('p', { class: 'hint', text: t('ask.thinking') }));
  if (a.error) return el('section', { class: 'card answer' }, el('p', { class: 'q', text: a.question }), el('p', { class: 'error', text: t('ask.error', { error: a.error }) }));
  const r = a.result;
  return el('section', { class: `card answer${r.advice ? ' advice' : ''}${r.found ? '' : ' notfound'}` },
    el('p', { class: 'q', text: a.question }),
    r.advice ? el('p', { class: 'tag', text: t('ask.advice') }) : null,
    r.found && r.answer ? answerText(r.answer, r.citations) : el('p', { class: 'empty', text: r.answer || t('ask.notFound') }),
    r.citations.length ? [el('h3', { text: t('ask.sources') }), el('ol', { class: 'list sources' }, r.citations.map((c) => {
      const p = personOf(c.personId);
      return el('li', {}, el('a', { class: 'item', href: `#/doc/${c.id}` },
        el('span', { class: 'num', text: c.n }),
        el('span', { class: 't' }, c.title || kindName(c.kind), ' ', el('span', { class: 'kind-tag', text: kindName(c.kind) })),
        el('span', { class: 'r' }, c.date ? fmtDate(c.date) : t('timeline.undated')),
        el('span', { class: 'd', text: [p?.name, c.issuer].filter(Boolean).join(' · ') })));
    }))] : null,
    el('div', { class: 'answer-foot' },
      voiceFor(r.lang)?.tts && (r.answer || '').trim() ? readButton(a) : null,
      el('p', { class: 'meta', text: [a.heard ? t('ask.heardIn', { s: (a.heard.ms / 1000).toFixed(1) }) : null, t('ask.time', { s: (r.ms / 1000).toFixed(1) })].filter(Boolean).join(' · ') })));
}

const voiceFor = (lang) => state.status?.voice?.[lang] ?? null;

// one reader for the page: reading a new answer stops the one before
const reader = new Reader({
  fetchAudio: (text, signal) => fetch('api/voice/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang: reader.lang }), signal }),
  onState: (st, err) => {
    reader.state = st;
    for (const b of document.querySelectorAll('.read-aloud')) paintRead(b);
    if (st === 'error') toast(err);
  },
});

function paintRead(b) {
  const on = reader.state === 'loading' || reader.state === 'playing';
  b.textContent = on ? `■ ${reader.state === 'loading' ? t('ask.reading') : t('ask.stopReading')}` : `🔊 ${t('ask.read')}`;
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function readButton(a) {
  const b = el('button', { type: 'button', class: 'chip read-aloud', onclick: () => {
    if (reader.state === 'loading' || reader.state === 'playing') return reader.stop();
    readAnswer(a);
  } });
  paintRead(b);
  return b;
}

function readAnswer(a) {
  reader.lang = a.result.lang;
  reader.read(a.result.answer);
}

function renderAsk() {
  const person = el('select', { 'aria-label': t('ask.person') }, el('option', { value: '', text: t('ask.everyone') }), state.people.map((p) => el('option', { value: p.id, text: p.name })));
  if (state.ask?.personId) person.value = state.ask.personId;
  const input = el('textarea', { rows: 2, maxlength: 400, placeholder: t('ask.placeholder'), 'aria-label': t('ask.title') });
  const out = el('div', { class: 'answers' }, state.ask ? answerCard(state.ask) : null);
  const send = el('button', { type: 'submit', class: 'btn', text: t('ask.send') });
  const go = async (question, { heard = null, speak = false } = {}) => {
    question = question.trim();
    if (!question) return;
    input.value = question;
    const a = { question, personId: person.value || null, pending: true, heard };
    state.ask = a;
    send.disabled = true;
    out.replaceChildren(answerCard(a));
    try {
      a.result = await api('ask', { method: 'POST', body: { question, personId: a.personId, lang: getLang(), voiceModel: heard?.model ?? null } });
    } catch (e) {
      a.error = e.message;
    }
    a.pending = false;
    send.disabled = false;
    if (state.ask === a) out.replaceChildren(answerCard(a));
    // a spoken question gets a spoken answer
    if (speak && a.result?.answer && voiceFor(a.result.lang)?.tts) readAnswer(a);
  };
  // the microphone: tap to talk, tap again to stop; the question is transcribed, sent, and its answer read aloud
  const mic = el('button', { type: 'button', class: 'mic', 'aria-label': t('ask.mic') });
  const micNote = el('span', { class: 'mic-note' });
  let rec = null;
  const paintMic = (mode, extra = '') => {
    mic.dataset.mode = mode;
    mic.textContent = mode === 'rec' ? '■' : '🎤';
    mic.disabled = mode === 'busy';
    mic.setAttribute('aria-label', mode === 'rec' ? t('ask.micStop') : t('ask.mic'));
    micNote.textContent = extra;
  };
  const stopAndSend = async () => {
    const r = rec?.stop();
    rec = null;
    if (!r) return paintMic('idle');
    paintMic('busy', t('ask.transcribing'));
    try {
      const res = await fetch(`api/voice/transcribe?lang=${getLang()}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: r.wav });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      paintMic('idle');
      if (!j.text) return;
      await go(j.text, { heard: { ms: j.ms, model: j.model }, speak: true });
    } catch (e) {
      paintMic('idle');
      toast(t('ask.micError', { error: e.message }));
    }
  };
  mic.addEventListener('click', async () => {
    if (rec) return stopAndSend();
    reader.stop();
    reader.unlock(); // inside the tap, so the answer may be read aloud later
    rec = new Recorder({ onLevel: (lv, sec) => {
      mic.style.setProperty('--level', lv.toFixed(2));
      micNote.textContent = t('ask.listening', { s: Math.floor(sec) });
    }, onMax: () => stopAndSend() });
    try {
      await rec.start();
      paintMic('rec', t('ask.listening', { s: 0 }));
    } catch (e) {
      rec = null;
      paintMic('idle');
      toast(t('ask.micError', { error: e.message }));
    }
  });
  paintMic('idle');
  const sttReady = !!voiceFor(getLang())?.stt;
  const micBox = sttReady ? (micSupported() ? el('div', { class: 'micbox' }, mic, micNote) : el('p', { class: 'hint', text: t('ask.micInsecure') })) : null;
  const form = el('form', { class: 'ask', onsubmit: (e) => (e.preventDefault(), go(input.value)) },
    el('div', { class: 'askline' }, input, micBox),
    el('div', { class: 'row' }, el('label', { class: 'field' }, el('span', { text: t('ask.person') }), person), send));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      go(input.value);
    }
  });
  const examples = el('p', { class: 'examples' }, el('span', { text: t('ask.examples') }), ['ask.ex1', 'ask.ex2', 'ask.ex3'].map((k) => el('button', { type: 'button', class: 'chip', text: t(k), onclick: () => go(t(k)) })));
  return [el('section', { class: 'card' }, el('h2', {}, t('ask.title')), form, examples, el('p', { class: 'hint', text: t('ask.note') }), el('p', { class: 'hint', text: t('ask.saved') })), out, askHistory()];
}

/** The saved questions, newest first, each with who answered; forget one or all. */
function askHistory() {
  const body = el('div', {});
  const box = el('details', { class: 'card history' }, el('summary', { text: t('ask.history') }), body);
  const load = async () => {
    body.replaceChildren();
    try {
      const { asks } = await api('asks?limit=100');
      if (!asks.length) return body.append(el('p', { class: 'empty', text: t('ask.historyEmpty') }));
      body.append(
        el('ul', { class: 'decisions' }, asks.map((a) => el('li', {},
          el('div', {}, el('strong', { text: a.question })),
          a.answer ? el('div', { class: 'change', text: a.answer }) : null,
          el('div', { class: 'hint' }, [fmtDate(a.at), t('ask.answeredBy', { who: askWho(a) }), a.voiceModel ? `🎤 ${a.voiceModel}` : null].filter(Boolean).join(' · '), ' ',
            a.citations.map((c) => el('a', { class: 'cite', href: `#/doc/${c.id}`, title: c.title || '', text: c.n })),
            ' ', el('button', { type: 'button', class: 'chip', text: t('ask.forget'), onclick: async () => (await api(`asks/${a.id}`, { method: 'DELETE' }), load()) })),
          el('div', { class: 'stamp', text: [a.appVersion ? t('trace.versions', { v: a.appVersion }) : null, a.prompt ? `prompt ${a.prompt}` : null, `${(a.ms / 1000).toFixed(1)} s`].filter(Boolean).join(' · ') })))),
        el('button', { type: 'button', class: 'chip danger', text: t('ask.forgetAll'), onclick: async () => {
          if (!confirm(t('ask.forgetConfirm'))) return;
          await api('asks', { method: 'DELETE' });
          load();
        } }));
    } catch (e) {
      body.append(el('p', { class: 'error', text: e.message }));
    }
  };
  box.addEventListener('toggle', () => box.open && load());
  return box;
}

// Person ----------------------------------------------------------------------

async function renderPerson({ id }) {
  const p = personOf(id);
  if (!p) return el('p', { class: 'empty', text: t('common.unknown') });
  let analytes = [];
  try {
    analytes = (await api(`people/${id}/analytes`)).analytes;
  } catch {
    /* none */
  }
  const docs = state.docs.filter((d) => d.personId === id);
  let kind = '';
  const list = el('ul', { class: 'list' });
  const paintList = () => list.replaceChildren(...docs.filter((d) => !kind || d.kind === kind).map(docItem));
  paintList();
  const filter = el('select', { 'aria-label': t('timeline.filter'), onchange: (e) => ((kind = e.target.value), paintList()) }, el('option', { value: '', text: t('timeline.allKinds') }), [...new Set(docs.map((d) => d.kind))].map((k) => el('option', { value: k, text: kindName(k) })));
  // "also called": saved when the field is left, so Ask understands "la nonna"
  const aliases = el('input', { type: 'text', value: p.aliases || '', maxlength: 120, placeholder: t('people.aliasesHint'), onchange: async (e) => {
    try {
      await api(`people/${id}`, { method: 'PATCH', body: { aliases: e.target.value } });
      await refresh();
      toast('✓');
    } catch (err) {
      toast(err.message);
    }
  } });
  const header = el('section', { class: 'card' },
    el('h2', {}, el('span', { class: 'av small', style: { background: colorOf(p) }, text: initials(p.name) }), p.name, el('span', { class: 'sub' }, p.born ? fmtDate(p.born) + ' · ' : '', t('people.docs', { n: docs.length }), p.role ? ' · ' + t(`role.${p.role}`) : '')),
    el('label', { class: 'field aliases' }, el('span', { text: t('people.aliases') }), aliases),
    accessPanel(p),
    calendar.phonePanel(p));
  const values = el('section', { class: 'card' },
    el('h2', {}, t('values.title')),
    analytes.length ? analyteGrid(id, analytes) : el('p', { class: 'empty', text: t('values.empty') }));
  const timeline = el('section', { class: 'card' }, el('h2', {}, t('timeline.title'), filter), docs.length ? list : el('p', { class: 'empty', text: t('timeline.empty') }));
  return [header, values, timeline];
}

/** One tile per value measured, with its latest reading; a tile opens its series. */
function analyteGrid(id, analytes) {
  return el('div', { class: 'analytes' }, analytes.map((a) => {
    const L = a.latest;
    return el('a', { class: 'analyte', href: `#/person/${id}/series/${a.analyte}` },
      el('span', { class: 'n', text: labelOf(a.analyte) }),
      el('span', { class: `v ${L?.flag || ''}` }, L?.value ?? '', ' ', el('small', { text: L?.unit || '' })),
      el('span', { class: 'm' }, t('values.points', { n: a.points }), ' · ', t('values.latest'), ' ', fmtDate(L?.date)));
  }));
}

// My space --------------------------------------------------------------------

/** What is one's own: the account, private notes and events, health, personal documents, the questions asked. */
async function renderMe() {
  const s = state.session?.person;
  const me = personOf(s.id) ?? s;
  const [board, analytes, events] = await Promise.all([
    notes.load(),
    api(`people/${me.id}/analytes`).then((r) => r.analytes).catch(() => []),
    calendar.privateEventsCard(me),
  ]);
  const slot = el('div', { class: 'home-slot' });
  const header = el('section', { class: 'card' },
    el('h2', {}, el('span', { class: 'av small', style: { background: colorOf(me) }, text: initials(me.name) }), t('nav.me'), el('span', { class: 'sub' }, me.name, me.role ? ' · ' + t(`role.${me.role}`) : '')),
    el('p', { class: 'hint', text: t('me.lead') }),
    el('h3', { text: t('me.account') }),
    accessPanel(me),
    calendar.phonePanel(me));
  const privateNotes = board ? notes.notesSection(board, slot, {
    notes: board.notes.filter((n) => n.visibility === 'owner' && (n.personId === me.id || (!n.personId && n.createdBy === me.id))),
    title: t('me.private'), add: t('me.privateAdd'), empty: t('me.privateEmpty'), visibility: 'owner',
  }) : null;
  const mine = state.docs.filter((d) => d.personId === me.id);
  const health = mine.filter((d) => d.module === 'health');
  const personal = mine.filter((d) => d.module !== 'health' && d.visibility === 'owner');
  const healthCard = el('section', { class: 'card' },
    el('h2', {}, t('me.health'), el('span', { class: 'sub', text: t('people.docs', { n: health.length }) })),
    analytes.length ? analyteGrid(me.id, analytes) : null,
    health.length ? el('ul', { class: 'list' }, health.map(docItem)) : el('p', { class: 'empty', text: t('me.healthEmpty') }));
  const docsCard = el('section', { class: 'card' },
    el('h2', {}, t('me.docs'), el('span', { class: 'sub', text: t('people.docs', { n: personal.length }) })),
    personal.length ? el('ul', { class: 'list' }, personal.map(docItem)) : el('p', { class: 'empty', text: t('me.docsEmpty') }));
  const jarvis = askHistory();
  jarvis.querySelector('summary').textContent = t('me.jarvis');
  return [header, slot, privateNotes, events, healthCard, docsCard, jarvis].filter(Boolean);
}

/** Role (admin only) and PIN (the person, or the admin for anyone) of one person. */
function accessPanel(p) {
  const me = state.session?.person;
  if (!state.session?.auth || !me) return null;
  const admin = me.role === 'admin';
  const self = me.id === p.id;
  if (!admin && !self) return null;
  const roleSel = admin ? el('select', { onchange: async (e) => {
    try {
      await api(`people/${p.id}`, { method: 'PATCH', body: { role: e.target.value } });
      await refresh();
      toast('✓');
    } catch (err) {
      toast(err.message);
      e.target.value = p.role;
    }
  } }, (state.status?.roles || []).map((r) => el('option', { value: r, text: t(`role.${r}`), selected: r === p.role }))) : null;
  const cur = self && p.hasPin ? el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'current-password', maxlength: 12, 'aria-label': t('auth.currentpin'), placeholder: t('auth.currentpin') }) : null;
  const next = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', maxlength: 12, 'aria-label': t('auth.newpin'), placeholder: t('auth.newpin') });
  const setPin = el('button', { type: 'button', class: 'chip', text: p.hasPin ? t('auth.changepin') : t('auth.setpin'), onclick: async () => {
    try {
      await api(`people/${p.id}/pin`, { method: 'PUT', body: { pin: next.value, ...(cur ? { currentPin: cur.value } : {}) } });
      next.value = '';
      if (cur) cur.value = '';
      await refresh();
      toast(t('auth.pinset'));
    } catch (err) {
      toast(err.message);
    }
  } });
  return el('div', { class: 'access' },
    roleSel ? el('label', { class: 'field' }, el('span', { text: t('people.role') }), roleSel) : null,
    el('div', { class: 'pin-row' }, cur, next, setPin));
}

const labelOf = (analyte) => analyte.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()).replace(/\b(hdl|ldl|tsh|psa|crp|esr|inr|ck|ldh|ggt|alp|alt|ast|mcv|mch|mchc|rbc|wbc|bmi|hba1c|egfr|ft3|ft4|bnp|pt|aptt)\b/gi, (s) => s.toUpperCase());

async function renderSeries({ id, analyte }) {
  const p = personOf(id);
  if (!p) return el('p', { class: 'empty', text: t('common.unknown') });
  const { points } = await api(`people/${id}/series/${analyte}`);
  const title = el('h2', {}, el('a', { href: `#/person/${id}`, text: '‹ ' + p.name }), ' ', labelOf(analyte), el('span', { class: 'sub', text: t('values.points', { n: points.length }) }));
  const unit = points.find((x) => x.unit)?.unit || '';
  const table = el('table', { class: 'points' }, el('tbody', {}, points.slice().reverse().map((x) => el('tr', {},
    el('td', {}, fmtDate(x.date)),
    el('td', { class: `num ${x.flag || ''}`, text: `${x.value} ${x.unit || ''}` }),
    el('td', {}, x.reference ? t('values.range', { range: x.reference }) : ''),
    el('td', {}, el('a', { href: `#/doc/${x.documentId}`, text: '→' }))))));
  return el('section', { class: 'card' }, title, points.length > 1 ? chart(points, unit) : null, table);
}

/** A line over time with the reference band, as inline SVG. */
function chart(points, unit) {
  const W = 640;
  const H = 240;
  const L = 48;
  const R = 28;
  const T = 14;
  const B = 28;
  const xs = points.map((p) => Date.parse(p.date));
  const ys = points.map((p) => p.number);
  const lows = points.map((p) => p.refLow).filter((v) => v != null);
  const highs = points.map((p) => p.refHigh).filter((v) => v != null);
  // the range includes the reference bounds, so an open range ("< 130") still shows its band
  let yMin = Math.min(...ys, ...lows, ...highs);
  let yMax = Math.max(...ys, ...lows, ...highs);
  if (yMin === yMax) {
    yMin -= 1;
    yMax += 1;
  }
  const pad = (yMax - yMin) * 0.12;
  yMin = Math.max(0, yMin - pad);
  yMax += pad;
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs) || x0 + 1;
  const X = (x) => L + ((x - x0) / (x1 - x0 || 1)) * (W - L - R);
  const Y = (y) => T + (1 - (y - yMin) / (yMax - yMin)) * (H - T - B);
  const s = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('values.chartTitle', { name: unit, n: points.length }) });
  const lo = lows.length ? Math.max(...lows) : null;
  const hi = highs.length ? Math.min(...highs) : null;
  if (lo != null || hi != null) {
    const top = Y(hi ?? yMax);
    const bottom = Y(lo ?? yMin);
    s.append(svg('rect', { class: 'band', x: L, y: top, width: W - L - R, height: Math.max(0, bottom - top) }), svg('title', {}, t('values.refBand')));
  }
  // y axis: 4 ticks
  for (let i = 0; i <= 4; i++) {
    const v = yMin + ((yMax - yMin) * i) / 4;
    s.append(svg('line', { class: 'axis', x1: L, x2: W - R, y1: Y(v), y2: Y(v), 'stroke-dasharray': i ? '2 4' : null }), svg('text', { x: L - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmtNumber(v, { maximumFractionDigits: v < 10 ? 1 : 0 })));
  }
  s.append(svg('path', { class: 'line', d: points.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(ys[i]).toFixed(1)}`).join(' ') }));
  points.forEach((p, i) => {
    s.append(svg('circle', { class: `pt${p.flag ? ' out' : ''}`, cx: X(xs[i]), cy: Y(ys[i]), r: 4 }, svg('title', {}, `${fmtDate(p.date)}: ${p.value} ${p.unit || ''}`)));
    s.append(svg('text', { class: 'lbl', x: X(xs[i]), y: Y(ys[i]) - 8, 'text-anchor': 'middle' }, p.value));
  });
  const labels = points.length <= 6 ? points : [points[0], points[Math.floor(points.length / 2)], points.at(-1)];
  labels.forEach((p, i) => s.append(svg('text', { x: X(Date.parse(p.date)), y: H - 8, 'text-anchor': i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle' }, fmtDate(p.date, { month: 'short', year: '2-digit' }))));
  if (unit) s.append(svg('text', { x: L, y: 10 }, unit));
  return s;
}

// Sign-in ---------------------------------------------------------------------

/** The signed-in person in the header, with Sign out. */
function paintMe() {
  let me = $('me');
  const p = state.session?.auth ? state.session.person : null;
  if (!p && !isGuest()) {
    me?.remove();
    return;
  }
  if (!me) {
    me = el('span', { id: 'me', class: 'me' });
    $('theme').before(me);
  }
  // nobody signed in: the way in; a person: their own space, and the way out
  if (!p) return me.replaceChildren(el('a', { class: 'chip primary', href: '#/signin', onclick: () => (state.signinAs = null), text: t('guest.signin') }));
  me.replaceChildren(
    el('a', { class: 'me-name', href: '#/me', title: t('nav.me'), text: p.name }),
    el('button', { type: 'button', class: 'chip', text: t('auth.signout'), onclick: async () => {
      await api('session', { method: 'DELETE' }).catch(() => {});
      state.session = await api('session');
      if (state.session?.console) return location.replace('console');
      state.docs = [];
      await refresh();
      if (location.hash && location.hash !== '#/') location.hash = '#/';
      else render();
    } }));
}

/**
 * Who are you? The faces and a PIN (or the first setup). `next` is the page that asked for the PIN,
 * opened once signed in; null: the home.
 */
function showSignIn(next = null) {
  // the kitchen console: with nobody signed in, its own page is the way in
  if (state.session?.console) return location.replace('console');
  document.body.classList.add('signed-out');
  document.body.classList.remove('guest');
  $('me')?.remove();
  const s = state.session || {};
  const people = s.people || [];
  const pin = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'current-password', maxlength: 12, required: true, 'aria-label': t('auth.pin'), placeholder: t('auth.pin') });
  const msg = el('p', { class: 'hint', role: 'status' });
  let chosen = people.some((p) => p.id === state.signinAs) ? state.signinAs : people.length === 1 ? people[0].id : null;
  state.signinAs = null;
  const done = async () => {
    state.session = await api('session');
    document.body.classList.remove('signed-out');
    await refresh();
    paintChrome();
    const to = next && next !== '#/signin' ? next : '#/';
    if (location.hash !== to) location.hash = to;
    else await render();
  };
  const picker = el('div', { class: 'people' }, people.map((p) => el('button', { type: 'button', class: `person${chosen === p.id ? ' chosen' : ''}`, 'aria-pressed': String(chosen === p.id), onclick: (e) => {
    chosen = p.id;
    for (const b of picker.querySelectorAll('.person')) b.classList.toggle('chosen', b === e.currentTarget), b.setAttribute('aria-pressed', String(b === e.currentTarget));
    msg.textContent = p.hasPin || s.setup ? '' : t('auth.nopin');
    pin.focus();
  } }, el('span', { class: 'av', style: { background: colorOf(p) }, text: initials(p.name) }), el('span', { class: 'n', text: p.name }))));
  const nameIn = s.setup ? el('input', { type: 'text', maxlength: 80, autocomplete: 'name', 'aria-label': t('auth.setup.name'), placeholder: t('auth.setup.name'), oninput: () => { chosen = null; for (const b of picker.querySelectorAll('.person')) b.classList.remove('chosen'); } }) : null;
  const form = el('form', { class: 'signin', onsubmit: async (e) => {
    e.preventDefault();
    try {
      if (s.setup) await api('setup', { method: 'POST', body: chosen ? { personId: chosen, pin: pin.value } : { name: nameIn.value, pin: pin.value } });
      else await api('session', { method: 'POST', body: { personId: chosen, pin: pin.value } });
      await done();
    } catch (err) {
      pin.value = '';
      msg.textContent = err.status === 429 || err.retryAfter ? t('auth.locked', { s: err.retryAfter ?? '' }) : err.status === 401 ? t('auth.wrong') : err.message;
    }
  } },
    picker, nameIn, pin, el('button', { type: 'submit', class: 'chip primary', text: s.setup ? t('auth.setup.go') : t('auth.signin') }), msg);
  view.replaceChildren(el('section', { class: 'card signin-card' },
    el('h2', { text: s.setup ? t('auth.setup.title') : t('auth.title') }),
    s.setup ? el('p', { class: 'hint', text: t('auth.setup.lead') }) : null,
    next && !s.setup ? el('p', { class: 'hint', text: t('guest.need') }) : null,
    s.demoPin ? el('p', { class: 'hint', text: t('auth.demo', { pin: s.demoPin }) }) : null,
    form,
    s.setup ? null : el('p', {}, el('a', { href: '#/', onclick: () => location.hash === '#/' && render(), text: t('guest.continue') }))));
  if (chosen) setTimeout(() => pin.focus(), 0);
}

// Boot ------------------------------------------------------------------------

(async () => {
  try {
    state.session = await api('session');
  } catch {
    state.session = null;
  }
  await refresh();
  const lang = detectLang({ stored: storedLang(), browser: navigator.language, server: state.status?.lang });
  setLang(lang);
  $('lang').value = getLang();
  applyTheme(theme);
  paintChrome();
  window.addEventListener('hashchange', () => render());
  await render();
  setInterval(async () => {
    if (signedOut()) return;
    const before = JSON.stringify(state.docs.map((d) => [d.id, d.state]));
    await refresh();
    if (JSON.stringify(state.docs.map((d) => [d.id, d.state])) !== before && ['home', 'review', 'person'].includes(route().name)) render();
  }, state.status?.pollMs || 4000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  // on the kitchen console a person's archive closes after two minutes without a touch, back to the console
  if (state.session?.console && state.session.person) {
    let last = Date.now();
    for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, () => (last = Date.now()), { passive: true });
    setInterval(async () => {
      if (Date.now() - last < 120_000) return;
      await api('session', { method: 'DELETE' }).catch(() => {});
      location.replace('console');
    }, 5000);
  }
})();
void UI_LANGS;
// the calendar module uses the page's own helpers (module bodies run before the async start above awaits)
calendar.setup({ el, api, t, toast, fmtDate, state, personOf, colorOf, initials, render, getLang });
notes.setup({ el, api, t, toast, fmtDate, state, personOf, colorOf, initials, render });
home.setup({ el, svg, api, t, fmtDate, state, personOf, colorOf, initials, getLang });
