// The landing page: a greeting, the faces to sign in with (nobody signed in), a few
// big buttons, and today's events when there are any. The calendar, the board and
// the lists each open on their own page. The page's helpers come in through `ctx`.

import './space-i18n.js';

let ctx;
/** @param {{ el, svg, api, t, fmtDate, state, personOf, colorOf, initials, getLang }} c */
export function setup(c) {
  ctx = c;
}

const plural = (key, n, vars = {}) => ctx.t(n === 1 ? `${key}1` : key, { n, ...vars });

function greeting(hour) {
  return ctx.t(hour < 13 ? 'land.morning' : hour < 18 ? 'land.afternoon' : 'land.evening');
}

function longDate(iso) {
  const s = new Intl.DateTimeFormat(ctx.getLang(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Line icons, drawn here (emoji fonts are missing on some screens)
const ICONS = {
  cal: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v5M16 3v5', 'M8 14h2M14 14h2M8 17h2'],
  board: ['M12 3l5 5-3 1-3 5-3-3 5-3 1-3z', 'M9 15l-5 5'],
  lists: ['M9 6h11M9 12h11M9 18h11', 'M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2'],
  docs: ['M6 3h8l5 5v13H6z', 'M14 3v5h5', 'M9 13h7M9 17h5'],
  ask: ['M4 5h16v11H9l-5 4z', 'M8 10h8M8 13h5'],
  me: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3', 'M12 15v2'],
};
const icon = (name) => ctx.svg('svg', { viewBox: '0 0 24 24', width: 30, height: 30, 'aria-hidden': 'true' },
  ICONS[name].map((d) => ctx.svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })));

/** One big button: an icon, a word, and one line of what is behind it. */
function tile(href, name, title, sub) {
  const { el } = ctx;
  return el('a', { class: `tile c-${name}`, href },
    el('span', { class: 'tile-ic' }, icon(name)),
    el('span', { class: 'tile-t', text: title }),
    sub ? el('span', { class: 'tile-s', text: sub }) : null);
}

/**
 * @param {{ guest: boolean, notes: object|null, toReview: number }} o
 *   notes: what GET /api/notes answered (the shared part), or null
 */
export async function renderLanding({ guest, notes, toReview = 0 }) {
  const { el, api, t, state, colorOf, initials, personOf } = ctx;
  let cal = null;
  try {
    cal = await api('calendar');
  } catch {
    /* the tile still opens the calendar */
  }
  const today = cal?.today ?? notes?.today ?? new Date().toISOString().slice(0, 10);
  const me = state.session?.person ?? null;
  const first = (name) => name.split(/\s+/)[0];

  // the calendar: what is on today, or the next thing coming
  const events = (cal?.events ?? []).filter((e) => !e.done);
  const todays = events.filter((e) => e.date <= today && (e.endDate || e.date) >= today).sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
  const next = events.filter((e) => e.date > today).sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')))[0];
  const calSub = todays.length ? plural('land.calToday', todays.length)
    : next ? t('land.calNext', { what: next.title, when: ctx.fmtDate(next.date, { weekday: 'long', day: 'numeric', month: 'short' }) })
    : t('land.calNone');
  const posts = notes?.board ?? [];
  const lists = (notes?.notes ?? []).filter((n) => n.items.length);
  const open = lists.reduce((s, n) => s + n.items.filter((x) => !x.done).length, 0);
  const listSub = !lists.length ? t('land.listsNone') : lists.length === 1 ? plural('land.listOne', open, { title: lists[0].title || t('notes.untitledList') }) : plural('land.listsMany', open);

  const tiles = [
    tile('#/calendar', 'cal', t('nav.calendar'), calSub),
    tile('#/board', 'board', t('board.title'), posts.length ? plural('land.posts', posts.length) : t('land.postsNone')),
    tile('#/lists', 'lists', t('land.lists'), listSub),
  ];
  if (!guest) {
    tiles.push(
      tile('#/archive', 'docs', t('nav.archive'), toReview ? plural('land.review', toReview) : t('land.docsSub')),
      tile('#/ask', 'ask', t('land.ask'), t('land.askSub')),
      tile('#/me', 'me', t('nav.me'), t('land.meSub')));
  }

  const head = el('section', { class: 'landing-head' },
    el('h1', { text: me ? `${greeting(new Date().getHours())}, ${first(me.name)}` : greeting(new Date().getHours()) }),
    el('p', { class: 'date', text: longDate(today) }));

  // nobody signed in: the faces are the way in, big enough for a finger
  const faces = guest ? el('section', { class: 'card faces-card' },
    el('h2', { text: t('land.who') }),
    el('div', { class: 'faces' }, state.people.map((p) => el('a', { class: 'face', href: '#/signin', onclick: () => (state.signinAs = p.id) },
      el('span', { class: 'av', style: { background: colorOf(p) }, text: initials(p.name) }),
      el('span', { class: 'n', text: first(p.name) }))))) : null;

  // today's events, at most four, only when there are some
  const todayCard = todays.length ? el('section', { class: 'card today-card' },
    el('h2', { text: t('land.today') }),
    el('ul', { class: 'today-list' }, todays.slice(0, 4).map((e) => {
      const p = e.personId ? personOf(e.personId) : null;
      return el('li', {},
        el('span', { class: 'when', text: e.time || '' }),
        el('span', { class: 'what', text: e.title }),
        p ? el('span', { class: 'av tiny', style: { background: colorOf(p) }, title: p.name, text: initials(p.name) }) : el('span'));
    })),
    todays.length > 4 ? el('a', { href: '#/calendar', text: t('upcoming.all') }) : null) : null;

  return [head, faces, el('nav', { class: `tiles n${tiles.length}`, 'aria-label': t('land.sections') }, tiles), todayCard].filter(Boolean);
}
