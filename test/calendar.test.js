// The calendar (M1): iCalendar in and out, time zones, events filed from
// documents with their visibility, and the phones' copies in a real Radicale
// (when one is installed; those tests are skipped otherwise): each person sees
// exactly what they may see, a phone's change or new event reaches the family,
// and a change someone may not make is undone.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { startServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { toIcs, parseEvent, zonedToUtc, utcToZoned, contentLines } from '../src/calendar/ics.js';
import { parseMultistatus } from '../src/calendar/caldav.js';
import { davUserFor, newAppPassword } from '../src/calendar/proxy.js';

const TZ = 'Europe/Zurich';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// iCalendar and time zones -----------------------------------------------------------

test('wall-clock times in the family’s zone, across summer time', () => {
  assert.equal(new Date(zonedToUtc('2027-01-19', '16:30', TZ)).toISOString(), '2027-01-19T15:30:00.000Z');
  assert.equal(new Date(zonedToUtc('2027-07-19', '16:30', TZ)).toISOString(), '2027-07-19T14:30:00.000Z');
  // the night summer time starts (28 March 2027, 02:00 -> 03:00)
  assert.equal(new Date(zonedToUtc('2027-03-28', '03:30', TZ)).toISOString(), '2027-03-28T01:30:00.000Z');
  assert.deepEqual(utcToZoned(Date.parse('2027-01-19T15:30:00Z'), TZ), { date: '2027-01-19', time: '16:30' });
  assert.deepEqual(utcToZoned(Date.parse('2027-12-31T23:30:00Z'), TZ), { date: '2028-01-01', time: '00:30' });
});

test('an event written and read back: timed, whole-day, several days', () => {
  const now = Date.parse('2026-12-28T10:00:00Z');
  const timed = toIcs({ uid: 'a@familylife', title: 'Colloquio, aula 12; docente', date: '2027-01-28', time: '17:15', type: 'appointment', notes: 'Riga 1\nRiga 2' }, { tz: TZ, now, url: 'https://casa.example/#/doc/x' });
  assert.match(timed, /DTSTART:20270128T161500Z\r\n/);
  assert.match(timed, /DTEND:20270128T171500Z\r\n/);
  assert.match(timed, /SUMMARY:Colloquio\\, aula 12\\; docente\r\n/);
  assert.match(timed, /TRIGGER:-PT1H/);
  const back = parseEvent(timed, TZ);
  assert.equal(back.title, 'Colloquio, aula 12; docente');
  assert.equal(back.date, '2027-01-28');
  assert.equal(back.time, '17:15');
  assert.equal(back.notes, 'Riga 1\nRiga 2\n\nhttps://casa.example/#/doc/x');
  assert.equal(back.type, 'appointment');

  const day = toIcs({ uid: 'b', title: 'Imposta di circolazione', date: '2027-01-31', type: 'due' }, { tz: TZ, now });
  assert.match(day, /DTSTART;VALUE=DATE:20270131\r\nDTEND;VALUE=DATE:20270201\r\n/);
  assert.equal((day.match(/BEGIN:VALARM/g) || []).length, 2, 'a deadline: the evening before and three days before');
  assert.deepEqual(pick(parseEvent(day, TZ)), { date: '2027-01-31', time: null, endDate: null, endTime: null });

  const trip = toIcs({ uid: 'c', title: 'Vacanze', date: '2027-02-13', endDate: '2027-02-20' }, { tz: TZ, now });
  assert.match(trip, /DTEND;VALUE=DATE:20270221/);
  assert.deepEqual(pick(parseEvent(trip, TZ)), { date: '2027-02-13', time: null, endDate: '2027-02-20', endTime: null });
});

test('what phones write: their own zones, floating times, folded lines', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:phone-1\r\nDTSTART;TZID=America/New_York:20270119T103000\r\nDTEND;TZID=America/New_York:20270119T113000\r\nSUMMARY:Chiamata con lo zio d’Ameri\r\n ca\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  const e = parseEvent(ics, TZ);
  assert.equal(e.title, 'Chiamata con lo zio d’America');
  assert.equal(e.time, '16:30');
  assert.equal(e.endTime, '17:30');
  const floating = parseEvent('BEGIN:VEVENT\nUID:x\nDTSTART:20270119T090000\nSUMMARY:Dentista\nEND:VEVENT', TZ);
  assert.equal(floating.time, '09:00');
  const outlook = parseEvent('BEGIN:VEVENT\nUID:y\nDTSTART;TZID="W. Europe Standard Time":20270119T090000\nSUMMARY:x\nEND:VEVENT', TZ);
  assert.equal(outlook.time, '09:00', 'a zone name the runtime does not know: the family’s');
  assert.equal(parseEvent('BEGIN:VEVENT\nSUMMARY:no uid\nEND:VEVENT', TZ), null);
  // a long title in UTF-8 is folded at 75 octets and comes back whole
  const long = 'Ä'.repeat(100);
  const out = toIcs({ uid: 'z', title: long, date: '2027-01-01' }, { tz: TZ, now: 0 });
  assert.ok(out.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  assert.equal(parseEvent(out, TZ).title, long);
  assert.equal(contentLines('A;B="x:y":v')[0].value, 'v');
});

