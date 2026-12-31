// The cockpit's endpoint (GET /api/ops): the token, loopback only (not through
// tailscale serve), the cursor and the gap, events that say who did what and
// never what, and the model calls. Through the HTTP API in mock mode, plus
// the Ops class on its own.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { Ops, OPS_KINDS } from '../src/ops.js';

let srv;
let base;
let dir;
let token;

function client() {
  const jar = new Map();
  const c = async (path, opts = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const raw = Buffer.isBuffer(opts.body);
    const headers = { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) };
    const res = await fetch(`${base}${path}`, { ...opts, headers, body: opts.body ? (raw ? opts.body : JSON.stringify(opts.body)) : undefined });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return c;
}
const ops = (q = '', headers = {}) => fetch(`${base}/api/ops${q}`, { headers: { Authorization: `Bearer ${token}`, ...headers } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

const anna = client();
const ids = {};
const QUESTION = 'Quando scade la patente di Anna?';
const NOTE_TITLE = 'Lista segreta della spesa';

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'familylife-ops-'));
  srv = await startServer({ MOCK: '1', PORT: '0', DATA_DIR: dir, MOCK_READER_MS: '5', MOCK_SEED: '0', CALENDAR_SYNC: '0' }, { log: () => {} });
  base = `http://127.0.0.1:${srv.port}`;
  token = (await readFile(join(dir, 'ops-token'), 'utf8')).trim();
  ids.anna = (await anna('/api/setup', { method: 'POST', body: { name: 'Anna Demo', pin: '2468' } })).body.person.id;
});
after(async () => {
  await srv.close();
  await rm(dir, { recursive: true, force: true });
});

test('the token file is made on first start, private, and is required', async () => {
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal((await stat(join(dir, 'ops-token'))).mode & 0o777, 0o600);
  assert.equal((await fetch(`${base}/api/ops`)).status, 401);
  assert.equal((await ops('', { Authorization: 'Bearer nope' })).status, 401);
  assert.equal((await ops()).status, 200);
});

test('a request that came through tailscale serve is refused even with the token', async () => {
  assert.equal((await ops('', { 'X-Forwarded-For': '192.0.2.10' })).status, 401);
  assert.equal((await ops('', { 'Tailscale-User-Login': 'someone' })).status, 401);
});

test('who did what, how long it took, and never what', async () => {
  const start = (await ops()).body.cursor;
  const anon = client();
  await anon('/api/session', { method: 'POST', body: { personId: ids.anna, pin: '0000' } });
  await anna('/api/notes', { method: 'POST', body: { title: NOTE_TITLE, items: ['latte'] } });
  await anna('/api/events', { method: 'POST', body: { title: 'Dentista segreto', date: '2027-01-15' } });
  await anna('/api/ask', { method: 'POST', body: { question: QUESTION } });
  const pdf = await readFile(new URL('../corpus/pdf/marco-lab-2025-09-05.pdf', import.meta.url));
  const up = await anna('/api/documents', { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'marco-lab-2025-09-05.pdf' }, body: pdf });
  assert.equal(up.status, 202);
  for (let i = 0; i < 100 && (await anna(`/api/documents/${up.body.id}`)).body.state !== 'review'; i++) await new Promise((r) => setTimeout(r, 50));

  const r = (await ops(`?since=${start}`)).body;
  const kinds = r.events.map((e) => e.kind);
  for (const k of ['signin-failed', 'note', 'event', 'ask', 'upload', 'read']) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
  for (const e of r.events) assert.ok(OPS_KINDS.includes(e.kind));
  const failed = r.events.find((e) => e.kind === 'signin-failed');
  assert.equal(failed.who, 'Anna Demo');
  assert.equal(failed.ok, false);
  assert.equal(r.events.find((e) => e.kind === 'note').who, 'Anna Demo');
  const read = r.events.find((e) => e.kind === 'read');
  assert.equal(read.ok, true);
  assert.ok(read.model && Number.isFinite(read.ms));
  // nothing of what was written, asked or read
  const text = JSON.stringify(r);
  for (const secret of [QUESTION, NOTE_TITLE, 'Dentista segreto', 'latte', 'marco-lab', 'Bellandi']) assert.ok(!text.includes(secret), `"${secret}" leaked`);
  assert.equal(r.cursor, r.events.at(-1).seq);
  assert.equal(r.gap, false);
  assert.deepEqual((await ops(`?since=${r.cursor}`)).body.events, []);
});

