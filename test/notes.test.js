// Notes, lists and the board: who sees a note (as for events), who may change
// it (whoever wrote it, or as for events), who may tick a list (whoever sees
// it, the kitchen console too), and post-its that the whole family reads and
// that only a person, never the bare console, may write. Through the HTTP API
// in mock mode with sign-in on.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { Store } from '../src/store.js';

let srv;
let base;
let dir;

function client() {
  const jar = new Map();
  const c = async (path, opts = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const headers = { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) };
    const res = await fetch(`${base}${path}`, { ...opts, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(';');
      const i = pair.indexOf('=');
      if (/Max-Age=0/.test(set)) jar.delete(pair.slice(0, i));
      else jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  c.signIn = (personId, pin) => c('/api/session', { method: 'POST', body: { personId, pin } });
  return c;
}

const anna = client(); // admin
const bruno = client(); // adult
const carla = client(); // child
const ipad = client(); // the kitchen console, nobody signed in
const ids = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'familylife-notes-'));
  srv = await startServer({ MOCK: '1', PORT: '0', DATA_DIR: dir, MOCK_READER_MS: '5', MOCK_SEED: '0', CALENDAR_SYNC: '0' }, { log: () => {} });
  base = `http://127.0.0.1:${srv.port}`;
  ids.anna = (await anna('/api/setup', { method: 'POST', body: { name: 'Anna Demo', pin: '2468' } })).body.person.id;
  ids.bruno = (await anna('/api/people', { method: 'POST', body: { name: 'Bruno Demo', role: 'adult' } })).body.id;
  ids.carla = (await anna('/api/people', { method: 'POST', body: { name: 'Carla Demo', role: 'child', born: '2016-04-01' } })).body.id;
  await anna(`/api/people/${ids.bruno}/pin`, { method: 'PUT', body: { pin: '1357' } });
  await anna(`/api/people/${ids.carla}/pin`, { method: 'PUT', body: { pin: '9753' } });
  await bruno.signIn(ids.bruno, '1357');
  await carla.signIn(ids.carla, '9753');
  await ipad.signIn(ids.anna, '2468');
  await ipad('/api/console', { method: 'POST', body: { name: 'Kitchen' } });
});
after(async () => {
  await srv.close();
  await rm(dir, { recursive: true, force: true });
});

let shopping;
let gifts;
let diary;
test('a shopping list for the family, a list for the adults, a child’s own note', async () => {
  const r = await anna('/api/notes', { method: 'POST', body: { title: 'Spesa', items: ['latte', ' pane ', '', 'mele'] } });
  assert.equal(r.status, 201);
  shopping = r.body;
  assert.equal(shopping.visibility, 'family');
  assert.equal(shopping.personId, ids.anna);
  assert.deepEqual(shopping.items.map((x) => [x.text, x.done]), [['latte', false], ['pane', false], ['mele', false]]);
  gifts = (await bruno('/api/notes', { method: 'POST', body: { title: 'Regali di Natale', items: ['bici per Carla'], visibility: 'adults' } })).body;
  diary = (await carla('/api/notes', { method: 'POST', body: { title: 'Segreto', body: 'non si legge', visibility: 'owner' } })).body;
  assert.equal(diary.personId, ids.carla);
  assert.equal((await carla('/api/notes', { method: 'POST', body: { title: 'x', personId: ids.anna } })).status, 400, 'a child writes notes for herself');
  assert.equal((await anna('/api/notes', { method: 'POST', body: { visibility: 'family' } })).status, 400, 'empty');
  assert.equal((await anna('/api/notes', { method: 'POST', body: { title: 'x', visibility: 'everyone' } })).status, 400);

  const titles = async (c) => (await c('/api/notes')).body.notes.map((n) => n.title).sort();
  assert.deepEqual(await titles(anna), ['Regali di Natale', 'Segreto', 'Spesa'], 'the parents see a child’s own note');
  assert.deepEqual(await titles(carla), ['Segreto', 'Spesa'], 'the child does not see the adults’ list');
  assert.equal((await carla(`/api/notes/${gifts.id}`)).status, 404);
  assert.equal((await carla(`/api/notes/${gifts.id}/items`, { method: 'POST', body: { text: 'x' } })).status, 404, 'nor can she add to it');
});

