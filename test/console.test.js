// The kitchen console: a shared tablet paired once by the admin. With nobody
// signed in it sees only what the whole family may see, and may only read its
// home, send a photo, ask and use voice. A person who signs in on it is signed
// out by the server after a while, whatever the page does. Through the HTTP API
// in mock mode with sign-in on.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { CONSOLE_SESSION_MS } from '../src/auth.js';

let srv;
let base;
let dir;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A browser-less client with a cookie jar (the console holds two cookies). */
function client() {
  const jar = new Map();
  const c = async (path, opts = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const headers = { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) };
    const res = await fetch(`${base}${path}`, { ...opts, headers, body: opts.body && !(opts.body instanceof Buffer) ? JSON.stringify(opts.body) : opts.body });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      if (/Max-Age=0/.test(set)) jar.delete(name);
      else jar.set(name, pair.slice(i + 1));
    }
    return { status: res.status, body: await res.json().catch(() => null), res };
  };
  c.jar = jar;
  c.signIn = (personId, pin) => c('/api/session', { method: 'POST', body: { personId, pin } });
  c.upload = async (file) => {
    const pdf = await readFile(new URL(`../corpus/pdf/${file}`, import.meta.url));
    return c('/api/documents', { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': file }, body: pdf });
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

const admin = client();
const adult = client();
const ipad = client();
const ids = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'familylife-console-'));
  srv = await startServer({ MOCK: '1', PORT: '0', DATA_DIR: dir, MOCK_READER_MS: '5', MOCK_NOISE: '0', MOCK_SEED: '0' }, { log: () => {} });
  base = `http://127.0.0.1:${srv.port}`;
  const a = await admin('/api/setup', { method: 'POST', body: { name: 'Anna Demo', pin: '2468' } });
  ids.anna = a.body.person.id;
  ids.bruno = (await admin('/api/people', { method: 'POST', body: { name: 'Bruno Demo', role: 'adult' } })).body.id;
  ids.carla = (await admin('/api/people', { method: 'POST', body: { name: 'Carla Demo', role: 'child', born: '2016-04-01' } })).body.id;
  await admin(`/api/people/${ids.bruno}/pin`, { method: 'PUT', body: { pin: '1357' } });
  await adult.signIn(ids.bruno, '1357');
  // a check-up shared with the family, a premium due that only adults see (both carry a date in mock mode)
  const shared = await admin.upload('tommaso-pediatra-2026-10-07.pdf');
  await admin.filed(shared.body.id, { personId: ids.carla, visibility: 'family' });
  ids.shared = shared.body.id;
  const adultsOnly = await admin.upload('marco-polizza-2026.pdf');
  await admin.filed(adultsOnly.body.id, { personId: ids.anna, visibility: 'adults' });
  ids.adultsOnly = adultsOnly.body.id;
});
after(async () => {
  await srv.close();
  await rm(dir, { recursive: true, force: true });
});

test('an unpaired browser sees nothing; only the admin can pair', async () => {
  assert.equal((await ipad('/api/console/home')).status, 401);
  const s = await ipad('/api/session');
  assert.equal(s.body.console, null);
  assert.equal((await adult('/api/console', { method: 'POST', body: { name: 'Kitchen' } })).status, 403, 'an adult cannot pair');
  assert.equal((await ipad('/api/console', { method: 'POST', body: { name: 'Kitchen' } })).status, 401, 'nobody signed in cannot pair');
});

