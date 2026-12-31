// HTTP routes and static files. JSON bodies are redacted on the way out
// (hosts, keys, invites); document text is the family's own and is not.

import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactDeep } from './redact.js';
import { KINDS, newItem } from './store.js';
import { MODULES, MODULE_IDS, VISIBILITIES, ROLES, moduleOf, defaultVisibility } from './modules.js';
import { COOKIE, CONSOLE_COOKIE, CONSOLE_DAYS, CONSOLE_SESSION_MS, PIN_RE, hashPin, verifyPin, lockMs, newToken, readCookie, sessionCookie, sameOrigin } from './auth.js';
import { ACCEPTED } from './ingest/pages.js';
import { toMeasurement } from './analytes.js';
import { listModels } from './llm/client.js';
import { LANGS } from './config.js';
import { ask, questionLang } from './ask.js';
import { voiceModels, checkWav, transcribe, speak, WAV_MAX_BYTES } from './voice.js';
import { speakable } from './speech.js';
import { utcToZoned } from './calendar/ics.js';
import { canEditEvent } from './calendar/sync.js';
import { davProxy, newAppPassword, hashSecret, davUserFor } from './calendar/proxy.js';
import { withPurpose, bearerOk, fromLoopback } from './ops.js';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = join(ROOT, 'public');
const PAGES = { '/': 'index.html', '/console': 'console.html' };
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; manifest-src 'self'; worker-src 'self'",
};
const MAX_JSON = 1024 * 1024;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', ...headers });
  res.end(res.req?.method === 'HEAD' ? undefined : body);
}
export function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(redactDeep(obj)), { 'Content-Type': 'application/json; charset=utf-8' });
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        const e = new Error('too big');
        e.code = 'ETOOBIG';
        req.destroy(e);
        reject(e);
        return;
      }
      parts.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

async function jsonBody(req, res, max = MAX_JSON) {
  try {
    const buf = await readBody(req, max);
    return buf.length ? JSON.parse(buf.toString('utf8')) : {};
  } catch (e) {
    if (e?.code === 'ETOOBIG') sendJson(res, 413, { error: 'body too large' });
    else sendJson(res, 400, { error: 'body is not valid JSON' });
    return null;
  }
}

const isAdult = (p) => p?.role === 'admin' || p?.role === 'adult';

/**
 * May `viewer` change document `d` (its fields, its visibility, delete it)?
 * Its owner; whoever uploaded it, until it is confirmed; an adult when it belongs to a child or to nobody yet. Sign-in off: everyone.
 */
export function canEdit(store, viewer, d) {
  if (!viewer) return true;
  if (d.personId === viewer.id) return true;
  if (d.uploadedBy === viewer.id && d.state !== 'filed') return true;
  if (!isAdult(viewer)) return false;
  if (!d.personId) return true;
  return store.getPerson(d.personId)?.role === 'child';
}

const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const DATE_TYPES = ['due', 'appointment', 'expiry', 'travel', 'other'];
const hhmm = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
/** What a shared console may call with nobody signed in. */
const CONSOLE_ALLOWED = [
  ['GET', /^\/api\/status$/],
  ['GET', /^\/api\/console\/home$/],
  ['POST', /^\/api\/documents$/],
  ['POST', /^\/api\/ask$/],
  ['POST', /^\/api\/voice\/(transcribe|speak)$/],
  // the kitchen's lists: tick off, add a line, clear what was bought
  ['GET', /^\/api\/notes$/],
  ['POST', /^\/api\/notes\/[0-9a-f-]{36}\/(items|clear)$/],
  ['PATCH', /^\/api\/notes\/[0-9a-f-]{36}\/items\/[0-9a-f]{8}$/],
  ['DELETE', /^\/api\/notes\/[0-9a-f-]{36}\/items\/[0-9a-f]{8}$/],
];
/**
 * What any browser of the tailnet may call with nobody signed in: read what the whole family
 * may see (people, calendar, board, lists) and tick the lists. Writing anything else needs a person.
 */
const GUEST_ALLOWED = [
  ['GET', /^\/api\/status$/],
  ['GET', /^\/api\/people$/],
  ['GET', /^\/api\/calendar$/],
  ['GET', /^\/api\/notes$/],
  ['POST', /^\/api\/notes\/[0-9a-f-]{36}\/(items|clear)$/],
  ['PATCH', /^\/api\/notes\/[0-9a-f-]{36}\/items\/[0-9a-f]{8}$/],
  ['DELETE', /^\/api\/notes\/[0-9a-f-]{36}\/items\/[0-9a-f]{8}$/],
];
/** Nobody signed in, on a device that is not a paired console. */
const GUEST = Object.freeze({ id: 'guest', name: null, role: 'guest' });
/** A screen nobody is signed in on: a paired console or any browser. */
const isShared = (v) => v?.role === 'console' || v?.role === 'guest';
const NOTE_COLORS = ['yellow', 'pink', 'blue', 'green', 'orange'];
const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

/**
 * @param {object} o  { config, store, ingestor, deps, search, trace }
 */