test('whoever sees a list ticks it, adds to it, clears it; changing the note is its writer’s or an adult’s', async () => {
  const latte = shopping.items[0].id;
  let r = await carla(`/api/notes/${shopping.id}/items/${latte}`, { method: 'PATCH', body: { done: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.items[0].done, true);
  assert.equal(r.body.items[0].doneBy, ids.carla);
  r = await carla(`/api/notes/${shopping.id}/items`, { method: 'POST', body: { text: 'cioccolato' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.items.at(-1).text, 'cioccolato');
  assert.equal(r.body.canEdit, false, 'the child cannot rename or delete the family’s list');
  assert.equal((await carla(`/api/notes/${shopping.id}`, { method: 'PATCH', body: { title: 'x' } })).status, 403);
  assert.equal((await carla(`/api/notes/${shopping.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await bruno(`/api/notes/${shopping.id}`, { method: 'PATCH', body: { title: 'Spesa di sabato' } })).body.title, 'Spesa di sabato', 'an adult can');
  r = await anna(`/api/notes/${shopping.id}/clear`, { method: 'POST' });
  assert.deepEqual(r.body.items.map((x) => x.text), ['pane', 'mele', 'cioccolato']);
  assert.equal((await anna(`/api/notes/${shopping.id}/items/deadbeef`, { method: 'PATCH', body: { done: true } })).status, 404);
  assert.equal((await anna(`/api/notes/${shopping.id}/items`, { method: 'POST', body: { text: '  ' } })).status, 400);
  // two ticks at once: neither is lost
  const [a, b] = shopping.items.slice(1, 3).map((x) => x.id);
  await Promise.all([anna(`/api/notes/${shopping.id}/items/${a}`, { method: 'PATCH', body: { done: true } }), bruno(`/api/notes/${shopping.id}/items/${b}`, { method: 'PATCH', body: { done: true } })]);
  const now = (await anna(`/api/notes/${shopping.id}`)).body.items;
  assert.deepEqual(now.filter((x) => x.done).map((x) => x.text).sort(), ['mele', 'pane']);
});

let post;
test('the board: everyone reads it, a person writes on it, the writer or an adult takes it down', async () => {
  const r = await carla('/api/notes', { method: 'POST', body: { kind: 'post', body: 'Stasera pizza!', color: 'pink', visibility: 'owner', personId: ids.anna } });
  assert.equal(r.status, 201);
  post = r.body;
  assert.equal(post.visibility, 'family', 'a post-it is always the family’s');
  assert.equal(post.personId, null);
  assert.equal(post.createdBy, ids.carla);
  assert.equal(post.color, 'pink');
  assert.equal((await anna('/api/notes', { method: 'POST', body: { kind: 'post', body: ' ' } })).status, 400);
  const old = (await bruno('/api/notes', { method: 'POST', body: { kind: 'post', body: 'Gita', until: '2020-01-01' } })).body;
  assert.equal((await bruno('/api/notes', { method: 'POST', body: { kind: 'post', body: 'x', until: '2020-13-01' } })).status, 400);

  for (const c of [anna, bruno, carla]) {
    const board = (await c('/api/notes')).body.board;
    assert.deepEqual(board.map((n) => n.body), ['Stasera pizza!'], 'an expired post-it is off the board');
  }
  assert.equal((await carla(`/api/notes/${old.id}`, { method: 'DELETE' })).status, 403, 'not hers');
  assert.equal((await bruno(`/api/notes/${post.id}`, { method: 'PATCH', body: { body: 'Stasera pizza alle 20' } })).body.body, 'Stasera pizza alle 20', 'an adult may change it');
  assert.equal((await carla(`/api/notes/${post.id}/items`, { method: 'POST', body: { text: 'x' } })).status, 404, 'a post-it has no list');
});

test('the kitchen console: reads the board and the family’s lists, ticks them, writes nothing else', async () => {
  const home = (await ipad('/api/console/home')).body;
  assert.deepEqual(home.board.map((n) => n.body), ['Stasera pizza alle 20']);
  assert.ok(home.board.every((n) => !n.canEdit));
  assert.deepEqual(home.lists.map((n) => n.title), ['Spesa di sabato'], 'the family’s lists only');
  const notes = (await ipad('/api/notes')).body;
  assert.deepEqual(notes.notes.map((n) => n.title), ['Spesa di sabato']);
  const r = await ipad(`/api/notes/${shopping.id}/items`, { method: 'POST', body: { text: 'uova' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.items.at(-1).by, null, 'nobody signed in');
  assert.equal((await ipad(`/api/notes/${shopping.id}/clear`, { method: 'POST' })).status, 200);
  assert.equal((await ipad(`/api/notes/${gifts.id}/items`, { method: 'POST', body: { text: 'x' } })).status, 404, 'not the adults’ list');
  assert.equal((await ipad('/api/notes', { method: 'POST', body: { kind: 'post', body: 'anonimo' } })).status, 401, 'a post-it needs a person');
  assert.equal((await ipad(`/api/notes/${post.id}`, { method: 'DELETE' })).status, 401);
  assert.equal((await ipad(`/api/notes/${shopping.id}`, { method: 'PATCH', body: { title: 'x' } })).status, 401);
});

test('any browser with nobody signed in: reads what the family may see, ticks the lists, writes nothing else', async () => {
  const web = client(); // a phone of the tailnet, no session, not a console
  const status = (await web('/api/status')).body;
  assert.equal(status.viewer.role, 'guest');
  const people = (await web('/api/people')).body.people;
  assert.equal(people.length, 3);
  assert.deepEqual(Object.keys(people.find((x) => x.id === ids.carla)).sort(), ['color', 'id', 'name', 'role'], 'names and colours, not birthdays');
  const notes = (await web('/api/notes')).body;
  assert.deepEqual(notes.notes.map((n) => n.title), ['Spesa di sabato'], 'only the family’s lists');
  assert.ok(notes.board.some((n) => n.id === post.id), 'the board');
  assert.ok(notes.notes.every((n) => !n.canEdit) && notes.board.every((n) => !n.canEdit));
  const fam = (await anna('/api/events', { method: 'POST', body: { title: 'Cena dai nonni', date: '2030-01-05', visibility: 'family' } })).body;
  const adults = (await anna('/api/events', { method: 'POST', body: { title: 'Regalo per Carla', date: '2030-01-05', visibility: 'adults' } })).body;
  const cal = (await web('/api/calendar?from=2030-01-01&to=2030-01-31')).body;
  assert.deepEqual(cal.events.map((e) => e.title), ['Cena dai nonni'], 'the family’s events only');
  assert.equal(cal.events[0].canEdit, false);
  const item = notes.notes[0].items[0].id;
  let r = await web(`/api/notes/${shopping.id}/items/${item}`, { method: 'PATCH', body: { done: false } });
  assert.equal(r.status, 200, 'ticks a list');
  assert.equal(r.body.items[0].doneBy, null, 'as nobody');
  assert.equal((await web(`/api/notes/${shopping.id}/items`, { method: 'POST', body: { text: 'uova' } })).status, 201);
  assert.equal((await web(`/api/notes/${gifts.id}/items`, { method: 'POST', body: { text: 'x' } })).status, 404, 'not the adults’ list');
  for (const [path, opts] of [
    ['/api/documents', {}],
    ['/api/asks', {}],
    ['/api/console/home', {}],
    [`/api/people/${ids.carla}/analytes`, {}],
    ['/api/notes', { method: 'POST', body: { kind: 'post', body: 'anonimo' } }],
    ['/api/notes', { method: 'POST', body: { title: 'x' } }],
    [`/api/notes/${shopping.id}`, { method: 'PATCH', body: { title: 'x' } }],
    [`/api/notes/${post.id}`, { method: 'DELETE' }],
    ['/api/events', { method: 'POST', body: { title: 'x', date: '2030-01-06' } }],
    [`/api/events/${fam.id}`, { method: 'DELETE' }],
    ['/api/ask', { method: 'POST', body: { question: 'x' } }],
    ['/api/voice/speak', { method: 'POST', body: { text: 'x' } }],
    ['/api/console', { method: 'POST', body: { name: 'x' } }],
  ]) assert.equal((await web(path, opts)).status, 401, `${opts.method ?? 'GET'} ${path}`);
  await anna(`/api/events/${fam.id}`, { method: 'DELETE' });
  await anna(`/api/events/${adults.id}`, { method: 'DELETE' });
});

test('a person removed takes their own notes; the family’s stay', async () => {
  assert.equal((await anna(`/api/people/${ids.carla}`, { method: 'DELETE' })).status, 200);
  const titles = (await anna('/api/notes')).body.notes.map((n) => n.title).sort();
  assert.deepEqual(titles, ['Regali di Natale', 'Spesa di sabato']);
  assert.equal((await anna('/api/notes')).body.board.length, 1, 'her post-it stays on the board');
});

test('notes survive a restart of the store', async () => {
  const s = new Store(join(dir, 'familylife.db'));
  assert.ok(s.listNotes({ kind: 'note' }).some((n) => n.title === 'Spesa di sabato'));
  s.close();
});
