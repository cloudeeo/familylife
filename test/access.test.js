// Sign-in and who sees what (M0, SPEC section 3), through the HTTP API in mock
// mode with sign-in on: first setup, PINs and their lock, roles, the three
// visibilities, children's documents, own questions, and changes refused to
// anyone but the owner. Search is checked through the same scoped store.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { canEdit } from '../src/app.js';
import { visibilityScope } from '../src/store.js';
import { moduleOf, defaultVisibility, KINDS, MODULES } from '../src/modules.js';
import { hashPin, verifyPin, lockMs } from '../src/auth.js';

let srv;
let base;
let dir;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A browser-less client that keeps its own session cookie. */
function client() {
  let cookie = null;
  const c = async (path, opts = {}) => {
    const headers = { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) };
    const res = await fetch(`${base}${path}`, { ...opts, headers, body: opts.body && !(opts.body instanceof Buffer) ? JSON.stringify(opts.body) : opts.body });
    const set = res.headers.get('set-cookie');
    if (set) cookie = /Max-Age=0/.test(set) ? null : set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null), res };
  };
  c.signIn = async (personId, pin) => c('/api/session', { method: 'POST', body: { personId, pin } });
  c.upload = async (file, personId) => {
    const pdf = await readFile(new URL(`../corpus/pdf/${file}`, import.meta.url));
    return c('/api/documents', { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': file, ...(personId ? { 'X-Person-Id': personId } : {}) }, body: pdf });
  };
  c.filed = async (id, extra = {}) => {
    for (let i = 0; i < 100; i++) {
      const { body } = await c(`/api/documents/${id}`);
      if (body.state === 'review') break;
      await sleep(50);
    }
    return c(`/api/documents/${id}/confirm`, { method: 'POST', body: extra });
  };
  return c;
}

const anna = client(); // admin
const bruno = client(); // adult
const carla = client(); // child
const people = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'familylife-access-'));
  srv = await startServer({ MOCK: '1', PORT: '0', DATA_DIR: dir, MOCK_READER_MS: '5', MOCK_NOISE: '0', MOCK_SEED: '0' }, { log: () => {} });
  base = `http://127.0.0.1:${srv.port}`;
});
after(async () => {
  await srv.close();
  await rm(dir, { recursive: true, force: true });
});

test('modules: every kind in one module, health keeps HealthFile kinds, defaults per module', () => {
  assert.equal(new Set(KINDS).size, KINDS.length, 'no kind in two modules');
  for (const k of ['lab_report', 'letter', 'prescription', 'vaccination', 'imaging_report', 'discharge', 'invoice', 'insurance']) assert.equal(moduleOf(k), 'health');
  assert.equal(moduleOf('other'), 'family');
  assert.equal(defaultVisibility('lab_report'), 'owner');
  assert.equal(defaultVisibility('tax_payment'), 'adults');
  assert.equal(defaultVisibility('booking'), 'family');
  assert.deepEqual(Object.keys(MODULES), ['health', 'taxes', 'holidays', 'car', 'home', 'school', 'family']);
});

test('PIN hashes: salted, verified, wrong PIN refused; lock grows after five', () => {
  const h = hashPin('2468');
  assert.notEqual(h, hashPin('2468'), 'a new salt each time');
  assert.ok(verifyPin('2468', h));
  assert.ok(!verifyPin('2469', h));
  assert.ok(!verifyPin('2468', 'garbage'));
  assert.equal(lockMs(4), 0);
  assert.equal(lockMs(5), 60_000);
  assert.equal(lockMs(6), 120_000);
  assert.equal(lockMs(50), 24 * 3600_000);
});

test('before setup: nothing but the session and the setup answer', async () => {
  const s = await anna('/api/session');
  assert.equal(s.body.auth, true);
  assert.equal(s.body.setup, true);
  assert.equal(s.body.person, null);
  assert.equal((await anna('/api/status')).status, 401);
  assert.equal((await anna('/api/documents')).status, 401);
  assert.equal((await anna('/api/setup', { method: 'POST', body: { name: 'Anna', pin: '12' } })).status, 400, 'PIN too short');
});