export function createHandler({ config, store: base, ingestor, deps, search, trace = null, calendar = null, log = console.log, ops = null, opsToken = null }) {
  /** A day in the family's time zone, as YYYY-MM-DD. */
  const isoDay = (ms) => utcToZoned(ms, config.tz).date;
  const kick = () => calendar?.kick();
  const dav = calendar && config.caldavUrl ? davProxy({ store: base, sync: calendar, radicaleUrl: config.caldavUrl, now: () => deps.now(), log, ops }) : null;
  const ownerRole = (e) => (e.personId ? base.getPerson(e.personId)?.role : null);
  const mayEditEvent = (viewer, e) => canEditEvent(viewer, { ...e, ownerRole: ownerRole(e) });
  /**
   * May `viewer` change or remove note `n` (not its list: whoever sees a list may tick it)?
   * A post-it: whoever wrote it, or an adult. A note: whoever wrote it, or as for an event.
   */
  const mayEditNote = (viewer, n) => {
    if (!viewer) return true;
    if (isShared(viewer)) return false;
    if (n.createdBy === viewer.id) return true;
    if (n.kind === 'post') return isAdult(viewer);
    return canEditEvent(viewer, { ...n, ownerRole: ownerRole(n) });
  };
  const noteOut = (viewer, n) => ({ ...n, canEdit: mayEditNote(viewer, n) });

  /** A note or post-it as the page sends it. Returns { fields } or { error }. */
  function noteInput(b, viewer, kind, partial = false) {
    const f = {};
    if ('title' in b) f.title = str(b.title, 120);
    if ('body' in b) f.body = typeof b.body === 'string' && b.body.trim() ? b.body.trim().slice(0, kind === 'post' ? 500 : 5000) : null;
    if ('color' in b) f.color = NOTE_COLORS.includes(b.color) ? b.color : null;
    if ('until' in b) {
      f.until = b.until ? isoDate(b.until) : null;
      if (b.until && !f.until) return { error: 'until must be YYYY-MM-DD' };
    }
    if (kind === 'post') {
      if (!partial && !f.body) return { error: 'a post-it needs a text' };
      if (partial && 'body' in b && !f.body) return { error: 'a post-it needs a text' };
      if (!partial) {
        f.visibility = 'family';
        f.personId = null;
      }
      return { fields: f };
    }
    if (!partial) {
      f.items = Array.isArray(b.items) ? b.items.map((x) => str(x, 200)).filter(Boolean).slice(0, 300) : [];
      if (!f.title && !f.body && !f.items.length) return { error: 'a note needs a title, a text or a list' };
    }
    if ('visibility' in b || !partial) {
      f.visibility = b.visibility ?? 'family';
      if (!VISIBILITIES.includes(f.visibility)) return { error: `visibility must be one of ${VISIBILITIES.join(', ')}` };
    }
    if ('personId' in b || !partial) {
      f.personId = b.personId === undefined ? viewer?.id ?? null : b.personId;
      if (f.personId !== null && !base.getPerson(f.personId)) return { error: 'unknown person' };
      if (viewer && !isAdult(viewer) && f.personId !== viewer.id) return { error: 'a child writes notes for themselves' };
    }
    return { fields: f };
  }

  /**
   * An event as the page sends it: checked and cleaned. `partial`: only the fields given.
   * Returns { fields } or { error }.
   */
  function eventInput(b, viewer, partial = false) {
    const f = {};
    if (!partial || 'title' in b) {
      f.title = str(b.title, 200);
      if (!f.title) return { error: 'title is required' };
    }
    if (!partial || 'date' in b) {
      f.date = isoDate(b.date);
      if (!f.date) return { error: 'date must be YYYY-MM-DD' };
    }
    if ('time' in b) {
      f.time = b.time === null || b.time === '' ? null : hhmm(b.time);
      if (f.time === null && b.time) return { error: 'time must be HH:MM' };
    }
    if ('endDate' in b) {
      f.endDate = b.endDate ? isoDate(b.endDate) : null;
      if (b.endDate && !f.endDate) return { error: 'endDate must be YYYY-MM-DD' };
    }
    if ('endTime' in b) f.endTime = b.endTime ? hhmm(b.endTime) : null;
    if ('notes' in b) f.notes = str(b.notes, 2000);
    if ('type' in b || !partial) {
      f.type = DATE_TYPES.includes(b.type) ? b.type : 'other';
    }
    if ('done' in b) f.done = !!b.done;
    if ('visibility' in b || !partial) {
      f.visibility = b.visibility ?? 'family';
      if (!VISIBILITIES.includes(f.visibility)) return { error: `visibility must be one of ${VISIBILITIES.join(', ')}` };
    }
    if ('personId' in b || !partial) {
      f.personId = b.personId === undefined ? viewer?.id ?? null : b.personId;
      if (f.personId !== null && !base.getPerson(f.personId)) return { error: 'unknown person' };
      // a child keeps a calendar of their own: their events are theirs
      if (viewer && !isAdult(viewer) && f.personId !== viewer.id) return { error: 'a child adds events for themselves' };
    }
    return { fields: f };
  }

  /** Dates to file with a document: those the review sent, else those that were read. */
  function datesToFile(id, b) {
    const src = Array.isArray(b.dates) ? b.dates : base.listItems(id, 'date');
    const out = [];
    for (const x of src.slice(0, 50)) {
      const date = isoDate(x?.date);
      if (!date) continue;
      out.push({ what: str(x.what, 200), date, time: hhmm(x.time), type: DATE_TYPES.includes(x.type) ? x.type : 'other' });
    }
    return out;
  }
  let modelsCache = { at: 0, value: null };
  async function models() {
    if (deps.now() - modelsCache.at < 5000 && modelsCache.value) return modelsCache.value;
    const r = await listModels({ qvac: config.qvac, deps });
    modelsCache = { at: deps.now(), value: r };
    return r;
  }

  function fullDocument(store, id) {
    const d = store.getDocument(id);
    if (!d) return null;
    return { ...d, pageList: store.listPages(id).map(({ raw, ...p }) => p), measurements: store.listMeasurements({ documentId: id }), items: store.listItems(id), events: store.listEvents({ documentId: id }) };
  }

  async function status(store, viewer) {
    const m = await models();
    const want = { reader: config.qvac.reader, writer: config.qvac.writer, embedder: config.qvac.embedder, explainer: config.qvac.explainer };
    const state = (id) => (!id ? null : !m.ok ? 'unknown' : (m.models.find((x) => x.id === id)?.state ?? 'missing'));
    return {
      app: 'familylife',
      version: '0.1.0',
      auth: config.auth,
      viewer: viewer ? { id: viewer.id, name: viewer.name, role: viewer.role } : null,
      modules: Object.fromEntries(Object.entries(MODULES).map(([id, m]) => [id, { visibility: m.visibility, kinds: Object.keys(m.kinds) }])),
      visibilities: VISIBILITIES,
      roles: ROLES,
      mock: config.mock,
      lang: config.lang,
      familyName: config.familyName,
      demo: config.demo,
      counts: store.counts(),
      models: Object.fromEntries(Object.entries(want).map(([k, id]) => [k, id ? { id, state: state(id) } : null])),
      qvac: m.ok ? 'up' : m.error,
      /** The app has no web tools: this is always 0 and is shown as a promise kept. */
      outboundCalls: 0,
      kinds: KINDS,
      langs: LANGS,
      /** per language, the speech models ready in qvac serve (null: that half of voice is off) */
      voice: Object.fromEntries(LANGS.map((l) => [l, voiceModels(config, m.ok ? m.models : [], l)])),
    };
  }

  async function serveStatic(res, pathname) {
    // the demo installs as its own app, with its own name and colour
    if (config.demo && pathname === '/manifest.webmanifest') {
      const m = JSON.parse(await readFile(join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8'));
      Object.assign(m, { name: 'FamilyLife Demo', short_name: 'FL Demo', description: 'FamilyLife with a fictional family, for demos.', theme_color: '#9a5b00' });
      return send(res, 200, JSON.stringify(m), { 'Content-Type': TYPES['.webmanifest'], 'Cache-Control': 'no-cache' });
    }
    const rel = PAGES[pathname] ?? decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = normalize(join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + sep)) return send(res, 404, 'not found', { 'Content-Type': 'text/plain' });
    try {
      const st = await stat(file);
      if (!st.isFile()) throw new Error('not a file');
      return send(res, 200, await readFile(file), { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    } catch {
      return send(res, 404, 'not found', { 'Content-Type': 'text/plain' });
    }
  }

  async function serveDocFile(store, res, id, name) {
    const d = store.getDocument(id);
    if (!d) return sendJson(res, 404, { error: 'not found' });
    const dir = ingestor.docDir(id);
    let file;
    let type;
    const page = /^page-(\d+)\.jpg$/.exec(name);
    if (page) {
      file = join(dir, `preview-${Number(page[1])}.jpg`);
      type = 'image/jpeg';
    } else if (name === 'original') {
      file = join(dir, `original.${ACCEPTED[d.originalType]}`);
      type = d.originalType;
    } else return sendJson(res, 404, { error: 'not found' });
    try {
      return send(res, 200, await readFile(file), { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'Content-Disposition': name === 'original' ? `inline; filename="${d.originalName.replace(/[^\w.-]+/g, '_')}"` : 'inline' });
    } catch {
      return sendJson(res, 404, { error: 'file not found' });
    }
  }

  // Review edits: header fields, person, and the measurement rows
  function applyEdits(store, viewer, id, body) {
    const d = store.getDocument(id);
    if (!d) return { status: 404, body: { error: 'not found' } };
    if (!canEdit(base, viewer, d)) return { status: 403, body: { error: 'only the owner of this document can change it' } };
    const fields = {};
    const edited = new Set(d.editedFields ?? []);
    // for the trace: each field changed now, with its value before and after
    const changes = [];
    // only what differs from what was read counts as edited by hand
    const set = (k, v, col = k) => {
      if (v === undefined) return;
      fields[col] = v;
      if ((d[k] ?? null) !== (v ?? null)) {
        edited.add(k);
        changes.push(k === 'personId' ? { field: 'person', before: personRef(d.personId), after: personRef(v) } : { field: k, before: d[k] ?? null, after: v ?? null });
      }
    };
    if ('personId' in body) {
      if (body.personId !== null && !store.getPerson(body.personId)) return { status: 400, body: { error: 'unknown person' } };
      set('personId', body.personId, 'person_id');
    }
    if ('date' in body) {
      if (body.date !== null && !isoDate(body.date)) return { status: 400, body: { error: 'date must be YYYY-MM-DD' } };
      set('date', body.date);
    }
    if ('kind' in body) {
      if (!KINDS.includes(body.kind)) return { status: 400, body: { error: `kind must be one of ${KINDS.join(', ')}` } };
      set('kind', body.kind);
      // the module follows the kind; so does the visibility, unless someone chose it by hand
      fields.module = moduleOf(body.kind);
      if (!('visibility' in body) && !edited.has('visibility')) fields.visibility = defaultVisibility(body.kind);
    }
    if ('visibility' in body) {
      if (!VISIBILITIES.includes(body.visibility)) return { status: 400, body: { error: `visibility must be one of ${VISIBILITIES.join(', ')}` } };
      set('visibility', body.visibility);
    }
    if ('title' in body) set('title', str(body.title, 80));
    if ('issuer' in body) set('issuer', str(body.issuer, 160));
    if ('summary' in body) set('summary', str(body.summary, 2000));
    if (Array.isArray(body.measurements)) {
      if (body.measurements.length > 300) return { status: 400, body: { error: 'too many values' } };
      const rows = [];
      for (const m of body.measurements) {
        const row = toMeasurement({ name: m.name, value: m.value, unit: m.unit, reference: m.reference, flag: m.flag }, Number.isInteger(m.page) ? m.page : null);
        if (!row) continue;
        if (typeof m.analyte === 'string' && m.analyte) row.analyte = m.analyte.slice(0, 40);
        rows.push({ ...row, id: typeof m.id === 'string' ? m.id : undefined, edited: !!m.edited });
      }
      const key = (list) => JSON.stringify(list.map((r) => [r.name, r.value, r.unit ?? null, r.reference ?? null]));
      const old = fullDocument(store, id).measurements ?? [];
      base.replaceMeasurements(id, rows);
      const now = fullDocument(store, id).measurements ?? [];
      if (key(now) !== key(old)) {
        edited.add('measurements');
        changes.push({ field: 'values', ...valuesDiff(old, now) });
      }
    }
    fields.edited_fields = [...edited];
    base.updateDocument(id, fields);
    base.syncMeasurements(id);
    // its events keep the document's person and visibility
    base.followDocument(id);
    kick();
    return { status: 200, body: fullDocument(store, id), changes };
  }

  function personRef(pid) {
    const x = pid ? base.getPerson(pid) : null;
    return x ? { id: x.id, name: x.name } : null;
  }

  /** Who did something, as the trace records it: the signed-in person's name, or the role when sign-in is off. */
  const whoOf = (viewer, role) => (viewer ? viewer.name : role);

  /** The review's changes to a document, one row per field. */
  async function noteEdits(viewer, id, changes) {
    for (const c of changes ?? []) await trace?.record({ documentId: id, step: 'edit', field: c.field, actor: 'person', who: whoOf(viewer, 'reviewer'), before: c.before, after: c.after });
  }

  /** The filing receipt: what was read, what it was filed as, by which models, under which version. */
  async function noteFiled(viewer, id) {
    const store = base;
    const d = store.getDocument(id);
    const decisions = store.listDecisions(id);
    const models = [...new Set(decisions.filter((x) => x.actor === 'model').map((x) => (x.modelFile ? `${x.who} (${x.modelFile})` : x.who)))];
    const rules = [...new Set(decisions.filter((x) => x.actor === 'rule').map((x) => x.who))];
    await trace?.record({
      documentId: id,
      step: 'filed',
      actor: 'person',
      who: whoOf(viewer, 'reviewer'),
      input: store.documentSha256(id)?.slice(0, 16) ?? null,
      after: { kind: d.kind, module: d.module, visibility: d.visibility, date: d.date, title: d.title, issuer: d.issuer, person: personRef(d.personId), values: store.listMeasurements({ documentId: id }).length },
      detail: { original: d.originalName, pages: d.pages, models, rules, editedByHand: d.editedFields ?? [] },
    });
  }

  // Sign-in ------------------------------------------------------------------

  /** True while nobody can manage the family: no admin with a PIN. The first visitor then sets one up. */
  const needsSetup = () => config.auth && !base.listPeople().some((x) => x.role === 'admin' && x.hasPin);
  const personOut = (x) => ({ id: x.id, name: x.name, role: x.role, color: x.color, hasPin: x.hasPin });

  function signIn(req, res, person, status = 200) {
    const token = newToken();
    // on a shared console the sign-in is short: the page signs out after a while idle, the server after this
    const onConsole = !!base.consoleByToken(readCookie(req, CONSOLE_COOKIE));
    base.createSession(person.id, token, req.headers['user-agent'], onConsole ? new Date(deps.now() + CONSOLE_SESSION_MS).toISOString() : null);
    res.setHeader('Set-Cookie', sessionCookie(token, { secure: config.cookieSecure }));
    return sendJson(res, status, { person: personOut(person) });
  }

  /** Check a PIN against a person, counting wrong ones and locking after a few. */
  function checkPin(person, pin) {
    const st = base.pinState(person.id);
    if (!st?.pinHash) return { ok: false, status: 409, error: 'no PIN set for this person' };
    if (st.lockedUntil && Date.parse(st.lockedUntil) > deps.now()) return { ok: false, status: 429, error: 'too many wrong PINs', retryAfter: Math.ceil((Date.parse(st.lockedUntil) - deps.now()) / 1000) };
    if (typeof pin === 'string' && verifyPin(pin, st.pinHash)) {
      base.notePinResult(person.id, true);
      return { ok: true };
    }
    const wait = lockMs(st.failures + 1);
    base.notePinResult(person.id, false, wait ? new Date(deps.now() + wait).toISOString() : null);
    return { ok: false, status: 401, error: 'wrong PIN', ...(wait ? { retryAfter: Math.ceil(wait / 1000) } : {}) };
  }

  async function sessionRoutes(req, res, p, m, viewer, device) {
    if (p === '/api/session') {
      if (m === 'GET') {
        return sendJson(res, 200, {
          auth: config.auth,
          setup: needsSetup(),
          person: viewer ? personOut(viewer) : null,
          // this device is a shared console: its name, or null
          console: device ? { name: device.name } : null,
          // who can sign in on this device (names and colours only); the whole tailnet already sees the page
          people: config.auth && !viewer ? base.listPeople().map(personOut) : [],
          demo: config.demo,
          // the fictional family's PIN, printed on the sign-in page of the mock demo only
          demoPin: config.mock && config.auth ? '1234' : null,
        });
      }
      if (m === 'POST') {
        if (!config.auth) return sendJson(res, 409, { error: 'sign-in is off' });
        const b = await jsonBody(req, res, 4096);
        if (!b) return;
        const person = typeof b.personId === 'string' ? base.getPerson(b.personId) : null;
        if (!person) return sendJson(res, 400, { error: 'unknown person' });
        req.opsWho = person.name;
        const r = checkPin(person, b.pin);
        if (!r.ok) {
          if (r.retryAfter) res.setHeader('Retry-After', String(r.retryAfter));
          return sendJson(res, r.status, { error: r.error, ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}) });
        }
        return signIn(req, res, person);
      }
      if (m === 'DELETE') {
        base.removeSession(readCookie(req, COOKIE));
        res.setHeader('Set-Cookie', sessionCookie('', { secure: config.cookieSecure, clear: true }));
        return sendJson(res, 200, { ok: true });
      }
      return send(res, 405, 'method not allowed', { Allow: 'GET, POST, DELETE', 'Content-Type': 'text/plain' });
    }
    if (p === '/api/setup') {
      if (m !== 'POST') return send(res, 405, 'method not allowed', { Allow: 'POST', 'Content-Type': 'text/plain' });
      if (!needsSetup()) return sendJson(res, 409, { error: 'already set up' });
      const b = await jsonBody(req, res, 4096);
      if (!b) return;
      if (!PIN_RE.test(b.pin ?? '')) return sendJson(res, 400, { error: 'the PIN is 4 to 12 digits' });
      let person;
      if (typeof b.personId === 'string') {
        person = base.getPerson(b.personId);
        if (!person) return sendJson(res, 400, { error: 'unknown person' });
        person = base.updatePerson(person.id, { role: 'admin' });
      } else {
        const name = str(b.name, 80);
        if (!name) return sendJson(res, 400, { error: 'name is required' });
        person = base.addPerson({ name, role: 'admin' });
      }
      base.setPinHash(person.id, hashPin(b.pin));
      req.opsWho = person.name;
      return signIn(req, res, base.getPerson(person.id), 201);
    }
    return undefined;
  }

  // The cockpit ---------------------------------------------------------------

  function opsSummary() {
    const c = base.counts();
    const d = c.documents;
    const today = isoDay(deps.now());
    const in30 = isoDay(deps.now() + 30 * 86400_000);
    const day = deps.now() - 86400_000;
    const refused = ops.events.filter((e) => e.kind === 'dav-refused' && Date.parse(e.at) >= day).length;
    const L = (it, fr, en) => ({ it, fr, en });
    const out = [
      { id: 'documents', label: L('Documenti', 'Documents', 'Documents'), value: Object.values(d).reduce((a, b) => a + b, 0) },
      { id: 'review', label: L('Da controllare', 'À vérifier', 'To review'), value: d.review ?? 0, warn: (d.review ?? 0) > 0 },
      { id: 'reading', label: L('In lettura', 'En lecture', 'Being read'), value: (d.reading ?? 0) + (d.queued ?? 0) },
      { id: 'failed', label: L('Non letti', 'Non lus', 'Not read'), value: d.failed ?? 0, warn: (d.failed ?? 0) > 0 },
      { id: 'events', label: L('Eventi nei prossimi 30 giorni', 'Événements dans les 30 jours', 'Events in the next 30 days'), value: base.listEvents({ from: today, to: in30, limit: 1000 }).length },
      { id: 'notes', label: L('Note e liste', 'Notes et listes', 'Notes and lists'), value: base.listNotes({ kind: 'note' }).length },
      { id: 'posts', label: L('Post-it in bacheca', 'Post-it au tableau', 'Post-its on the board'), value: base.listNotes({ kind: 'post', today }).length },
      { id: 'people', label: L('Persone', 'Personnes', 'People'), value: c.people },
      { id: 'active', label: L('Attive nell’ultima mezz’ora', 'Actives depuis 30 min', 'Active in the last 30 min'), value: base.activePeople(deps.now()) },
    ];
    if (calendar?.enabled) {
      out.push({ id: 'calendar', label: L('Sync calendari', 'Synchro agendas', 'Calendar sync'), value: calendar.lastError ? 'error' : calendar.lastPass ? 'ok' : 'waiting', warn: !!calendar.lastError });
      out.push({ id: 'dav-refused', label: L('Telefoni rifiutati (24 h)', 'Téléphones refusés (24 h)', 'Phones refused (24 h)'), value: refused, warn: refused > 0 });
    }
    return out;
  }

  function opsRoute(req, res, url) {
    if (!ops || !opsToken) return sendJson(res, 404, { error: 'not found' });
    if (req.method !== 'GET') return send(res, 405, 'method not allowed', { Allow: 'GET', 'Content-Type': 'text/plain' });
    if (!fromLoopback(req) || !bearerOk(req, opsToken)) return sendJson(res, 401, { error: 'token required' });
    const page = ops.since(url.searchParams.get('since'));
    return sendJson(res, 200, {
      app: 'familylife',
      version: ops.version,
      startedAt: ops.startedAt,
      now: new Date(deps.now()).toISOString(),
      mock: !!config.mock,
      summary: opsSummary(),
      models: ops.modelStats(),
      events: page.events,
      cursor: page.cursor,
      gap: page.gap,
    });
  }

  /** What a finished request was, for the cockpit: [kind, detail] or null (reads are not recorded). */
  function opsKind(m, p, status) {
    const id = '[0-9a-f-]{36}';
    const verb = m === 'POST' ? 'added' : m === 'PATCH' ? 'changed' : m === 'DELETE' ? 'deleted' : null;
    if (p === '/api/session') return m === 'POST' ? [status < 300 ? 'signin' : 'signin-failed', status === 429 ? 'locked' : status < 300 ? null : 'wrong PIN'] : m === 'DELETE' ? ['signout', null] : null;
    if (p === '/api/setup' && m === 'POST') return [status < 300 ? 'signin' : 'signin-failed', 'first setup'];
    if (p === '/api/documents' && m === 'POST') return ['upload', null];
    if (new RegExp(`^/api/documents/${id}/confirm$`).test(p) && m === 'POST') return ['review', 'confirmed'];
    if (new RegExp(`^/api/documents/${id}/reread$`).test(p) && m === 'POST') return ['review', 'read again'];
    if (new RegExp(`^/api/documents/${id}$`).test(p) && verb && m !== 'POST') return ['review', verb];
    if (p === '/api/ask' && m === 'POST') return ['ask', null];
    if (p === '/api/voice/transcribe' && m === 'POST') return ['voice', 'speech to text'];
    if (p === '/api/voice/speak' && m === 'POST') return ['voice', 'text to speech'];
    if (p === '/api/notes' && m === 'POST') return ['note', 'added'];
    if (new RegExp(`^/api/notes/${id}/(items|clear)`).test(p) && verb) return ['note', 'list ticked'];
    if (new RegExp(`^/api/notes/${id}$`).test(p) && verb) return ['note', verb];
    if (p === '/api/events' && m === 'POST') return ['event', 'added'];
    if (new RegExp(`^/api/events/${id}$`).test(p) && verb) return ['event', verb];
    return null;
  }

  function recordRequest(req, res, m, p, t0) {
    if (!ops || p === '/api/ops') return;
    const status = res.statusCode;
    const who = req.opsWho ?? null;
    if (status >= 500) return ops.event({ kind: 'error', who, ok: false, detail: `${m} ${p.replace(/[0-9a-f-]{36}/g, ':id')}: HTTP ${status}` });
    const k = opsKind(m, p, status);
    if (!k) return;
    const [kind, detail] = k;
    const ok = kind === 'signin-failed' ? false : status < 400;
    ops.event({ kind, who, ok, ms: deps.now() - t0, detail: ok ? detail : [detail, `HTTP ${status}`].filter(Boolean).join(', ') });
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const m = req.method;
    if (p === '/api/ops') return opsRoute(req, res, url);
    const t0 = deps.now();
    if (ops && p.startsWith('/api/') && m !== 'GET' && m !== 'HEAD') res.once('finish', () => recordRequest(req, res, m, p, t0));
    try {
      // phones: CalDAV through FamilyLife to Radicale, with their own app passwords
      if (dav && (p === '/dav' || p.startsWith('/dav/') || p.startsWith('/.well-known/cal') || p.startsWith('/.well-known/card'))) {
        if (await dav(req, res, p)) return;
      }
      // a change must come from this site's own page (or from a tool that sends no Origin)
      if (m !== 'GET' && m !== 'HEAD' && p.startsWith('/api/') && !sameOrigin(req)) return sendJson(res, 403, { error: 'cross-origin request refused' });
      const person = config.auth ? base.sessionPerson(readCookie(req, COOKIE), deps.now()) : null;
      // a shared console (the kitchen iPad) with nobody signed in sees what the whole family may see
      const device = config.auth ? base.consoleByToken(readCookie(req, CONSOLE_COOKIE)) : null;
      req.opsWho = person?.name ?? device?.name ?? null;
      if (p === '/api/session' || p === '/api/setup') return await sessionRoutes(req, res, p, m, person, device);
      // nobody signed in: a paired console, or any other browser of the tailnet (it reads what the family may see)
      const viewer = person ?? (device ? { id: `console:${device.id}`, name: device.name, role: 'console' } : config.auth && !needsSetup() ? GUEST : null);
      // before the first setup nobody reads anything
      if (config.auth && !viewer && p.startsWith('/api/')) return sendJson(res, 401, { error: 'sign in first' });
      // what a console may do without a PIN: its home, a photo to be read, a question, voice
      if (viewer?.role === 'console' && p.startsWith('/api/') && !CONSOLE_ALLOWED.some(([mm, re]) => mm === m && re.test(p))) return sendJson(res, 401, { error: 'sign in first' });
      if (viewer?.role === 'guest' && p.startsWith('/api/') && !GUEST_ALLOWED.some(([mm, re]) => mm === m && re.test(p))) return sendJson(res, 401, { error: 'sign in first' });
      // what this person may see; sign-in off: everything
      const store = base.as(viewer);
      const admin = !viewer || viewer.role === 'admin';

      if (p === '/api/status' && m === 'GET') return sendJson(res, 200, await status(store, viewer));

      // Console: the home of a shared screen, and pairing one
      if (p === '/api/console/home' && m === 'GET') {
        const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 30));
        const today = isoDay(deps.now());
        const from = isoDay(deps.now() - 3 * 86400_000);
        const to = isoDay(deps.now() + days * 86400_000);
        // nobody signed in: how many documents wait, never which; a person: their own
        const review = viewer?.role === 'console' ? (base.counts().documents.review ?? 0) : (store.counts().documents.review ?? 0);
        return sendJson(res, 200, {
          today,
          console: device ? { name: device.name } : null,
          viewer: viewer && viewer.role !== 'console' ? personOut(viewer) : null,
          upcoming: store.upcomingDates({ from, to, limit: 40 }),
          board: store.listNotes({ kind: 'post', today }).map((n) => noteOut(viewer, n)),
          // lists with something on them come to the kitchen; text notes stay in the archive
          lists: store.listNotes({ kind: 'note' }).filter((n) => n.items.length).map((n) => noteOut(viewer, n)),
          review,
          people: base.listPeople().map(personOut),
        });
      }
      if (p === '/api/console') {
        if (m === 'POST') {
          // made on the iPad itself by the admin: from now on this browser is the family's console
          if (!config.auth) return sendJson(res, 409, { error: 'sign-in is off' });
          if (viewer?.role !== 'admin') return sendJson(res, 403, { error: 'only the admin can make this device a console' });
          const b = await jsonBody(req, res, 4096);
          if (!b) return;
          const token = newToken();
          const c = base.createConsole({ name: str(b.name, 40) || 'Console', token, createdBy: viewer.id });
          // the admin's own session ends here: the screen goes back to the family's view
          base.removeSession(readCookie(req, COOKIE));
          res.setHeader('Set-Cookie', [
            sessionCookie(token, { secure: config.cookieSecure, name: CONSOLE_COOKIE, days: CONSOLE_DAYS }),
            sessionCookie('', { secure: config.cookieSecure, clear: true }),
          ]);
          return sendJson(res, 201, { console: c });
        }
        if (m === 'DELETE') {
          if (viewer?.role !== 'admin') return sendJson(res, 403, { error: 'only the admin can unpair a console' });
          if (device) base.removeConsole(device.id);
          res.setHeader('Set-Cookie', sessionCookie('', { secure: config.cookieSecure, clear: true, name: CONSOLE_COOKIE }));
          return sendJson(res, 200, { ok: true });
        }
        return send(res, 405, 'method not allowed', { Allow: 'POST, DELETE', 'Content-Type': 'text/plain' });
      }
      if (p === '/api/consoles' && m === 'GET') {
        if (!admin) return sendJson(res, 403, { error: 'admin only' });
        return sendJson(res, 200, { consoles: base.listConsoles() });
      }
      const cm = /^\/api\/consoles\/([0-9a-f-]{36})$/.exec(p);
      if (cm && m === 'DELETE') {
        if (!admin) return sendJson(res, 403, { error: 'admin only' });
        return base.removeConsole(cm[1]) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'not found' });
      }

      // Calendar (M1): what is coming, for the family or one person, as the viewer may see it
      if (p === '/api/calendar' && m === 'GET') {
        const from = isoDate(url.searchParams.get('from')) ?? isoDay(deps.now() - 14 * 86400_000);
        const to = isoDate(url.searchParams.get('to')) ?? isoDay(deps.now() + 60 * 86400_000);
        if (to < from || Date.parse(to) - Date.parse(from) > 400 * 86400_000) return sendJson(res, 400, { error: 'from..to: at most 400 days' });
        const personId = url.searchParams.get('personId') || undefined;
        const events = store.listEvents({ from, to, personId, limit: 1000 }).map((e) => ({ ...e, canEdit: mayEditEvent(viewer, e) }));
        const proposed = store.upcomingDates({ from, to, limit: 200 }).filter((x) => x.proposed && (!personId || x.personId === personId));
        return sendJson(res, 200, {
          today: isoDay(deps.now()),
          tz: config.tz,
          from,
          to,
          events,
          proposed,
          phones: { enabled: !!dav, lastPass: calendar?.lastPass ?? null, error: calendar?.lastError ? 'the calendar server is not answering' : null },
        });
      }
      if (p === '/api/events' && m === 'POST') {
        const b = await jsonBody(req, res);
        if (!b) return;
        const r = eventInput(b, viewer);
        if (r.error) return sendJson(res, 400, { error: r.error });
        const e = base.addEvent({ ...r.fields, module: 'calendar', source: 'app', createdBy: viewer?.id ?? null });
        kick();
        return sendJson(res, 201, { ...e, canEdit: true });
      }
      const em = /^\/api\/events\/([0-9a-f-]{36})$/.exec(p);
      if (em) {
        const e = store.getEvent(em[1]);
        if (!e) return sendJson(res, 404, { error: 'not found' });
        if (m === 'GET') return sendJson(res, 200, { ...e, canEdit: mayEditEvent(viewer, e) });
        if (!mayEditEvent(viewer, e)) return sendJson(res, 403, { error: 'only its owner or an adult can change this event' });
        if (m === 'PATCH') {
          const b = await jsonBody(req, res);
          if (!b) return;
          // an event from a document follows the document's person and visibility: those change on the document
          if (e.source === 'document') {
            delete b.personId;
            delete b.visibility;
          }
          const r = eventInput(b, viewer, true);
          if (r.error) return sendJson(res, 400, { error: r.error });
          const next = base.updateEvent(e.id, r.fields);
          kick();
          return sendJson(res, 200, { ...next, canEdit: mayEditEvent(viewer, next) });
        }
        if (m === 'DELETE') {
          base.deleteEvent(e.id);
          kick();
          return sendJson(res, 200, { ok: true });
        }
        return send(res, 405, 'method not allowed', { Allow: 'GET, PATCH, DELETE', 'Content-Type': 'text/plain' });
      }

      // Notes, lists and the board
      if (p === '/api/notes') {
        if (m === 'GET') {
          const today = isoDay(deps.now());
          return sendJson(res, 200, {
            today,
            notes: store.listNotes({ kind: 'note' }).map((n) => noteOut(viewer, n)),
            board: store.listNotes({ kind: 'post', today }).map((n) => noteOut(viewer, n)),
          });
        }
        if (m === 'POST') {
          const b = await jsonBody(req, res);
          if (!b) return;
          const kind = b.kind === 'post' ? 'post' : 'note';
          const r = noteInput(b, viewer, kind);
          if (r.error) return sendJson(res, 400, { error: r.error });
          const n = base.addNote({ ...r.fields, kind, createdBy: viewer?.id ?? null });
          return sendJson(res, 201, noteOut(viewer, n));
        }
        return send(res, 405, 'method not allowed', { Allow: 'GET, POST', 'Content-Type': 'text/plain' });
      }
      const nm = /^\/api\/notes\/([0-9a-f-]{36})(?:\/(clear|items)(?:\/([0-9a-f]{8}))?)?$/.exec(p);
      if (nm) {
        const n = store.getNote(nm[1]);
        if (!n) return sendJson(res, 404, { error: 'not found' });
        const [, id, sub, itemId] = nm;
        const by = viewer && !isShared(viewer) ? viewer.id : null;
        if (!sub) {
          if (m === 'GET') return sendJson(res, 200, noteOut(viewer, n));
          if (!mayEditNote(viewer, n)) return sendJson(res, 403, { error: 'only whoever wrote it or an adult can change this' });
          if (m === 'PATCH') {
            const b = await jsonBody(req, res);
            if (!b) return;
            const r = noteInput(b, viewer, n.kind, true);
            if (r.error) return sendJson(res, 400, { error: r.error });
            return sendJson(res, 200, noteOut(viewer, base.updateNote(id, r.fields)));
          }
          if (m === 'DELETE') {
            base.removeNote(id);
            return sendJson(res, 200, { ok: true });
          }
          return send(res, 405, 'method not allowed', { Allow: 'GET, PATCH, DELETE', 'Content-Type': 'text/plain' });
        }
        // the list: whoever may see it may tick it, add to it, clear it
        if (n.kind !== 'note') return sendJson(res, 404, { error: 'a post-it has no list' });
        if (sub === 'clear' && !itemId && m === 'POST') return sendJson(res, 200, noteOut(viewer, base.changeItems(id, (items) => items.filter((x) => !x.done))));
        if (sub === 'items' && !itemId && m === 'POST') {
          const b = await jsonBody(req, res, 16384);
          if (!b) return;
          const lines = (Array.isArray(b.items) ? b.items : [b.text]).map((x) => str(x, 200)).filter(Boolean).slice(0, 50);
          if (!lines.length) return sendJson(res, 400, { error: 'text is required' });
          if (n.items.length + lines.length > 300) return sendJson(res, 400, { error: 'a list holds at most 300 lines' });
          return sendJson(res, 201, noteOut(viewer, base.changeItems(id, (items) => [...items, ...lines.map((x) => newItem(x, by))])));
        }
        if (sub === 'items' && itemId) {
          if (!n.items.some((x) => x.id === itemId)) return sendJson(res, 404, { error: 'not found' });
          if (m === 'PATCH') {
            const b = await jsonBody(req, res);
            if (!b) return;
            const text = 'text' in b ? str(b.text, 200) : undefined;
            if ('text' in b && !text) return sendJson(res, 400, { error: 'text is required' });
            return sendJson(res, 200, noteOut(viewer, base.changeItems(id, (items) => items.map((x) => (x.id === itemId ? { ...x, ...(text ? { text } : {}), ...('done' in b ? { done: !!b.done, doneBy: b.done ? by : null } : {}) } : x)))));
          }
          if (m === 'DELETE') return sendJson(res, 200, noteOut(viewer, base.changeItems(id, (items) => items.filter((x) => x.id !== itemId))));
        }
        return send(res, 405, 'method not allowed', { 'Content-Type': 'text/plain' });
      }

      // A person's phone: user name and app password for the calendars (CalDAV through /dav)
      const pm = /^\/api\/people\/([0-9a-f-]{36})\/phone$/.exec(p);
      if (pm) {
        const target = base.getPerson(pm[1]);
        if (!target) return sendJson(res, 404, { error: 'not found' });
        // your own phone, or anyone's for the admin
        if (viewer && viewer.id !== target.id && !admin) return sendJson(res, 403, { error: 'only the person or an admin sets up a phone' });
        const acct = base.davAccount(target.id);
        const out = (a) => ({ enabled: !!dav, user: a?.secretHash ? a.user : null, created: a?.secretHash ? a.created : null, lastUsed: a?.secretHash ? a.lastUsed : null, path: '/dav/' });
        if (m === 'GET') return sendJson(res, 200, out(acct));
        if (m === 'POST') {
          if (!dav) return sendJson(res, 409, { error: 'the calendar server is not set up (CALDAV_URL)' });
          const user = acct?.user ?? davUserFor(target, new Set(base.listDavAccounts().map((x) => x.user)));
          const password = newAppPassword();
          base.setDavAccount(target.id, user, hashSecret(password));
          // the new phone gets every event it may see
          base.markAllEventsDirty();
          kick();
          // the password is shown once, here, and never stored in clear
          return sendJson(res, 201, { ...out(base.davAccount(target.id)), password });
        }
        if (m === 'DELETE') {
          if (acct) {
            base.revokeDavAccount(target.id);
            await calendar?.dropUser(acct.user);
          }
          return sendJson(res, 200, out(null));
        }
        return send(res, 405, 'method not allowed', { Allow: 'GET, POST, DELETE', 'Content-Type': 'text/plain' });
      }

      // People
      if (p === '/api/people') {
        // nobody signed in: names and colours only
        if (m === 'GET') return sendJson(res, 200, { people: viewer?.role === 'guest' ? store.listPeople().map((x) => ({ id: x.id, name: x.name, role: x.role, color: x.color })) : store.listPeople() });
        if (m === 'POST') {
          if (!admin) return sendJson(res, 403, { error: 'only an admin adds people' });
          const b = await jsonBody(req, res);
          if (!b) return;
          const name = str(b.name, 80);
          if (!name) return sendJson(res, 400, { error: 'name is required' });
          if (b.born != null && !isoDate(b.born)) return sendJson(res, 400, { error: 'born must be YYYY-MM-DD' });
          if (b.role != null && !ROLES.includes(b.role)) return sendJson(res, 400, { error: `role must be one of ${ROLES.join(', ')}` });
          return sendJson(res, 201, base.addPerson({ name, born: b.born ?? null, color: str(b.color, 20), aliases: typeof b.aliases === 'string' ? b.aliases : null, role: b.role ?? 'adult' }));
        }
        return send(res, 405, 'method not allowed', { Allow: 'GET, POST', 'Content-Type': 'text/plain' });
      }
      let mm = /^\/api\/people\/([0-9a-f-]{36})(?:\/(analytes|series\/([a-z0-9_]+)|documents|pin))?$/.exec(p);
      if (mm) {
        const id = mm[1];
        if (!store.getPerson(id)) return sendJson(res, 404, { error: 'not found' });
        const lastAdmin = (pid) => config.auth && base.getPerson(pid)?.role === 'admin' && base.listPeople().filter((x) => x.role === 'admin').length === 1;
        if (mm[2] === 'analytes' && m === 'GET') return sendJson(res, 200, { analytes: store.analyteSummary(id) });
        if (mm[2]?.startsWith('series/') && m === 'GET') return sendJson(res, 200, { points: store.listMeasurements({ personId: id, analyte: mm[3] }).filter((x) => x.number != null) });
        if (mm[2] === 'documents' && m === 'GET') return sendJson(res, 200, { documents: store.listDocuments({ personId: id }) });
        if (!mm[2] && m === 'GET') return sendJson(res, 200, store.getPerson(id));
        if (mm[2] === 'pin' && m === 'PUT') {
          // your own PIN (with the current one), or anyone's when you are the admin
          const self = viewer?.id === id;
          if (!self && !admin) return sendJson(res, 403, { error: 'only the person or an admin sets a PIN' });
          const b = await jsonBody(req, res, 4096);
          if (!b) return;
          if (!PIN_RE.test(b.pin ?? '')) return sendJson(res, 400, { error: 'the PIN is 4 to 12 digits' });
          const target = base.getPerson(id);
          if (self && target.hasPin) {
            const r = checkPin(target, b.currentPin);
            if (!r.ok) return sendJson(res, r.status === 401 ? 403 : r.status, { error: r.status === 401 ? 'current PIN is wrong' : r.error });
          }
          base.setPinHash(id, hashPin(b.pin));
          // a new PIN ends every session of that person; your own goes on, on this device
          if (self) return signIn(req, res, base.getPerson(id));
          return sendJson(res, 200, { person: personOut(base.getPerson(id)) });
        }
        if (!mm[2] && m === 'PATCH') {
          const b = await jsonBody(req, res);
          if (!b) return;
          // an admin changes anything; everyone else only what the family calls them and their colour, on themselves
          const self = viewer?.id === id;
          if (!admin && (!self || b.name !== undefined || b.born !== undefined || b.role !== undefined)) return sendJson(res, 403, { error: 'only an admin changes this' });
          if (b.born != null && !isoDate(b.born)) return sendJson(res, 400, { error: 'born must be YYYY-MM-DD' });
          if (b.role !== undefined && !ROLES.includes(b.role)) return sendJson(res, 400, { error: `role must be one of ${ROLES.join(', ')}` });
          if (b.role !== undefined && b.role !== 'admin' && lastAdmin(id)) return sendJson(res, 409, { error: 'the family needs at least one admin' });
          return sendJson(res, 200, base.updatePerson(id, { name: b.name !== undefined ? str(b.name, 80) ?? undefined : undefined, born: b.born, color: b.color !== undefined ? str(b.color, 20) : undefined, aliases: typeof b.aliases === 'string' || b.aliases === null ? b.aliases : undefined, role: b.role }));
        }
        if (!mm[2] && m === 'DELETE') {
          if (!admin) return sendJson(res, 403, { error: 'only an admin removes people' });
          if (lastAdmin(id)) return sendJson(res, 409, { error: 'the family needs at least one admin' });
          // their private events go with them, and their phone's calendars
          for (const e of base.listEvents({ personId: id })) if (e.visibility === 'owner') base.deleteEvent(e.id);
          base.removeNotesOf(id);
          const acct = base.davAccount(id);
          if (acct) await calendar?.dropUser(acct.user);
          const ok = base.removePerson(id);
          base.markAllEventsDirty();
          kick();
          return sendJson(res, 200, { ok });
        }
        return send(res, 405, 'method not allowed', { 'Content-Type': 'text/plain' });
      }

      // Ask (M2): a question answered from the archive, with the documents cited
      if (p === '/api/ask') {
        if (m !== 'POST') return send(res, 405, 'method not allowed', { Allow: 'POST', 'Content-Type': 'text/plain' });
        const b = await jsonBody(req, res, 16 * 1024);
        if (!b) return;
        const personId = str(b.personId, 36);
        if (personId && !store.getPerson(personId)) return sendJson(res, 400, { error: 'unknown person' });
        const r = await withPurpose('ask', () => ask({ store, search, config, deps, question: b.question, personId, lang: str(b.lang, 5) }));
        // the asker's own questions are kept for them only
        if (!r.ok) return sendJson(res, r.status, { error: r.error });
        const { ok, trace: how, ...body } = r;
        // the language the answer is in, for reading it aloud
        body.lang = questionLang(b.question) ?? (LANGS.includes(b.lang) ? b.lang : config.lang);
        body.askId = await trace?.recordAsk({
          question: how.question,
          lang: body.lang,
          personId,
          voiceModel: str(b.voiceModel, 60),
          actor: how.actor,
          who: how.who,
          model: how.model,
          prompt: how.prompt,
          answer: body.answer,
          found: body.found,
          advice: body.advice,
          sources: how.sources,
          citations: body.citations.map((c) => ({ n: c.n, id: c.id, title: c.title })),
          ms: body.ms,
          askedBy: viewer?.id ?? null,
        });
        return sendJson(res, 200, body);
      }

      // The questions asked, newest first; the family can forget one or all of them
      if (p === '/api/asks') {
        if (m === 'GET') return sendJson(res, 200, { asks: store.listAsks({ limit: Math.min(500, Number(url.searchParams.get('limit')) || 100) }) });
        if (m === 'DELETE') return sendJson(res, 200, { removed: store.removeAsks() });
        return send(res, 405, 'method not allowed', { Allow: 'GET, DELETE', 'Content-Type': 'text/plain' });
      }
      mm = /^\/api\/asks\/(\d+)$/.exec(p);
      if (mm) {
        if (m === 'DELETE') return sendJson(res, 200, { removed: store.removeAsks(Number(mm[1])) });
        return send(res, 405, 'method not allowed', { Allow: 'DELETE', 'Content-Type': 'text/plain' });
      }

      // Voice: a spoken question to text, an answer to speech
      if (p === '/api/voice/transcribe') {
        if (m !== 'POST') return send(res, 405, 'method not allowed', { Allow: 'POST', 'Content-Type': 'text/plain' });
        const lang = LANGS.includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : config.lang;
        let wav;
        try {
          wav = await readBody(req, WAV_MAX_BYTES);
        } catch (e) {
          return sendJson(res, e?.code === 'ETOOBIG' ? 413 : 400, { error: e?.code === 'ETOOBIG' ? 'recording too long' : 'upload failed' });
        }
        const chk = checkWav(wav);
        if (!chk.ok) return sendJson(res, 400, { error: chk.error });
        const mm = await models();
        const model = voiceModels(config, mm.ok ? mm.models : [], lang).stt;
        if (!model) return sendJson(res, 503, { error: 'no speech recognition model ready' });
        const r = await transcribe({ config, deps, model, wav });
        if (!r.ok) return sendJson(res, 502, { error: r.error });
        return sendJson(res, 200, { text: r.text, model, seconds: chk.seconds, ms: r.ms });
      }
      if (p === '/api/voice/speak') {
        if (m !== 'POST') return send(res, 405, 'method not allowed', { Allow: 'POST', 'Content-Type': 'text/plain' });
        const b = await jsonBody(req, res, 16 * 1024);
        if (!b) return;
        const lang = LANGS.includes(b.lang) ? b.lang : config.lang;
        const text = speakable(b.text, lang);
        if (!text) return sendJson(res, 400, { error: 'text is required' });
        const mm = await models();
        const model = voiceModels(config, mm.ok ? mm.models : [], lang).tts;
        if (!model) return sendJson(res, 503, { error: 'no speech model ready' });
        const r = await speak({ config, deps, model, lang, text });
        if (!r.ok) return sendJson(res, 502, { error: r.error });
        return send(res, 200, r.audio, { 'Content-Type': 'audio/wav' });
      }

      // Documents
      if (p === '/api/documents') {
        if (m === 'GET') {
          const personId = url.searchParams.get('person');
          const state = url.searchParams.get('state');
          const kind = url.searchParams.get('kind');
          const module = url.searchParams.get('module');
          if (module && !MODULE_IDS.includes(module)) return sendJson(res, 400, { error: `module must be one of ${MODULE_IDS.join(', ')}` });
          return sendJson(res, 200, { documents: store.listDocuments({ personId: personId || undefined, state: state || undefined, kind: kind || undefined, module: module || undefined }) });
        }
        if (m === 'POST') {
          // raw body upload: the file bytes, with its name, type and person in headers
          let buffer;
          try {
            buffer = await readBody(req, config.ingest.maxFileBytes + 1024);
          } catch (e) {
            return sendJson(res, e?.code === 'ETOOBIG' ? 413 : 400, { error: e?.code === 'ETOOBIG' ? `larger than ${Math.round(config.ingest.maxFileBytes / 1048576)} MB` : 'upload failed' });
          }
          const name = decodeURIComponent(req.headers['x-file-name'] || 'document');
          const personId = str(req.headers['x-person-id'], 36);
          const r = await ingestor.accept({ buffer, name, type: req.headers['content-type']?.split(';')[0], personId, uploadedBy: viewer });
          if (!r.ok) return sendJson(res, r.status, { error: r.error, ...(r.document ? { document: { id: r.document.id, state: r.document.state, title: r.document.title } } : {}) });
          return sendJson(res, 202, r.document);
        }
        return send(res, 405, 'method not allowed', { Allow: 'GET, POST', 'Content-Type': 'text/plain' });
      }
      mm = /^\/api\/documents\/([0-9a-f-]{36})(?:\/(confirm|reread|original|page-\d+\.jpg|ask|trace))?$/.exec(p);
      if (mm) {
        const id = mm[1];
        const sub = mm[2];
        // a document this person may not see does not exist for them
        if (!store.getDocument(id)) return sendJson(res, 404, { error: 'not found' });
        if (!sub && m === 'GET') return sendJson(res, 200, fullDocument(store, id));
        if (!sub && m === 'PATCH') {
          const b = await jsonBody(req, res);
          if (!b) return;
          const r = applyEdits(store, viewer, id, b);
          await noteEdits(viewer, id, r.changes);
          return sendJson(res, r.status, r.body);
        }
        if (!sub && m === 'DELETE') {
          if (!canEdit(base, viewer, store.getDocument(id))) return sendJson(res, 403, { error: 'only the owner of this document can delete it' });
          // the dates filed from it leave the calendar (and the phones) with it
          for (const e of base.listEvents({ documentId: id })) if (e.source === 'document') base.deleteEvent(e.id);
          kick();
          return sendJson(res, 200, { ok: await ingestor.remove(id) });
        }
        if (sub === 'confirm' && m === 'POST') {
          const b = await jsonBody(req, res);
          if (!b) return;
          const d = store.getDocument(id);
          if (d.state !== 'review' && d.state !== 'filed') return sendJson(res, 409, { error: `document is ${d.state}` });
          const r = applyEdits(store, viewer, id, b);
          if (r.status !== 200) return sendJson(res, r.status, r.body);
          await noteEdits(viewer, id, r.changes);
          const firstFiling = d.state === 'review';
          base.updateDocument(id, { state: 'filed', reviewed_at: new Date(deps.now()).toISOString() });
          // the dates kept in the review become calendar events (a later confirm replaces them only when it sends dates)
          if (firstFiling || Array.isArray(b.dates)) base.replaceDocumentEvents(id, datesToFile(id, b), viewer?.id ?? null);
          kick();
          await noteFiled(viewer, id);
          search?.index(id).catch(() => {});
          // whoever only uploaded it stops seeing it once it is filed
          return sendJson(res, 200, fullDocument(store, id) ?? { id, state: 'filed', hidden: true });
        }
        if (sub === 'reread' && m === 'POST') {
          const d = store.getDocument(id);
          if (!canEdit(base, viewer, d)) return sendJson(res, 403, { error: 'only the owner of this document can have it read again' });
          // what the document was before it is read again: the new reading does not erase it
          await trace?.record({ documentId: id, step: 'reread', actor: 'person', who: whoOf(viewer, 'reviewer'), before: { state: d.state, kind: d.kind, date: d.date, title: d.title, person: personRef(d.personId), values: store.listMeasurements({ documentId: id }).length, readBy: d.readerModel } });
          ingestor.read(id).catch(() => {});
          return sendJson(res, 202, store.getDocument(id));
        }
        if (sub === 'trace' && m === 'GET') return sendJson(res, 200, { decisions: store.listDecisions(id), asks: store.listAsks({ documentId: id, limit: 50 }) });
        if ((sub === 'original' || sub?.startsWith('page-')) && (m === 'GET' || m === 'HEAD')) return serveDocFile(store, res, id, sub);
        return send(res, 405, 'method not allowed', { 'Content-Type': 'text/plain' });
      }

      if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });
      if (m !== 'GET' && m !== 'HEAD') return send(res, 405, 'method not allowed', { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' });
      return serveStatic(res, p);
    } catch (e) {
      console.error(`[http] ${m} ${p}: ${e?.message || e}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
    }
  };
}

/** What review changed in the values table: rows added, removed, and changed (by name). */
export function valuesDiff(before, after) {
  const show = (r) => `${r.name} ${r.value ?? ''}${r.unit ? ` ${r.unit}` : ''}`.trim();
  const byId = new Map(before.map((r) => [r.id, r]));
  const kept = new Set();
  const changed = [];
  const added = [];
  for (const r of after) {
    const old = byId.get(r.id) ?? before.find((x) => !kept.has(x.id) && x.name === r.name);
    if (!old) {
      added.push(show(r));
      continue;
    }
    kept.add(old.id);
    if (show(old) !== show(r) || (old.reference ?? null) !== (r.reference ?? null)) changed.push([show(old), show(r)]);
  }
  const removed = before.filter((r) => !kept.has(r.id)).map(show);
  return { before: { changed: changed.map((c) => c[0]), removed }, after: { changed: changed.map((c) => c[1]), added } };
}