test('a sync-collection answer: changed files with their content, removed ones', () => {
  const xml = `<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
<response><href>/dav/giulia/family/a.ics</href><propstat><prop><getetag>"e1"</getetag><C:calendar-data>BEGIN:VCALENDAR&#13;
END:VCALENDAR</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/dav/giulia/family/b.ics</href><status>HTTP/1.1 404 Not Found</status></response>
<sync-token>http://radicale.org/ns/sync/abc</sync-token></multistatus>`;
  const r = parseMultistatus(xml);
  assert.equal(r.token, 'http://radicale.org/ns/sync/abc');
  assert.deepEqual(r.changed.map((c) => [c.href, c.etag]), [['/dav/giulia/family/a.ics', '"e1"']]);
  assert.match(r.changed[0].ics, /^BEGIN:VCALENDAR\r\nEND/);
  assert.deepEqual(r.removed, ['/dav/giulia/family/b.ics']);
});

test('phone user names and app passwords', () => {
  assert.equal(davUserFor({ name: 'Adèle Ferrante' }, new Set()), 'adele');
  assert.equal(davUserFor({ name: 'Marco Bellandi' }, new Set(['marco'])), 'marco2');
  assert.match(newAppPassword(), /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
});

test('documents filed before the calendar bring their dates in once', async () => {
  const d0 = await mkdtemp(join(tmpdir(), 'familylife-migrate-'));
  const file = join(d0, 'x.db');
  let s = new Store(file);
  const d = s.createDocument({ originalName: 'x.pdf', originalType: 'application/pdf', originalBytes: 1 });
  s.updateDocument(d.id, { state: 'filed', visibility: 'family', module: 'school', title: 'Scuola' });
  s.replaceItems(d.id, 'date', [{ what: 'Colloquio', date: '2027-01-28', time: '17:15', type: 'appointment' }, { what: 'senza data', date: null }]);
  // as a database from before M1: the migration has not run yet
  s.db.prepare("DELETE FROM meta WHERE key = 'events_from_filed'").run();
  s.close();
  s = new Store(file);
  assert.deepEqual(s.listEvents().map((e) => [e.title, e.date, e.time, e.visibility, e.source]), [['Colloquio', '2027-01-28', '17:15', 'family', 'document']]);
  s.close();
  s = new Store(file);
  assert.equal(s.listEvents().length, 1, 'once');
  s.close();
  await rm(d0, { recursive: true, force: true });
});

function pick(e) {
  return { date: e.date, time: e.time, endDate: e.endDate, endTime: e.endTime };
}

// Through the API, with a real Radicale when there is one --------------------------------

const RADICALE = process.env.RADICALE_BIN || join(homedir(), '.local/bin/radicale');
const haveRadicale = existsSync(RADICALE);

let srv;
let base;
let dir;
let radicale;
const ppl = {};

function freePort() {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function client() {
  let cookie = null;
  const c = async (path, opts = {}) => {
    const headers = { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) };
    const res = await fetch(`${base}${path}`, { ...opts, headers, body: opts.body && !(opts.body instanceof Buffer) ? JSON.stringify(opts.body) : opts.body });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  c.signIn = (personId) => c('/api/session', { method: 'POST', body: { personId, pin: '1234' } });
  c.file = async (file, personId, extra = {}) => {
    const pdf = await readFile(new URL(`../corpus/pdf/${file}`, import.meta.url));
    const up = await c('/api/documents', { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': file, 'X-Person-Id': personId }, body: pdf });
    for (let i = 0; i < 100 && (await c(`/api/documents/${up.body.id}`)).body.state !== 'review'; i++) await sleep(30);
    const r = await c(`/api/documents/${up.body.id}/confirm`, { method: 'POST', body: { personId, ...extra } });
    return { id: up.body.id, ...r };
  };
  return c;
}
const marco = client(); // admin
const giulia = client(); // adult
const tommaso = client(); // child

/** A phone: CalDAV through FamilyLife's /dav with its user name and app password. */
function phone(user, password) {
  const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const dav = async (method, path, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: auth, ...(body ? { 'Content-Type': method === 'PUT' ? 'text/calendar' : 'application/xml' } : {}), ...headers }, body });
    return { status: res.status, etag: res.headers.get('etag'), text: await res.text() };
  };
  dav.list = async (coll) => {
    const r = await dav('REPORT', `/dav/${user}/${coll}/`, '<?xml version="1.0"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"/></C:filter></C:calendar-query>', { Depth: '1' });
    return parseMultistatus(r.text).changed.map((c) => ({ ...c, event: parseEvent(c.ics, TZ) }));
  };
  return dav;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'familylife-calendar-'));
  const env = { MOCK: '1', PORT: '0', DATA_DIR: dir, MOCK_READER_MS: '5', MOCK_NOISE: '0', FAMILY_TZ: TZ, CALENDAR_SYNC: '0', PUBLIC_URL: 'https://casa.example' };
  if (haveRadicale) {
    const port = await freePort();
    radicale = spawn(RADICALE, ['--server-hosts', `127.0.0.1:${port}`, '--auth-type', 'http_x_remote_user', '--rights-type', 'owner_only', '--storage-filesystem-folder', join(dir, 'radicale'), '--logging-level', 'warning'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(`http://127.0.0.1:${port}/`);
        break;
      } catch {
        await sleep(100);
      }
    }
    env.CALDAV_URL = `http://127.0.0.1:${port}`;
  }
  srv = await startServer(env, { log: () => {} });
  base = `http://127.0.0.1:${srv.port}`;
  for (const p of srv.store.listPeople()) ppl[p.name.split(' ')[0].toLowerCase()] = p.id;
  await marco.signIn(ppl.marco);
  await giulia.signIn(ppl.giulia);
  await tommaso.signIn(ppl.tommaso);
});