test('pairing: the admin signs in on the iPad, pairs it, and is signed out there', async () => {
  assert.equal((await ipad.signIn(ids.anna, '2468')).status, 200);
  const r = await ipad('/api/console', { method: 'POST', body: { name: 'Kitchen' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.console.name, 'Kitchen');
  assert.ok(ipad.jar.has('fl_console'), 'device cookie set');
  assert.ok(!ipad.jar.has('fl_session'), 'the admin session on the iPad ended');
  const cookie = r.res.headers.getSetCookie().find((x) => x.startsWith('fl_console='));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const s = await ipad('/api/session');
  assert.deepEqual(s.body.console, { name: 'Kitchen' });
  assert.equal(s.body.person, null);
  assert.ok(s.body.people.length >= 3, 'the faces to sign in with');
});

test('the console with nobody signed in: family dates only, a count of documents to check', async () => {
  const h = await ipad('/api/console/home');
  assert.equal(h.status, 200);
  assert.equal(h.body.viewer, null);
  assert.ok(h.body.upcoming.length >= 1);
  assert.ok(h.body.upcoming.every((d) => d.documentId === ids.shared), 'only the document shared with the family');
  assert.equal(h.body.upcoming[0].type, 'appointment');
  assert.match(h.body.upcoming[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(typeof h.body.review, 'number');
  // an adult sees both dates
  const a = await adult('/api/console/home');
  const docs = new Set(a.body.upcoming.map((d) => d.documentId));
  assert.ok(docs.has(ids.shared) && docs.has(ids.adultsOnly));
});

test('the console may not read or change the archive', async () => {
  for (const [path, opts] of [
    ['/api/documents', {}],
    [`/api/documents/${ids.shared}`, {}],
    [`/api/documents/${ids.shared}`, { method: 'PATCH', body: { title: 'x' } }],
    ['/api/people', {}],
    ['/api/asks', {}],
    ['/api/consoles', {}],
    [`/api/people/${ids.carla}/analytes`, {}],
  ]) {
    assert.equal((await ipad(path, opts)).status, 401, `${opts.method ?? 'GET'} ${path}`);
  }
  assert.equal((await ipad('/api/status')).status, 200);
  // the pages themselves still load on a paired console (a reload, Safari restarting)
  for (const page of ['/console', '/console.js', '/console.css', '/']) {
    const r = await fetch(`${base}${page}`, { headers: { Cookie: [...ipad.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(r.status, 200, page);
  }
});

test('a photo from the console has no uploader and goes to the adults', async () => {
  const r = await ipad.upload('adele-ricetta-2025-07-08.pdf');
  assert.equal(r.status, 202);
  const d = srv.store.getDocument(r.body.id);
  assert.equal(d.uploadedBy, null);
  for (let i = 0; i < 100 && srv.store.getDocument(r.body.id).state === 'reading'; i++) await sleep(50);
  assert.equal((await adult(`/api/documents/${r.body.id}`)).status, 200, 'an adult sees a document with no owner yet');
  // the same file again: refused, and the console is not told which document it is
  const again = await ipad.upload('adele-ricetta-2025-07-08.pdf');
  assert.equal(again.status, 409);
  assert.equal(again.body.document, undefined);
});

test('a question from the console is answered from family documents only', async () => {
  const r = await ipad('/api/ask', { method: 'POST', body: { question: 'Quando è il prossimo controllo?' } });
  assert.equal(r.status, 200);
  for (const c of r.body.citations ?? []) assert.equal(c.id, ids.shared);
});

test('a sign-in on the console is short: the server ends it after 15 minutes', async () => {
  assert.equal((await ipad.signIn(ids.bruno, '1357')).status, 200);
  assert.equal((await ipad('/api/session')).body.person?.id, ids.bruno);
  assert.ok((await ipad('/api/console/home')).body.upcoming.some((d) => d.documentId === ids.adultsOnly), 'signed in: their own view');
  const realNow = srv.deps.now;
  srv.deps.now = () => realNow() + CONSOLE_SESSION_MS + 1000;
  try {
    const s = await ipad('/api/session');
    assert.equal(s.body.person, null, 'expired');
    assert.deepEqual(s.body.console, { name: 'Kitchen' }, 'still a console');
    // the same person elsewhere keeps an ordinary session
    assert.equal((await adult('/api/session')).body.person?.id, ids.bruno);
  } finally {
    srv.deps.now = realNow;
  }
});

test('the admin lists and unpairs consoles', async () => {
  const l = await admin('/api/consoles');
  assert.equal(l.status, 200);
  assert.equal(l.body.consoles.length, 1);
  assert.equal((await adult('/api/consoles')).status, 403);
  assert.equal((await admin(`/api/consoles/${l.body.consoles[0].id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await ipad('/api/console/home')).status, 401, 'the iPad is a plain browser again');
});

test('store: expired sessions are gone, console scope is the family only', () => {
  const s = new Store(':memory:');
  const p = s.addPerson({ name: 'X' });
  s.createSession(p.id, 'tok', null, new Date(Date.now() - 1000).toISOString());
  assert.equal(s.sessionPerson('tok'), null);
  assert.equal(s.sessionPerson('tok'), null, 'deleted, not only refused');
  s.createSession(p.id, 'tok2');
  assert.equal(s.sessionPerson('tok2').id, p.id);
  const c = s.createConsole({ name: '  Cucina  ', token: 'dev' });
  assert.equal(c.name, 'Cucina');
  assert.equal(s.consoleByToken('dev').id, c.id);
  assert.equal(s.consoleByToken('nope'), null);
  s.close();
});