test('model calls: per alias and purpose, with times; reading and ask are told apart', async () => {
  const r = (await ops()).body;
  const read = r.models.find((m) => m.purpose === 'read');
  assert.ok(read, JSON.stringify(r.models));
  assert.ok(read.calls >= 1 && Number.isFinite(read.p50) && Number.isFinite(read.p95));
  assert.ok(r.models.some((m) => m.purpose === 'ask' || m.purpose === 'embed'));
  // and each call is an event, so the dashboard can count any window
  const calls = r.events.filter((e) => e.kind === 'model');
  assert.ok(calls.some((e) => e.purpose === 'read' && e.model && Number.isFinite(e.ms) && e.ok));
  assert.ok(calls.every((e) => !e.who), 'a model call names no person');
});

test('the summary: named figures in three languages', async () => {
  const r = (await ops()).body;
  assert.equal(r.app, 'familylife');
  assert.equal(r.mock, true);
  const by = Object.fromEntries(r.summary.map((x) => [x.id, x]));
  assert.equal(by.documents.value, 1);
  assert.equal(by.review.value, 1);
  assert.equal(by.review.warn, true);
  assert.equal(by.people.value, 1);
  assert.equal(by.active.value, 1);
  for (const x of r.summary) assert.ok(x.label.it && x.label.fr && x.label.en);
});

test('Ops: the ring drops the oldest, a late reader is told about the gap, a restart too', () => {
  let t = 0;
  const o = new Ops({ now: () => ++t, capacity: 3 });
  for (let i = 0; i < 5; i++) o.event({ kind: 'note', who: 'X' });
  assert.deepEqual(o.since(0).events.map((e) => e.seq), [3, 4, 5]);
  assert.equal(o.since(0).gap, true);
  assert.equal(o.since(1).gap, true);
  assert.equal(o.since(2).gap, false);
  assert.equal(o.since(4).events.length, 1);
  const r = o.since(99);
  assert.equal(r.restarted, true);
  assert.equal(r.gap, true);
  assert.throws(() => o.event({ kind: 'nope' }));
  o.event({ kind: 'note', detail: 'x'.repeat(500) });
  assert.equal(o.since(5).events[0].detail.length, 80);
});

test('Ops: a streamed answer is timed to its end, a refused call counts as an error', async () => {
  let t = 0;
  const o = new Ops({ now: () => (t += 10) });
  const fake = async (url) => {
    if (String(url).includes('embeddings')) return new Response('{}', { status: 503 });
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {}\n\n')); c.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); c.close(); } });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  const f = o.wrapFetch(fake, 'http://127.0.0.1:11434/v1');
  const res = await f('http://127.0.0.1:11434/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'qwen35-4b', stream: true }) });
  assert.equal(o.modelStats().length, 0, 'not recorded before the stream ends');
  assert.match(await res.text(), /DONE/);
  await f('http://127.0.0.1:11434/v1/embeddings', { method: 'POST', body: JSON.stringify({ model: 'embgemma' }) });
  await f('http://127.0.0.1:11434/v1/models');
  const s = Object.fromEntries(o.modelStats().map((m) => [m.model, m]));
  assert.equal(s['qwen35-4b'].purpose, 'chat');
  assert.equal(s['qwen35-4b'].calls, 1);
  assert.equal(s.embgemma.errors, 1);
  assert.equal(s.embgemma.lastError, 'HTTP 503');
  assert.equal(Object.keys(s).length, 2, 'the model list is not a model call');
});