after(async () => {
  await srv?.close();
  radicale?.kill();
  await rm(dir, { recursive: true, force: true });
});

let school;
let carTax;
let reminder;
test('confirming a document files its dates as events, with the document’s visibility', async () => {
  school = await marco.file('tommaso-scuola-2027-01.pdf', ppl.tommaso);
  assert.equal(school.status, 200);
  assert.equal(school.body.visibility, 'family');
  assert.deepEqual(school.body.events.map((e) => [e.date, e.time, e.type]), [['2027-01-15', null, 'due'], ['2027-01-28', '17:15', 'appointment'], ['2027-02-10', null, 'other']]);
  // the car tax: the adults'; the paediatric reminder: Tommaso's own, and only two of its dates kept in the review
  carTax = await marco.file('marco-imposta-circolazione-2027.pdf', ppl.marco);
  assert.equal(carTax.body.events[0].visibility, 'adults');
  reminder = await giulia.file('tommaso-promemoria-2027-01.pdf', ppl.tommaso, { dates: [{ what: 'Richiamo', date: '2027-01-19', time: '16:30', type: 'appointment' }] });
  assert.equal(reminder.body.events.length, 1);
  assert.equal(reminder.body.events[0].visibility, 'owner');
  assert.equal(reminder.body.events[0].title, 'Richiamo');

  const cal = async (c) => (await c('/api/calendar?from=2027-01-01&to=2027-03-31')).body.events.map((e) => e.title).sort();
  assert.equal((await cal(marco)).length, 5);
  assert.equal((await cal(giulia)).length, 5, 'an adult sees the adults’ events and a child’s');
  const t = await cal(tommaso);
  assert.equal(t.length, 4, 'the child: the family’s and his own');
  assert.ok(!t.some((x) => /circolazione/i.test(x)));
});

test('events follow their document; a document deleted takes them away', async () => {
  await marco(`/api/documents/${carTax.id}`, { method: 'PATCH', body: { visibility: 'owner' } });
  const g = (await giulia('/api/calendar?from=2027-01-01&to=2027-03-31')).body.events;
  assert.ok(!g.some((e) => e.documentId === carTax.id), 'now Marco’s only');
  // an event from a document keeps the document’s visibility even if the page asks otherwise
  const ev = (await marco('/api/calendar?from=2027-01-01&to=2027-03-31')).body.events.find((e) => e.documentId === carTax.id);
  const r = await marco(`/api/events/${ev.id}`, { method: 'PATCH', body: { visibility: 'family', title: 'Bollo' } });
  assert.equal(r.body.visibility, 'owner');
  assert.equal(r.body.title, 'Bollo');
  await marco(`/api/documents/${carTax.id}`, { method: 'PATCH', body: { visibility: 'adults' } });
});

