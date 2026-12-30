// The calendar page (M1), the dates in the review, and a person's phone link.
// The page's helpers come in through `ctx`, set once by app.js.

import './calendar-i18n.js';

let ctx;
/** @param {{ el, api, t, toast, fmtDate, state, personOf, colorOf, initials, render, getLang }} c */
export function setup(c) {
  ctx = c;
}

const TYPES = ['appointment', 'due', 'expiry', 'travel', 'other'];
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

function dayLabel(iso, today) {
  const { t, getLang } = ctx;
  if (iso === today) return t('cal.today');
  if (iso === addDays(today, 1)) return t('cal.tomorrow');
  const s = new Intl.DateTimeFormat(getLang(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// The calendar page ------------------------------------------------------------

let filter = '';

export async function renderCalendar() {
  const { el, api, t, state } = ctx;
  let data;
  try {
    data = await api(`calendar${filter ? `?personId=${filter}` : ''}`);
  } catch (e) {
    return el('p', { class: 'empty', text: e.message });
  }
  const me = state.session?.person ?? null;
  const chips = el('div', { class: 'cal-filter' },
    el('button', { type: 'button', class: `chip${filter ? '' : ' on'}`, text: t('cal.everyone'), onclick: () => ((filter = ''), ctx.render()) }),
    state.people.map((p) => el('button', { type: 'button', class: `chip${filter === p.id ? ' on' : ''}`, onclick: () => ((filter = p.id), ctx.render()) },
      el('span', { class: 'dot', style: { background: ctx.colorOf(p) } }), p.name.split(' ')[0])));
  const formSlot = el('div');
  const addBtn = me && el('button', { type: 'button', class: 'chip primary', text: `+ ${t('cal.add')}`, onclick: () => formSlot.replaceChildren(eventForm(null, data, () => formSlot.replaceChildren())) });
  const phones = data.phones.error ? t('cal.phonesError') : data.phones.enabled ? t('cal.phonesOn') : t('cal.phonesOff');
  const head = el('section', { class: 'card' },
    el('h2', {}, t('cal.title'), addBtn),
    chips,
    el('p', { class: 'hint' }, phones, data.phones.enabled && me ? [' ', el('a', { href: '#/me', text: t('cal.linkPhone') })] : null),
    formSlot);

  const today = data.today;
  const rows = [...data.events.map((e) => ({ ...e, kind: 'event' })), ...data.proposed.map((x) => ({ ...x, kind: 'proposed', title: x.what || x.title }))];
  const overdue = rows.filter((e) => e.kind === 'event' && (e.type === 'due' || e.type === 'expiry') && e.date < today && !e.done);
  const coming = rows.filter((e) => (e.endDate || e.date) >= today).sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')));
  const byDay = new Map();
  for (const e of coming) {
    const day = e.date < today ? today : e.date;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(e);
  }
  const sections = [];
  if (overdue.length) sections.push(el('section', { class: 'card cal-day overdue' }, el('h3', { text: t('cal.overdue') }), el('ul', { class: 'cal-list' }, overdue.map((e) => eventRow(e, data)))));
  for (const [day, list] of byDay) sections.push(el('section', { class: `card cal-day${day === today ? ' today' : ''}` }, el('h3', { text: dayLabel(day, today) }), el('ul', { class: 'cal-list' }, list.map((e) => eventRow(e, data)))));
  if (!sections.length) sections.push(el('p', { class: 'empty', text: t('cal.empty') }));
  return [head, ...sections];
}

function eventRow(e, data) {
  const { el, api, t, toast, personOf, colorOf } = ctx;
  const p = e.personId ? personOf(e.personId) : null;
  const when = e.time ? e.time : t(`cal.type.${e.type || 'other'}`);
  const tags = [];
  if (e.kind === 'proposed') tags.push(el('a', { class: 'tag proposed', href: `#/doc/${e.documentId}`, text: t('cal.proposed') }));
  else if (e.documentId) tags.push(el('a', { class: 'tag', href: `#/doc/${e.documentId}`, text: t('cal.fromDoc') }));
  if (e.source === 'phone') tags.push(el('span', { class: 'tag', text: t('cal.fromPhone') }));
  if (e.visibility && e.visibility !== 'family') tags.push(el('span', { class: 'tag', text: t(`vis.${e.visibility}`) }));
  if (e.endDate) tags.push(el('span', { class: 'tag', text: `→ ${ctx.fmtDate(e.endDate)}` }));
  const li = el('li', { class: `cal-row type-${e.type || 'other'}${e.done ? ' done' : ''}${e.kind === 'proposed' ? ' is-proposed' : ''}` },
    el('span', { class: 'when', text: when }),
    el('span', { class: 'what' }, el('span', { class: 't', text: e.title }), e.notes ? el('span', { class: 'notes', text: e.notes }) : null, tags.length ? el('span', { class: 'tags' }, tags) : null),
    p ? el('span', { class: 'av tiny', style: { background: colorOf(p) }, title: p.name, text: ctx.initials(p.name) }) : el('span'),
    e.kind === 'event' && e.canEdit ? el('span', { class: 'acts' },
      e.type === 'due' || e.type === 'expiry' ? el('button', { type: 'button', class: 'chip', text: e.done ? t('cal.undo') : t('cal.done'), onclick: async () => {
        try {
          await api(`events/${e.id}`, { method: 'PATCH', body: { done: !e.done } });
          ctx.render();
        } catch (err) {
          toast(err.message);
        }
      } }) : null,
      el('button', { type: 'button', class: 'chip', text: t('cal.edit'), onclick: () => li.replaceWith(eventForm(e, data, () => ctx.render())) }),
      el('button', { type: 'button', class: 'chip', text: t('cal.delete'), onclick: async () => {
        if (!confirm(t('cal.confirmDelete'))) return;
        try {
          await api(`events/${e.id}`, { method: 'DELETE' });
          ctx.render();
        } catch (err) {
          toast(err.message);
        }
      } })) : el('span'));
  return li;
}

/** The form for a new event, outside the calendar page (the home page). */

/** Add (e = null) or change an event. */
function eventForm(e, data, done) {
  const { el, api, t, toast, state } = ctx;
  const me = state.session?.person ?? null;
  const adult = !me || me.role !== 'child';
  const fromDoc = e?.source === 'document';
  const f = {
    title: el('input', { type: 'text', maxlength: 200, required: true, value: e?.title ?? '' }),
    date: el('input', { type: 'date', required: true, value: e?.date ?? data.today }),
    time: el('input', { type: 'time', value: e?.time ?? '' }),
    endDate: el('input', { type: 'date', value: e?.endDate ?? '' }),
    type: el('select', {}, TYPES.map((x) => el('option', { value: x, text: t(`cal.type.${x}`), selected: x === (e?.type ?? 'appointment') }))),
    person: el('select', { disabled: fromDoc || !adult }, adult ? el('option', { value: '', text: '—' }) : null, state.people.filter((p) => adult || p.id === me?.id).map((p) => el('option', { value: p.id, text: p.name, selected: p.id === (e ? e.personId : me?.id) }))),
    vis: el('select', { disabled: fromDoc }, ['family', 'adults', 'owner'].filter((v) => adult || v !== 'adults').map((v) => el('option', { value: v, text: t(`vis.${v}`), selected: v === (e?.visibility ?? 'family') }))),
    notes: el('textarea', { rows: 2, maxlength: 2000 }, e?.notes ?? ''),
  };
  const field = (key, input) => el('label', { class: 'field' }, el('span', { text: t(`cal.f.${key}`) }), input);
  const form = el('form', { class: 'cal-form', onsubmit: async (ev) => {
    ev.preventDefault();
    const body = { title: f.title.value, date: f.date.value, time: f.time.value || null, endDate: f.endDate.value || null, type: f.type.value, notes: f.notes.value || null };
    if (!fromDoc) Object.assign(body, { personId: f.person.value || null, visibility: f.vis.value });
    try {
      await api(e ? `events/${e.id}` : 'events', { method: e ? 'PATCH' : 'POST', body });
      done();
      ctx.render();
    } catch (err) {
      toast(err.message);
    }
  } },
    el('div', { class: 'meta' }, field('title', f.title), field('date', f.date), field('time', f.time), field('endDate', f.endDate), field('type', f.type), field('person', f.person), field('vis', f.vis)),
    field('notes', f.notes),
    el('div', { class: 'row-actions' }, el('button', { type: 'submit', class: 'chip primary', text: t('cal.save') }), el('button', { type: 'button', class: 'chip', text: t('cal.cancel'), onclick: done })));
  setTimeout(() => f.title.focus(), 0);
  return form;
}

// The review: which dates go into the calendar ------------------------------------------

/** Editable dates for a document under review; `form.dates` is what the confirm sends. */
export function reviewDates(d, form) {
  const { el, t } = ctx;
  const read = d.items.filter((i) => i.kind === 'date');
  form.dates = read.map((x) => ({ keep: true, what: x.what || '', date: x.date || '', time: x.time || '', type: TYPES.includes(x.type) ? x.type : 'other' }));
  if (!read.length) return null;
  const rows = form.dates.map((x) => {
    const inp = (k, attrs) => {
      const i = el('input', { ...attrs, value: x[k] });
      i.addEventListener('input', () => ((x[k] = i.value), i.classList.add('edited')));
      return i;
    };
    const keep = el('input', { type: 'checkbox', checked: true, 'aria-label': t('review.dateKeep') });
    const type = el('select', {}, TYPES.map((y) => el('option', { value: y, text: t(`cal.type.${y}`), selected: y === x.type })));
    type.addEventListener('change', () => (x.type = type.value));
    const tr = el('tr', {}, el('td', {}, keep), el('td', {}, inp('what', { type: 'text', maxlength: 200 })), el('td', {}, inp('date', { type: 'date' })), el('td', {}, inp('time', { type: 'time' })), el('td', {}, type));
    keep.addEventListener('change', () => ((x.keep = keep.checked), tr.classList.toggle('dropped', !keep.checked)));
    return tr;
  });
  return el('details', { open: true, class: 'review-dates' },
    el('summary', {}, t('review.dates'), ' ', el('span', { class: 'sub', text: `(${form.dates.length})` })),
    el('p', { class: 'hint', text: t('review.datesHint') }),
    el('table', { class: 'dates-tbl' }, el('tbody', {}, rows)));
}

/** What the confirm sends: the dates kept, as the server wants them. */
export const datesToSend = (form) => (form.dates ?? []).filter((x) => x.keep && x.date).map((x) => ({ what: x.what || null, date: x.date, time: x.time || null, type: x.type }));

/** A filed document's events, with a link to the calendar. */
export function documentEvents(d) {
  const { el, t, fmtDate } = ctx;
  if (!d.events?.length) return null;
  return el('div', {}, el('strong', {}, el('a', { href: '#/calendar', text: t('cal.inCalendar') })), ' ',
    d.events.map((e) => el('span', { class: 'pill', text: `${fmtDate(e.date)}${e.time ? ` ${e.time}` : ''}: ${e.title}` })));
}

// A person's phone ------------------------------------------------------------------

export function phonePanel(p) {
  const { el, api, t, toast, fmtDate, state } = ctx;
  const me = state.session?.person;
  if (state.session?.auth && (!me || (me.id !== p.id && me.role !== 'admin'))) return null;
  const box = el('div', { class: 'phone' }, el('h3', { text: t('phone.title') }));
  const body = el('div');
  box.append(body);
  const paint = (info, secret = null) => {
    if (!info.enabled) return body.replaceChildren(el('p', { class: 'hint', text: t('phone.off') }));
    const status = info.user
      ? el('p', { class: 'hint' }, t('phone.linked', { user: info.user, date: fmtDate(info.created) }), info.lastUsed ? ` ${t('phone.lastUsed', { date: fmtDate(info.lastUsed) })}` : '')
      : el('p', { class: 'hint', text: t('phone.none') });
    const link = el('button', { type: 'button', class: 'chip primary', text: info.user ? t('phone.renew') : t('phone.link'), onclick: async () => {
      try {
        const r = await api(`people/${p.id}/phone`, { method: 'POST' });
        paint(r, r.password);
      } catch (e) {
        toast(e.message);
      }
    } });
    const unlink = info.user ? el('button', { type: 'button', class: 'chip', text: t('phone.unlink'), onclick: async () => {
      if (!confirm(t('phone.confirmUnlink'))) return;
      try {
        paint(await api(`people/${p.id}/phone`, { method: 'DELETE' }));
      } catch (e) {
        toast(e.message);
      }
    } }) : null;
    body.replaceChildren(...[status, secret ? credentials(info, secret, p) : null, el('div', { class: 'row-actions' }, link, unlink)].filter(Boolean));
  };
  api(`people/${p.id}/phone`).then((info) => paint(info)).catch(() => box.remove());
  return box;
}

function credentials(info, secret, p) {
  const { el, t } = ctx;
  const url = `${location.origin}${info.path}`;
  const row = (label, value) => el('div', { class: 'cred' }, el('span', { text: label }), el('code', { text: value }));
  const profile = el('a', { class: 'chip', download: `familylife-${info.user}.mobileconfig`, text: t('phone.profile') });
  profile.href = URL.createObjectURL(new Blob([mobileconfig(info.user, secret, p.name)], { type: 'application/x-apple-aspen-config' }));
  return el('div', { class: 'creds' },
    el('p', { class: 'warn', text: t('phone.once') }),
    row(t('phone.server'), url),
    row(t('phone.user'), info.user),
    row(t('phone.password'), secret),
    el('p', { class: 'hint', text: t('phone.iphone') }), el('div', {}, profile),
    el('p', { class: 'hint', text: t('phone.android') }));
}

/** An Apple configuration profile with one CalDAV account (made here, in the browser: the password goes only into the file). */
function mobileconfig(user, password, name) {
  const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const uuid = () => crypto.randomUUID().toUpperCase();
  const port = location.port || (location.protocol === 'https:' ? '443' : '80');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadContent</key><array><dict>
<key>CalDAVAccountDescription</key><string>FamilyLife</string>
<key>CalDAVHostName</key><string>${x(location.hostname)}</string>
<key>CalDAVPort</key><integer>${x(port)}</integer>
<key>CalDAVPrincipalURL</key><string>/dav/${x(user)}/</string>
<key>CalDAVUseSSL</key><${location.protocol === 'https:' ? 'true' : 'false'}/>
<key>CalDAVUsername</key><string>${x(user)}</string>
<key>CalDAVPassword</key><string>${x(password)}</string>
<key>PayloadDisplayName</key><string>FamilyLife – ${x(name)}</string>
<key>PayloadIdentifier</key><string>familylife.caldav.${x(user)}</string>
<key>PayloadType</key><string>com.apple.caldav.account</string>
<key>PayloadUUID</key><string>${uuid()}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></array>
<key>PayloadDisplayName</key><string>FamilyLife – ${x(name)}</string>
<key>PayloadIdentifier</key><string>familylife.${x(user)}</string>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadUUID</key><string>${uuid()}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></plist>
`;
}


/** This person's private events still to come (visible only to them, and to the parents of a child). */
export async function privateEventsCard(person) {
  const { el, api, t } = ctx;
  let data;
  try {
    data = await api(`calendar?personId=${person.id}`);
  } catch {
    return null;
  }
  const mine = data.events.filter((e) => e.visibility === 'owner' && (e.endDate || e.date) >= data.today)
    .sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')));
  return el('section', { class: 'card' },
    el('h2', {}, t('me.events'), el('a', { class: 'chip', href: '#/calendar', text: t('upcoming.all') })),
    mine.length ? el('ul', { class: 'cal-list' }, mine.map((e) => el('li', { class: `cal-row type-${e.type || 'other'}` },
      el('span', { class: 'when', text: ctx.fmtDate(e.date, { day: 'numeric', month: 'short' }) + (e.time ? ` ${e.time}` : '') }),
      el('span', { class: 'what' }, el('span', { class: 't', text: e.title }), e.notes ? el('span', { class: 'notes', text: e.notes }) : null),
      el('span')))) : el('p', { class: 'empty', text: t('me.eventsEmpty') }));
}