test('setup makes the first admin and signs her in; only once', async () => {
  const r = await anna('/api/setup', { method: 'POST', body: { name: 'Anna Demo', pin: '2468' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.person.role, 'admin');
  assert.match(r.res.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  people.anna = r.body.person.id;
  assert.equal((await anna('/api/status')).status, 200);
  assert.equal((await bruno('/api/setup', { method: 'POST', body: { name: 'Intruder', pin: '1111' } })).status, 409);
});

test('the admin adds people and their PINs; others cannot add people', async () => {
  const b = await anna('/api/people', { method: 'POST', body: { name: 'Bruno Demo', role: 'adult' } });
  const c = await anna('/api/people', { method: 'POST', body: { name: 'Carla Demo', role: 'child', born: '2016-04-01' } });
  people.bruno = b.body.id;
  people.carla = c.body.id;
  assert.equal((await anna(`/api/people/${people.bruno}/pin`, { method: 'PUT', body: { pin: '1357' } })).status, 200);
  assert.equal((await anna(`/api/people/${people.carla}/pin`, { method: 'PUT', body: { pin: '8642' } })).status, 200);
  assert.equal((await bruno.signIn(people.bruno, '1357')).status, 200);
  assert.equal((await carla.signIn(people.carla, '8642')).status, 200);
  assert.equal((await bruno('/api/people', { method: 'POST', body: { name: 'X' } })).status, 403);
  assert.equal((await bruno(`/api/people/${people.carla}`, { method: 'PATCH', body: { role: 'adult' } })).status, 403);
  assert.equal((await bruno(`/api/people/${people.bruno}`, { method: 'PATCH', body: { aliases: 'papà' } })).status, 200, 'own aliases are fine');
  assert.equal((await anna(`/api/people/${people.anna}`, { method: 'PATCH', body: { role: 'adult' } })).status, 409, 'last admin stays');
  // the people list never carries PIN hashes
  const list = (await bruno('/api/people')).body.people;
  assert.ok(list.every((p) => !('pin_hash' in p) && !('pinHash' in p)));
});

test('wrong PINs lock the person out, and the right PIN waits too', async () => {
  const x = client();
  for (let i = 0; i < 4; i++) assert.equal((await x.signIn(people.carla, '0000')).status, 401);
  const fifth = await x.signIn(people.carla, '0000');
  assert.equal(fifth.status, 401);
  assert.equal(fifth.body.retryAfter, 60);
  const locked = await x.signIn(people.carla, '8642');
  assert.equal(locked.status, 429);
  assert.ok(locked.res.headers.get('retry-after'));
  srv.store.notePinResult(people.carla, true); // unlock for the next tests
});

let brunoLab;
let carlaVisit;
test('a health document is its owner’s only, until the owner shares it', async () => {
  const up = await bruno.upload('marco-lab-2025-09-05.pdf', people.bruno);
  assert.equal(up.status, 202);
  brunoLab = up.body.id;
  const filed = await bruno.filed(brunoLab);
  assert.equal(filed.status, 200);
  assert.equal(filed.body.module, 'health');
  assert.equal(filed.body.visibility, 'owner');
  // the admin and the child: as if it did not exist
  assert.equal((await anna(`/api/documents/${brunoLab}`)).status, 404);
  assert.equal((await anna(`/api/documents/${brunoLab}/original`)).status, 404);
  assert.equal((await anna(`/api/documents/${brunoLab}/trace`)).status, 404);
  assert.ok(!(await anna('/api/documents')).body.documents.some((d) => d.id === brunoLab));
  assert.deepEqual((await anna(`/api/people/${people.bruno}/analytes`)).body.analytes, []);
  assert.equal((await carla(`/api/documents/${brunoLab}`)).status, 404);
  // the same file again from Anna: refused, without naming Bruno's document
  const again = await anna.upload('marco-lab-2025-09-05.pdf');
  assert.equal(again.status, 409);
  assert.equal(again.body.document, undefined);
  // shared with the adults: Anna sees it, Carla still not
  assert.equal((await bruno(`/api/documents/${brunoLab}`, { method: 'PATCH', body: { visibility: 'adults' } })).status, 200);
  assert.equal((await anna(`/api/documents/${brunoLab}`)).status, 200);
  assert.ok((await anna(`/api/people/${people.bruno}/analytes`)).body.analytes.length > 0);
  assert.equal((await carla(`/api/documents/${brunoLab}`)).status, 404);
  // seen is not owned: Anna cannot change or delete it
  assert.equal((await anna(`/api/documents/${brunoLab}`, { method: 'PATCH', body: { title: 'x' } })).status, 403);
  assert.equal((await anna(`/api/documents/${brunoLab}`, { method: 'DELETE' })).status, 403);
  // the whole family: Carla too
  await bruno(`/api/documents/${brunoLab}`, { method: 'PATCH', body: { visibility: 'family' } });
  assert.equal((await carla(`/api/documents/${brunoLab}`)).status, 200);
  await bruno(`/api/documents/${brunoLab}`, { method: 'PATCH', body: { visibility: 'owner' } });
  assert.equal((await carla(`/api/documents/${brunoLab}`)).status, 404);
});

test('whoever uploads someone else’s document sees it only until it is confirmed', async () => {
  const up = await anna.upload('marco-cardio-2025-10.pdf', people.bruno);
  assert.equal(up.status, 202);
  const id = up.body.id;
  for (let i = 0; i < 100 && (await anna(`/api/documents/${id}`)).body.state !== 'review'; i++) await sleep(50);
  // waiting for review: the uploader sees it, may correct it, and Bruno sees it too
  assert.equal((await anna(`/api/documents/${id}`)).status, 200);
  assert.equal((await anna(`/api/documents/${id}`, { method: 'PATCH', body: { title: 'Esami' } })).status, 200);
  assert.equal((await bruno(`/api/documents/${id}`)).status, 200);
  // confirmed by the uploader: it is Bruno's, private, and leaves Anna's view
  const c = await anna(`/api/documents/${id}/confirm`, { method: 'POST', body: {} });
  assert.equal(c.status, 200);
  assert.deepEqual(c.body, { id, state: 'filed', hidden: true });
  assert.equal((await anna(`/api/documents/${id}`)).status, 404);
  assert.ok(!(await anna('/api/documents')).body.documents.some((d) => d.id === id));
  assert.equal((await anna(`/api/documents/${id}`, { method: 'PATCH', body: { visibility: 'family' } })).status, 404);
  assert.equal((await anna(`/api/documents/${id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await bruno(`/api/documents/${id}`)).body.visibility, 'owner');
  // edit rights end with filing too, even where the document stays visible
  const d = srv.store.getDocument(id);
  assert.equal(canEdit(srv.store, srv.store.getPerson(people.anna), { ...d, visibility: 'adults' }), false);
  assert.equal(canEdit(srv.store, srv.store.getPerson(people.anna), { ...d, state: 'review' }), true);
  await bruno(`/api/documents/${id}`, { method: 'DELETE' });
});

test('a child’s health document: the child and the adults see it', async () => {
  const up = await anna.upload('tommaso-pediatra-2025-10-07.pdf', people.carla);
  carlaVisit = up.body.id;
  const filed = await anna.filed(carlaVisit);
  assert.equal(filed.body.visibility, 'owner');
  assert.equal((await carla(`/api/documents/${carlaVisit}`)).status, 200);
  assert.equal((await bruno(`/api/documents/${carlaVisit}`)).status, 200);
  assert.equal((await bruno(`/api/documents/${carlaVisit}`, { method: 'PATCH', body: { title: 'Visita' } })).status, 200, 'an adult may edit a child’s document');
  assert.equal((await carla(`/api/documents/${brunoLab}`)).status, 404);
});

test('changing the kind moves the module and its default visibility, unless chosen by hand', async () => {
  const up = await anna.upload('marco-polizza-2026.pdf', people.anna);
  const id = up.body.id;
  await anna.filed(id);
  const r = await anna(`/api/documents/${id}`, { method: 'PATCH', body: { kind: 'tax_payment' } });
  assert.equal(r.body.module, 'taxes');
  assert.equal(r.body.visibility, 'adults');
  assert.equal((await bruno(`/api/documents/${id}`)).status, 200);
  assert.equal((await carla(`/api/documents/${id}`)).status, 404);
  await anna(`/api/documents/${id}`, { method: 'PATCH', body: { visibility: 'owner' } });
  const k = await anna(`/api/documents/${id}`, { method: 'PATCH', body: { kind: 'booking' } });
  assert.equal(k.body.module, 'holidays');
  assert.equal(k.body.visibility, 'owner', 'a visibility chosen by hand stays');
  assert.equal((await anna('/api/documents?module=holidays')).body.documents.length, 1);
  assert.equal((await anna('/api/documents?module=nope')).status, 400);
});

test('search goes through the asker’s view: private passages never reach Ask', async () => {
  for (let i = 0; i < 100 && !srv.store.listChunks().some((c) => c.documentId === brunoLab); i++) await sleep(20);
  const annaView = srv.store.as(srv.store.getPerson(people.anna));
  const brunoView = srv.store.as(srv.store.getPerson(people.bruno));
  const a = await srv.search.query('emoglobina colesterolo', { store: annaView, k: 50 });
  const b = await srv.search.query('emoglobina colesterolo', { store: brunoView, k: 50 });
  assert.ok(b.hits.some((h) => h.documentId === brunoLab));
  assert.ok(!a.hits.some((h) => h.documentId === brunoLab));
  // the SQL rule itself, for a child
  const s = visibilityScope({ id: people.carla, role: 'child' });
  assert.ok(!/person_id IS NULL/.test(s.sql), 'a child does not see unassigned uploads');
});

test('questions are their asker’s own', async () => {
  const q = await bruno('/api/ask', { method: 'POST', body: { question: 'Qual è la mia ultima emoglobina?', personId: people.bruno } });
  assert.equal(q.status, 200);
  assert.ok((await bruno('/api/asks')).body.asks.some((x) => x.id === q.body.askId));
  assert.ok(!(await anna('/api/asks')).body.asks.some((x) => x.id === q.body.askId));
  assert.equal((await anna(`/api/asks/${q.body.askId}`, { method: 'DELETE' })).body.removed, 0);
  assert.equal((await anna('/api/asks', { method: 'DELETE' })).body.removed, 0, 'forget all forgets only your own');
  assert.ok((await bruno('/api/asks')).body.asks.some((x) => x.id === q.body.askId));
});

test('the trace names the person who decided', async () => {
  const t = await bruno(`/api/documents/${brunoLab}/trace`);
  const filed = t.body.decisions.find((d) => d.step === 'filed');
  assert.equal(filed.who, 'Bruno Demo');
});

test('cross-site requests are refused; a new PIN ends the other sessions', async () => {
  const evil = await bruno(`/api/documents/${brunoLab}`, { method: 'PATCH', headers: { Origin: 'https://evil.example' }, body: { title: 'x' } });
  assert.equal(evil.status, 403);
  const other = client();
  await other.signIn(people.bruno, '1357');
  assert.equal((await other('/api/status')).status, 200);
  assert.equal((await bruno(`/api/people/${people.bruno}/pin`, { method: 'PUT', body: { pin: '9753', currentPin: '0000' } })).status, 403, 'current PIN required');
  assert.equal((await bruno(`/api/people/${people.bruno}/pin`, { method: 'PUT', body: { pin: '9753', currentPin: '1357' } })).status, 200);
  assert.equal((await other('/api/documents')).status, 401, 'the other device is signed out');
  assert.equal((await other('/api/status')).body.viewer.role, 'guest', 'and sees the open home');
  assert.equal((await bruno('/api/status')).status, 200, 'this device stays signed in');
  assert.equal((await bruno('/api/session', { method: 'DELETE' })).status, 200);
  assert.equal((await bruno('/api/documents')).status, 401);
});

test('the mock demo seeds its family with roles and the printed PIN', async () => {
  const d = await mkdtemp(join(tmpdir(), 'familylife-seed-'));
  const s = await startServer({ MOCK: '1', PORT: '0', DATA_DIR: d, MOCK_READER_MS: '5' }, { log: () => {} });
  try {
    const sess = await (await fetch(`http://127.0.0.1:${s.port}/api/session`)).json();
    assert.equal(sess.demoPin, '1234');
    assert.equal(sess.setup, false);
    const roles = Object.fromEntries(sess.people.map((p) => [p.name.split(' ')[0], p.role]));
    assert.deepEqual(roles, { Marco: 'admin', Giulia: 'adult', Tommaso: 'child', Adele: 'adult' });
    const r = await fetch(`http://127.0.0.1:${s.port}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ personId: sess.people[0].id, pin: '1234' }) });
    assert.equal(r.status, 200);
  } finally {
    await s.close();
    await rm(d, { recursive: true, force: true });
  }
});