test('events added on the page: who may add, see and change them', async () => {
  const mine = await tommaso('/api/events', { method: 'POST', body: { title: 'Allenamento', date: '2027-01-20', time: '18:00', visibility: 'owner' } });
  assert.equal(mine.status, 201);
  assert.equal((await tommaso('/api/events', { method: 'POST', body: { title: 'x', date: '2027-01-20', personId: ppl.giulia } })).status, 400, 'a child adds events for himself');
  assert.equal((await giulia(`/api/events/${mine.body.id}`)).status, 200, 'a child’s private event: the parents see it');
  const fam = await giulia('/api/events', { method: 'POST', body: { title: 'Cena dai nonni', date: '2027-01-24', time: '19:30', visibility: 'family' } });
  assert.equal((await tommaso(`/api/events/${fam.body.id}`, { method: 'PATCH', body: { title: 'x' } })).status, 403, 'a child cannot change a family event');
  assert.equal((await marco(`/api/events/${fam.body.id}`, { method: 'PATCH', body: { time: '20:00' } })).body.time, '20:00');
  assert.equal((await marco('/api/events', { method: 'POST', body: { title: 'x', date: '2027-13-01' } })).status, 400);
  assert.equal((await marco('/api/events', { method: 'POST', body: { title: 'x', date: '2027-01-01', time: '25:00' } })).status, 400);
  // the console sees the family's only
  const home = await marco('/api/console/home?days=90');
  assert.ok(Array.isArray(home.body.upcoming));
});

const phones = {};
test('phones: an app password per person, shown once; only for yourself or by the admin', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  assert.equal((await giulia(`/api/people/${ppl.marco}/phone`, { method: 'POST' })).status, 403);
  for (const [who, c] of [['marco', marco], ['giulia', giulia], ['tommaso', marco]]) {
    const r = await c(`/api/people/${ppl[who]}/phone`, { method: 'POST' });
    assert.equal(r.status, 201);
    assert.equal(r.body.user, who);
    phones[who] = phone(r.body.user, r.body.password);
  }
  assert.equal((await giulia(`/api/people/${ppl.giulia}/phone`)).body.password, undefined, 'never shown again');
  await srv.calendar.pass();
});

test('each phone gets exactly the events its person may see, in the right calendar', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  const titles = async (who, coll) => (await phones[who].list(coll)).map((x) => x.event.title).sort();
  assert.deepEqual(await titles('giulia', 'family'), ['Cena dai nonni', 'Colloquio con il docente di classe', 'Iscrizione e quota per l\'uscita sulla neve', 'Uscita sulla neve']);
  assert.deepEqual(await titles('tommaso', 'family'), await titles('giulia', 'family'));
  assert.deepEqual(await titles('giulia', 'adults'), ['Bollo']);
  assert.equal((await phones.tommaso('REPORT', '/dav/tommaso/adults/', '<x/>')).status >= 400, true);
  const childColl = `p-${ppl.tommaso.slice(0, 8)}`;
  assert.deepEqual(await titles('giulia', childColl), ['Allenamento', 'Richiamo']);
  assert.deepEqual(await titles('tommaso', 'own'), ['Allenamento', 'Richiamo']);
  // the time on the phone is the family's, and the event links to its document
  const school = (await phones.giulia.list('family')).find((x) => x.event.time === '17:15');
  assert.match(school.ics, /DTSTART:20270128T161500Z/);
  assert.match(school.ics, /URL:https:\/\/casa.example\/#\/doc\//);
});

test('the proxy keeps each phone to its own calendars', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  const wrong = phone('giulia', 'aaaa-bbbb-cccc-dddd');
  assert.equal((await wrong('PROPFIND', '/dav/giulia/', null, { Depth: '0' })).status, 401);
  assert.equal((await phones.giulia('PROPFIND', '/dav/marco/own/', null, { Depth: '1' })).status, 403);
  assert.equal((await phones.giulia('DELETE', '/dav/giulia/family/')).status, 403, 'calendars are not deleted from a phone');
  assert.equal((await phones.giulia('MKCALENDAR', '/dav/giulia/nuovo/')).status, 403);
  const wk = await fetch(`${base}/.well-known/caldav`, { redirect: 'manual' });
  assert.equal(wk.status, 301);
  assert.equal((await phones.giulia('PROPFIND', '/dav/', null, { Depth: '0' })).status, 207);
});

test('a change on a phone reaches the family and the other phones', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  const copy = (await phones.giulia.list('family')).find((x) => x.event.title === 'Cena dai nonni');
  const edited = copy.ics.replace('SUMMARY:Cena dai nonni', 'SUMMARY:Cena dai nonni (portare il dolce)').replace(/DTSTART:\d+T\d+Z/, 'DTSTART:20270124T180000Z');
  assert.equal((await phones.giulia('PUT', copy.href, edited, { 'If-Match': copy.etag })).status < 300, true);
  await srv.calendar.pass();
  const ev = (await marco('/api/calendar?from=2027-01-01&to=2027-03-31')).body.events.find((e) => e.title.startsWith('Cena'));
  assert.equal(ev.title, 'Cena dai nonni (portare il dolce)');
  assert.equal(ev.time, '19:00');
  const onMarco = (await phones.marco.list('family')).find((x) => x.event.title.startsWith('Cena'));
  assert.equal(onMarco.event.title, 'Cena dai nonni (portare il dolce)');
});

test('a new event on a phone joins the family’s calendar with that calendar’s visibility', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  const ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Phone//EN\r\nBEGIN:VEVENT\r\nUID:phone-new-1\r\nDTSTAMP:20261228T120000Z\r\nDTSTART;TZID=Europe/Zurich:20270205T150000\r\nDTEND;TZID=Europe/Zurich:20270205T160000\r\nSUMMARY:Parrucchiere\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  assert.ok((await phones.giulia('PUT', '/dav/giulia/own/phone-new-1.ics', ics)).status < 300);
  const fam = ics.replace(/phone-new-1/g, 'phone-new-2').replace('Parrucchiere', 'Festa di classe').replace(/20270205/g, '20270206');
  assert.ok((await phones.tommaso('PUT', '/dav/tommaso/family/phone-new-2.ics', fam)).status < 300);
  await srv.calendar.pass();
  const g = (await giulia('/api/calendar?from=2027-02-01&to=2027-02-28')).body.events;
  assert.ok(g.some((e) => e.title === 'Parrucchiere' && e.visibility === 'owner' && e.personId === ppl.giulia && e.time === '15:00' && e.source === 'phone'));
  const m = (await marco('/api/calendar?from=2027-02-01&to=2027-02-28')).body.events;
  assert.ok(!m.some((e) => e.title === 'Parrucchiere'), 'Giulia’s own: not Marco’s');
  assert.ok(m.some((e) => e.title === 'Festa di classe' && e.visibility === 'family'));
  assert.ok((await phones.marco.list('family')).some((x) => x.event.title === 'Festa di classe'), 'and on the other phones');
});

test('a change someone may not make is undone; a deletion by someone who may is everyone’s', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  // Tommaso deletes the family dinner on his phone: it comes back
  const copy = (await phones.tommaso.list('family')).find((x) => x.event.title.startsWith('Cena'));
  assert.ok((await phones.tommaso('DELETE', copy.href)).status < 300);
  await srv.calendar.pass();
  assert.ok((await phones.tommaso.list('family')).some((x) => x.event.title.startsWith('Cena')), 'restored on his phone');
  assert.ok((await marco('/api/calendar?from=2027-01-01&to=2027-03-31')).body.events.some((e) => e.title.startsWith('Cena')));
  // Giulia deletes it on hers: gone for everyone
  const g = (await phones.giulia.list('family')).find((x) => x.event.title.startsWith('Cena'));
  assert.ok((await phones.giulia('DELETE', g.href)).status < 300);
  await srv.calendar.pass();
  assert.ok(!(await marco('/api/calendar?from=2027-01-01&to=2027-03-31')).body.events.some((e) => e.title.startsWith('Cena')));
  assert.ok(!(await phones.marco.list('family')).some((x) => x.event.title.startsWith('Cena')));
});

test('a phone access revoked: its calendars go, the others stay', { skip: !haveRadicale && 'Radicale is not installed' }, async () => {
  assert.equal((await marco(`/api/people/${ppl.tommaso}/phone`, { method: 'DELETE' })).status, 200);
  assert.equal((await phones.tommaso('PROPFIND', '/dav/tommaso/', null, { Depth: '0' })).status, 401);
  await marco(`/api/events/${(await marco('/api/calendar?from=2027-02-01&to=2027-02-28')).body.events.find((e) => e.title === 'Festa di classe').id}`, { method: 'PATCH', body: { title: 'Festa di classe!' } });
  await srv.calendar.pass();
  assert.ok((await phones.giulia.list('family')).some((x) => x.event.title === 'Festa di classe!'));
});
