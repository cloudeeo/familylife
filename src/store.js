// The family's file: people, documents, pages, extracted values and review
// state, in one SQLite database (node:sqlite, no native dependency). Files
// (originals, page images) live next to it, named by document id.
//
// Who may see what is decided here and nowhere else: `store.as(viewer)` is a
// view of the store that only returns what that person may see (section 3 of
// SPEC.md). Routes, Ask and search are handed that view, never the store.

import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { KINDS, ROLES, VISIBILITIES, moduleOf, defaultVisibility } from './modules.js';

export { KINDS };
export const DOC_STATES = ['reading', 'review', 'filed', 'failed'];

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  born TEXT,
  color TEXT,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  state TEXT NOT NULL,
  kind TEXT,
  date TEXT,
  title TEXT,
  issuer TEXT,
  language TEXT,
  text TEXT,
  summary TEXT,
  person_hint TEXT,
  original_name TEXT,
  original_type TEXT,
  original_bytes INTEGER,
  pages INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  reader_model TEXT,
  reader_ms INTEGER,
  reviewed_at TEXT,
  edited_fields TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_person_date ON documents(person_id, date);
CREATE TABLE IF NOT EXISTS pages (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  text TEXT,
  raw TEXT,
  reader_ms INTEGER,
  width INTEGER,
  height INTEGER,
  PRIMARY KEY (document_id, n)
);
CREATE TABLE IF NOT EXISTS measurements (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  date TEXT,
  page INTEGER,
  name TEXT NOT NULL,
  analyte TEXT,
  value TEXT,
  number REAL,
  unit TEXT,
  reference TEXT,
  ref_low REAL,
  ref_high REAL,
  flag TEXT,
  edited INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS measurements_person_analyte ON measurements(person_id, analyte, date);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page INTEGER,
  n INTEGER NOT NULL,
  text TEXT NOT NULL,
  vector BLOB
);
CREATE INDEX IF NOT EXISTS chunks_document ON chunks(document_id);
-- the record of decisions about each document: appended, never changed; gone with the document
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  step TEXT NOT NULL,
  page INTEGER,
  field TEXT,
  actor TEXT NOT NULL,
  who TEXT NOT NULL,
  model_file TEXT,
  model_loaded TEXT,
  prompt TEXT,
  input TEXT,
  before TEXT,
  after TEXT,
  detail TEXT,
  ms INTEGER,
  app_version TEXT
);
CREATE INDEX IF NOT EXISTS decisions_document ON decisions(document_id, id);
-- questions asked, who answered them and from which documents
CREATE TABLE IF NOT EXISTS asks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  question TEXT NOT NULL,
  lang TEXT,
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  voice_model TEXT,
  actor TEXT NOT NULL,
  who TEXT NOT NULL,
  model_file TEXT,
  model_loaded TEXT,
  prompt TEXT,
  answer TEXT,
  found INTEGER NOT NULL DEFAULT 0,
  advice INTEGER NOT NULL DEFAULT 0,
  sources TEXT,
  citations TEXT,
  ms INTEGER,
  app_version TEXT
);
-- which documents each answer used (sources) and cited; rows go with the document, the question stays
CREATE TABLE IF NOT EXISTS ask_documents (
  ask_id INTEGER NOT NULL REFERENCES asks(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  cited INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ask_id, document_id)
);
CREATE INDEX IF NOT EXISTS ask_documents_document ON ask_documents(document_id);
-- signed-in devices: only the SHA-256 of the cookie's token is kept
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created TEXT NOT NULL,
  seen TEXT NOT NULL,
  agent TEXT
);
-- shared screens (the kitchen iPad): a device cookie that shows what the whole family may see
CREATE TABLE IF NOT EXISTS consoles (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created TEXT NOT NULL,
  created_by TEXT,
  seen TEXT NOT NULL
);
`;

const nowIso = () => new Date().toISOString();

/** The avatar colours, in the order people are added (the page uses the same list). */
export const PERSON_COLORS = ['#2f6fed', '#d9480f', '#2b8a3e', '#862e9c', '#c92a2a', '#0b7285'];

export class Store {
  /** @param {string} file  path of the database, or ':memory:' */
  constructor(file = ':memory:') {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    // v0.1.1: the original's SHA-256, to refuse the same file twice (also on databases made before it)
    const cols = this.db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
    if (!cols.includes('sha256')) this.db.exec('ALTER TABLE documents ADD COLUMN sha256 TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS documents_sha256 ON documents(sha256)');
    // M2: what the family calls a person ("nonna", "grandma"), so questions can say it
    const pcols = this.db.prepare('PRAGMA table_info(people)').all().map((c) => c.name);
    if (!pcols.includes('aliases')) this.db.exec('ALTER TABLE people ADD COLUMN aliases TEXT');
    // FamilyLife M0: roles and sign-in per person; module, visibility and uploader per document; who asked
    for (const [col, def] of [['role', "TEXT NOT NULL DEFAULT 'adult'"], ['pin_hash', 'TEXT'], ['pin_failures', 'INTEGER NOT NULL DEFAULT 0'], ['pin_locked_until', 'TEXT']]) {
      if (!pcols.includes(col)) this.db.exec(`ALTER TABLE people ADD COLUMN ${col} ${def}`);
    }
    // an archive from HealthFile: whoever is under 18 today starts as a child, so the parents keep seeing their records
    if (!pcols.includes('role')) {
      const limit = new Date();
      limit.setUTCFullYear(limit.getUTCFullYear() - 18);
      this.db.prepare("UPDATE people SET role = 'child' WHERE born IS NOT NULL AND born > ?").run(limit.toISOString().slice(0, 10));
    }
    for (const [col, def] of [['module', 'TEXT'], ['visibility', 'TEXT'], ['uploaded_by', 'TEXT']]) {
      if (!cols.includes(col)) this.db.exec(`ALTER TABLE documents ADD COLUMN ${col} ${def}`);
    }
    // documents from before modules (HealthFile): their module from their kind, the module's default visibility
    for (const d of this.db.prepare('SELECT id, kind FROM documents WHERE module IS NULL OR visibility IS NULL').all()) {
      this.db.prepare('UPDATE documents SET module = COALESCE(module, ?), visibility = COALESCE(visibility, ?) WHERE id = ?').run(moduleOf(d.kind ?? 'other'), d.kind ? defaultVisibility(d.kind) : 'owner', d.id);
    }
    const acols = this.db.prepare('PRAGMA table_info(asks)').all().map((c) => c.name);
    if (!acols.includes('asked_by')) this.db.exec('ALTER TABLE asks ADD COLUMN asked_by TEXT');
    // a sign-in on a shared console ends by itself
    const scols = this.db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
    if (!scols.includes('expires')) this.db.exec('ALTER TABLE sessions ADD COLUMN expires TEXT');
  }

  /**
   * The store as one person sees it. `null` (sign-in off) sees everything.
   * @param {{ id: string, role: string } | null} viewer
   */
  as(viewer) {
    return viewer ? new ScopedStore(this, viewer) : this;
  }

  close() {
    this.db.close();
  }

  // People -------------------------------------------------------------------

  listPeople() {
    return this.db.prepare(`SELECT ${PERSON_COLS} FROM people ORDER BY created`).all().map(rowToPerson);
  }

  getPerson(id) {
    const p = this.db.prepare(`SELECT ${PERSON_COLS} FROM people WHERE id = ?`).get(id);
    return p ? rowToPerson(p) : null;
  }

  addPerson({ name, born = null, color = null, aliases = null, role = 'adult' }) {
    // no colour given (the API, the corpus scripts): the next one of the page's palette
    if (!color) color = PERSON_COLORS[this.listPeople().length % PERSON_COLORS.length];
    if (!ROLES.includes(role)) role = 'adult';
    const p = { id: randomUUID(), name: String(name).trim(), born, color, aliases: cleanAliases(aliases), role, created: nowIso() };
    this.db.prepare('INSERT INTO people (id, name, born, color, aliases, role, created) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.id, p.name, p.born, p.color, p.aliases, p.role, p.created);
    return this.getPerson(p.id);
  }

  updatePerson(id, { name, born, color, aliases, role }) {
    const cur = this.getPerson(id);
    if (!cur) return null;
    const next = { name: name ?? cur.name, born: born === undefined ? cur.born : born, color: color === undefined ? cur.color : color, aliases: aliases === undefined ? cur.aliases : cleanAliases(aliases), role: ROLES.includes(role) ? role : cur.role };
    this.db.prepare('UPDATE people SET name = ?, born = ?, color = ?, aliases = ?, role = ? WHERE id = ?').run(next.name, next.born, next.color, next.aliases, next.role, id);
    return this.getPerson(id);
  }

  // Sign-in --------------------------------------------------------------------

  /** The stored PIN hash and the lock state of a person (never sent to the page). */
  pinState(id) {
    const r = this.db.prepare('SELECT pin_hash AS pinHash, pin_failures AS failures, pin_locked_until AS lockedUntil FROM people WHERE id = ?').get(id);
    return r ?? null;
  }

  setPinHash(id, pinHash) {
    this.db.prepare('UPDATE people SET pin_hash = ?, pin_failures = 0, pin_locked_until = NULL WHERE id = ?').run(pinHash, id);
    // a new PIN signs the person out everywhere else
    this.db.prepare('DELETE FROM sessions WHERE person_id = ?').run(id);
  }

  notePinResult(id, ok, lockedUntil = null) {
    if (ok) this.db.prepare('UPDATE people SET pin_failures = 0, pin_locked_until = NULL WHERE id = ?').run(id);
    else this.db.prepare('UPDATE people SET pin_failures = pin_failures + 1, pin_locked_until = ? WHERE id = ?').run(lockedUntil, id);
  }

  /** `expires` (ISO time): the session ends then whatever happens, as on a shared console. */
  createSession(personId, token, agent = null, expires = null) {
    const t = nowIso();
    this.db.prepare('INSERT INTO sessions (token_hash, person_id, created, seen, agent, expires) VALUES (?, ?, ?, ?, ?, ?)').run(hashToken(token), personId, t, t, agent ? String(agent).slice(0, 200) : null, expires);
  }

  /** The person signed in with this token, or null; marks the session as seen. */
  sessionPerson(token, now = Date.now()) {
    if (!token) return null;
    const h = hashToken(token);
    const r = this.db.prepare('SELECT person_id AS personId, expires FROM sessions WHERE token_hash = ?').get(h);
    if (!r) return null;
    if (r.expires && Date.parse(r.expires) <= now) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
      return null;
    }
    this.db.prepare('UPDATE sessions SET seen = ? WHERE token_hash = ?').run(nowIso(), h);
    return this.getPerson(r.personId);
  }

  // Consoles: shared screens -------------------------------------------------------

  createConsole({ name, token, createdBy = null }) {
    const c = { id: randomUUID(), name: String(name).trim().slice(0, 40) || 'Console', created: nowIso() };
    this.db.prepare('INSERT INTO consoles (id, token_hash, name, created, created_by, seen) VALUES (?, ?, ?, ?, ?, ?)').run(c.id, hashToken(token), c.name, c.created, createdBy, c.created);
    return c;
  }

  /** The console this device cookie belongs to, or null; marks it as seen. */
  consoleByToken(token) {
    if (!token) return null;
    const h = hashToken(token);
    const c = this.db.prepare('SELECT id, name, created, seen FROM consoles WHERE token_hash = ?').get(h);
    if (!c) return null;
    this.db.prepare('UPDATE consoles SET seen = ? WHERE id = ?').run(nowIso(), c.id);
    return { ...c };
  }

  listConsoles() {
    return this.db.prepare('SELECT id, name, created, created_by AS createdBy, seen FROM consoles ORDER BY created').all().map((c) => ({ ...c }));
  }

  removeConsole(id) {
    return this.db.prepare('DELETE FROM consoles WHERE id = ?').run(id).changes;
  }

  removeSession(token) {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }

  removePerson(id) {
    return this.db.prepare('DELETE FROM people WHERE id = ?').run(id).changes > 0;
  }

  // Documents ----------------------------------------------------------------

  /** A document with this original file, if any. */
  findBySha256(sha256) {
    const d = this.db.prepare('SELECT id FROM documents WHERE sha256 = ? LIMIT 1').get(sha256);
    return d ? this.getDocument(d.id) : null;
  }

  /** The original file's SHA-256 (not part of the document as the API sends it). */
  documentSha256(id) {
    return this.db.prepare('SELECT sha256 FROM documents WHERE id = ?').get(id)?.sha256 ?? null;
  }

  createDocument({ originalName, originalType, originalBytes, personId = null, sha256 = null, uploadedBy = null }) {
    const t = nowIso();
    // until it is read, a document is as private as a health record
    const d = { id: randomUUID(), state: 'reading', original_name: originalName, original_type: originalType, original_bytes: originalBytes, person_id: personId, created: t, updated: t };
    this.db
      .prepare("INSERT INTO documents (id, person_id, state, original_name, original_type, original_bytes, sha256, uploaded_by, visibility, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'owner', ?, ?)")
      .run(d.id, d.person_id, d.state, d.original_name, d.original_type, d.original_bytes, sha256, uploadedBy, d.created, d.updated);
    return this.getDocument(d.id);
  }

  getDocument(id) {
    const d = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    return d ? rowToDoc(d) : null;
  }

  /** @param {{ personId?, state?, kind?, module?, limit? }} f */
  listDocuments({ personId, state, kind, module, limit = 500 } = {}, scope = null) {
    const where = scope ? [scope.sql] : [];
    const args = scope ? [...scope.args] : [];
    if (module) {
      where.push('module = ?');
      args.push(module);
    }
    if (personId) {
      where.push('person_id = ?');
      args.push(personId);
    }
    if (state) {
      where.push('state = ?');
      args.push(state);
    }
    if (kind) {
      where.push('kind = ?');
      args.push(kind);
    }
    const sql = `SELECT * FROM documents d${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY COALESCE(date, substr(created, 1, 10)) DESC, created DESC LIMIT ?`;
    return this.db.prepare(sql).all(...args, limit).map(rowToDoc);
  }

  /** Set columns of a document (only known ones), bumping `updated`. */
  updateDocument(id, fields) {
    const allowed = ['person_id', 'state', 'kind', 'module', 'visibility', 'date', 'title', 'issuer', 'language', 'text', 'summary', 'person_hint', 'pages', 'error', 'reader_model', 'reader_ms', 'reviewed_at', 'edited_fields'];
    if ('visibility' in fields && !VISIBILITIES.includes(fields.visibility)) throw new Error('unknown visibility');
    const cols = [];
    const vals = [];
    for (const [k, v] of Object.entries(fields)) {
      if (!allowed.includes(k)) continue;
      cols.push(`${k} = ?`);
      vals.push(k === 'edited_fields' && v != null && typeof v !== 'string' ? JSON.stringify(v) : v);
    }
    if (!cols.length) return this.getDocument(id);
    cols.push('updated = ?');
    vals.push(nowIso());
    this.db.prepare(`UPDATE documents SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getDocument(id);
  }

  removeDocument(id) {
    return this.db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes > 0;
  }

  // Pages --------------------------------------------------------------------

  putPage(documentId, n, { text = null, raw = null, readerMs = null, width = null, height = null }) {
    this.db
      .prepare('INSERT INTO pages (document_id, n, text, raw, reader_ms, width, height) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(document_id, n) DO UPDATE SET text = excluded.text, raw = excluded.raw, reader_ms = excluded.reader_ms, width = excluded.width, height = excluded.height')
      .run(documentId, n, text, raw == null ? null : typeof raw === 'string' ? raw : JSON.stringify(raw), readerMs, width, height);
  }

  listPages(documentId) {
    return this.db.prepare('SELECT n, text, raw, reader_ms AS readerMs, width, height FROM pages WHERE document_id = ? ORDER BY n').all(documentId).map((p) => ({ ...p, raw: p.raw ? safeJson(p.raw) : null }));
  }

  // Measurements and items ---------------------------------------------------

  replaceMeasurements(documentId, rows) {
    const doc = this.getDocument(documentId);
    const del = this.db.prepare('DELETE FROM measurements WHERE document_id = ?');
    const ins = this.db.prepare('INSERT INTO measurements (id, document_id, person_id, date, page, name, analyte, value, number, unit, reference, ref_low, ref_high, flag, edited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      del.run(documentId);
      for (const r of rows) {
        ins.run(r.id ?? randomUUID(), documentId, doc?.personId ?? null, doc?.date ?? null, r.page ?? null, r.name, r.analyte ?? null, r.value ?? null, r.number ?? null, r.unit ?? null, r.reference ?? null, r.refLow ?? null, r.refHigh ?? null, r.flag ?? null, r.edited ? 1 : 0);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Keep measurements' person and date in step with their document. */
  syncMeasurements(documentId) {
    const d = this.getDocument(documentId);
    if (!d) return;
    this.db.prepare('UPDATE measurements SET person_id = ?, date = ? WHERE document_id = ?').run(d.personId, d.date, documentId);
  }

  listMeasurements({ documentId, personId, analyte } = {}, scope = null) {
    const where = scope ? [`document_id IN (SELECT d.id FROM documents d WHERE ${scope.sql})`] : [];
    const args = scope ? [...scope.args] : [];
    if (documentId) {
      where.push('document_id = ?');
      args.push(documentId);
    }
    if (personId) {
      where.push('person_id = ?');
      args.push(personId);
    }
    if (analyte) {
      where.push('analyte = ?');
      args.push(analyte);
    }
    return this.db
      .prepare(`SELECT id, document_id AS documentId, person_id AS personId, date, page, name, analyte, value, number, unit, reference, ref_low AS refLow, ref_high AS refHigh, flag, edited FROM measurements${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY date, rowid`)
      .all(...args)
      .map((m) => ({ ...m, edited: !!m.edited }));
  }

  /** Latest value per analyte for a person, with how many points exist. */
  analyteSummary(personId, scope = null) {
    const vis = scope ? ` AND document_id IN (SELECT d.id FROM documents d WHERE ${scope.sql})` : '';
    const vargs = scope ? scope.args : [];
    return this.db
      .prepare(
        `SELECT analyte, COUNT(*) AS points, MIN(date) AS first, MAX(date) AS last
         FROM measurements WHERE person_id = ? AND analyte IS NOT NULL AND number IS NOT NULL${vis} GROUP BY analyte ORDER BY analyte`,
      )
      .all(personId, ...vargs)
      .map((row) => {
        const latest = this.db.prepare(`SELECT value, number, unit, reference, ref_low AS refLow, ref_high AS refHigh, flag, document_id AS documentId, date FROM measurements WHERE person_id = ? AND analyte = ? AND number IS NOT NULL${vis} ORDER BY date DESC LIMIT 1`).get(personId, row.analyte, ...vargs);
        return { ...row, latest };
      });
  }

  replaceItems(documentId, kind, list) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM items WHERE document_id = ? AND kind = ?').run(documentId, kind);
      const ins = this.db.prepare('INSERT INTO items (id, document_id, kind, data) VALUES (?, ?, ?, ?)');
      for (const it of list) ins.run(randomUUID(), documentId, kind, JSON.stringify(it));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  listItems(documentId, kind) {
    const rows = kind
      ? this.db.prepare('SELECT id, kind, data FROM items WHERE document_id = ? AND kind = ?').all(documentId, kind)
      : this.db.prepare('SELECT id, kind, data FROM items WHERE document_id = ?').all(documentId);
    return rows.map((r) => ({ id: r.id, kind: r.kind, ...safeJson(r.data) }));
  }

  // Chunks -------------------------------------------------------------------

  replaceChunks(documentId, chunks) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM chunks WHERE document_id = ?').run(documentId);
      const ins = this.db.prepare('INSERT INTO chunks (id, document_id, page, n, text, vector) VALUES (?, ?, ?, ?, ?, ?)');
      chunks.forEach((c, i) => ins.run(randomUUID(), documentId, c.page ?? null, i, c.text, c.vector ? Buffer.from(new Float32Array(c.vector).buffer) : null));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  listChunks({ personId } = {}, scope = null) {
    const where = ['d.state = ?'];
    const args = ['filed'];
    if (personId) {
      where.push('d.person_id = ?');
      args.push(personId);
    }
    if (scope) {
      where.push(scope.sql);
      args.push(...scope.args);
    }
    const rows = this.db.prepare(`SELECT c.id, c.document_id AS documentId, c.page, c.n, c.text, c.vector FROM chunks c JOIN documents d ON d.id = c.document_id WHERE ${where.join(' AND ')}`).all(...args);
    return rows.map((r) => ({ ...r, vector: r.vector ? new Float32Array(r.vector.buffer, r.vector.byteOffset, r.vector.byteLength / 4) : null }));
  }

  // Decisions and questions --------------------------------------------------

  /**
   * One decision about a document.
   * @param {{ documentId: string, step: string, actor: 'model'|'rule'|'person'|'app', who: string, page?, field?, modelFile?, modelLoaded?, prompt?, input?, before?, after?, detail?, ms?, appVersion? }} d
   */
  addDecision(d) {
    const j = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
    const r = this.db
      .prepare('INSERT INTO decisions (document_id, at, step, page, field, actor, who, model_file, model_loaded, prompt, input, before, after, detail, ms, app_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(d.documentId, d.at ?? nowIso(), d.step, d.page ?? null, d.field ?? null, d.actor, d.who ?? d.model ?? '?', d.modelFile ?? null, d.modelLoaded ?? null, d.prompt ?? null, d.input ?? null, j(d.before), j(d.after), j(d.detail), d.ms ?? null, d.appVersion ?? null);
    return Number(r.lastInsertRowid);
  }

  listDecisions(documentId) {
    return this.db
      .prepare('SELECT id, at, step, page, field, actor, who, model_file AS modelFile, model_loaded AS modelLoaded, prompt, input, before, after, detail, ms, app_version AS appVersion FROM decisions WHERE document_id = ? ORDER BY id')
      .all(documentId)
      .map((r) => ({ ...r, before: r.before == null ? null : safeJson(r.before), after: r.after == null ? null : safeJson(r.after), detail: r.detail == null ? null : safeJson(r.detail) }));
  }

  /**
   * One question and its answer.
   * @param {{ question, lang?, personId?, voiceModel?, actor, who, modelFile?, modelLoaded?, prompt?, answer?, found?, advice?, sources?: {id: string}[], citations?: {id: string}[], ms?, appVersion? }} a
   */
  addAsk(a) {
    const sources = a.sources ?? [];
    const cited = new Set((a.citations ?? []).map((c) => c.id));
    this.db.exec('BEGIN');
    try {
      const r = this.db
        .prepare('INSERT INTO asks (at, question, lang, person_id, voice_model, actor, who, model_file, model_loaded, prompt, answer, found, advice, sources, citations, ms, app_version, asked_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(a.at ?? nowIso(), a.question, a.lang ?? null, a.personId ?? null, a.voiceModel ?? null, a.actor, a.who, a.modelFile ?? null, a.modelLoaded ?? null, a.prompt ?? null, a.answer ?? null, a.found ? 1 : 0, a.advice ? 1 : 0, JSON.stringify(sources), JSON.stringify(a.citations ?? []), a.ms ?? null, a.appVersion ?? null, a.askedBy ?? null);
      const id = Number(r.lastInsertRowid);
      const ins = this.db.prepare('INSERT OR IGNORE INTO ask_documents (ask_id, document_id, cited) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM documents WHERE id = ?)');
      for (const docId of new Set([...sources.map((s) => s.id), ...cited])) ins.run(id, docId, cited.has(docId) ? 1 : 0, docId);
      this.db.exec('COMMIT');
      return id;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Questions, newest first; with documentId, only those that used that document; with askedBy, only that person's. */
  listAsks({ documentId = null, limit = 100, askedBy = null } = {}) {
    const cols = 'a.id, a.at, a.question, a.lang, a.person_id AS personId, a.voice_model AS voiceModel, a.actor, a.who, a.model_file AS modelFile, a.model_loaded AS modelLoaded, a.prompt, a.answer, a.found, a.advice, a.sources, a.citations, a.ms, a.app_version AS appVersion, a.asked_by AS askedBy';
    const by = askedBy ? ' AND a.asked_by = ?' : '';
    const bargs = askedBy ? [askedBy] : [];
    const rows = documentId
      ? this.db.prepare(`SELECT ${cols}, ad.cited FROM asks a JOIN ask_documents ad ON ad.ask_id = a.id WHERE ad.document_id = ?${by} ORDER BY a.id DESC LIMIT ?`).all(documentId, ...bargs, limit)
      : this.db.prepare(`SELECT ${cols} FROM asks a WHERE 1 = 1${by} ORDER BY a.id DESC LIMIT ?`).all(...bargs, limit);
    return rows.map((r) => ({ ...r, found: !!r.found, advice: !!r.advice, ...(r.cited === undefined ? {} : { cited: !!r.cited }), sources: safeJson(r.sources) ?? [], citations: safeJson(r.citations) ?? [] }));
  }

  /** Forget questions: one, or all of them (with askedBy, only that person's). */
  removeAsks(id = null, askedBy = null) {
    if (askedBy) return id == null ? this.db.prepare('DELETE FROM asks WHERE asked_by = ?').run(askedBy).changes : this.db.prepare('DELETE FROM asks WHERE id = ? AND asked_by = ?').run(id, askedBy).changes;
    return id == null ? this.db.prepare('DELETE FROM asks').run().changes : this.db.prepare('DELETE FROM asks WHERE id = ?').run(id).changes;
  }

  counts(scope = null) {
    const w = scope ? ` WHERE ${scope.sql}` : '';
    const a = scope ? scope.args : [];
    const docs = this.db.prepare(`SELECT state, COUNT(*) AS n FROM documents d${w} GROUP BY state`).all(...a);
    return {
      people: this.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,
      documents: Object.fromEntries(docs.map((r) => [r.state, r.n])),
      measurements: scope ? this.db.prepare(`SELECT COUNT(*) AS n FROM measurements WHERE document_id IN (SELECT d.id FROM documents d${w})`).get(...a).n : this.db.prepare('SELECT COUNT(*) AS n FROM measurements').get().n,
    };
  }

  /**
   * The dates read from documents (payments due, appointments, expiries, trips) between
   * `from` and `to` (YYYY-MM-DD, both included), soonest first. Documents still to be
   * confirmed count too, marked by their state.
   */
  upcomingDates({ from, to, limit = 50 }, scope = null) {
    const w = scope ? ` AND ${scope.sql}` : '';
    const rows = this.db
      .prepare(
        `SELECT i.data, d.id AS documentId, d.title, d.person_id AS personId, d.module, d.state
         FROM items i JOIN documents d ON d.id = i.document_id
         WHERE i.kind = 'date' AND d.state IN ('review', 'filed')
           AND json_extract(i.data, '$.date') BETWEEN ? AND ?${w}
         ORDER BY json_extract(i.data, '$.date'), json_extract(i.data, '$.time') LIMIT ?`,
      )
      .all(from, to, ...(scope?.args ?? []), limit);
    return rows.map(({ data, ...r }) => {
      const it = safeJson(data) ?? {};
      return { date: it.date, time: it.time ?? null, type: it.type ?? 'other', what: it.what ?? null, ...r };
    });
  }

  /** Whether `viewer` may see document `id` (null viewer: yes). */
  canSee(viewer, id) {
    if (!viewer) return !!this.db.prepare('SELECT 1 FROM documents WHERE id = ?').get(id);
    const s = visibilityScope(viewer);
    return !!this.db.prepare(`SELECT 1 FROM documents d WHERE d.id = ? AND ${s.sql}`).get(id, ...s.args);
  }
}

/**
 * The rule of section 3, as an SQL condition on `documents d`:
 * - a document visible to the family: everyone;
 * - visible to adults: admins and adults;
 * - visible to its owner: the person it belongs to, and the adults when it belongs to a child;
 * - the person who uploaded it, until the document is confirmed (state 'filed'): so an upload can be
 *   reviewed, but scanning someone else's document does not open it for good;
 * - adults, for a document that has no owner yet.
 * An admin manages people and settings; being admin does not open other adults' private documents.
 */
export function visibilityScope(viewer) {
  // a shared console with nobody signed in: only what the whole family may see
  if (viewer.role === 'console') return { sql: "d.visibility = 'family'", args: [] };
  const adult = viewer.role === 'admin' || viewer.role === 'adult';
  if (!adult) {
    return { sql: "(d.visibility = 'family' OR d.person_id = ? OR (d.uploaded_by = ? AND d.state <> 'filed'))", args: [viewer.id, viewer.id] };
  }
  return {
    sql: "(d.visibility IN ('family', 'adults') OR d.person_id = ? OR (d.uploaded_by = ? AND d.state <> 'filed') OR d.person_id IS NULL OR (d.visibility = 'owner' AND d.person_id IN (SELECT id FROM people WHERE role = 'child')))",
    args: [viewer.id, viewer.id],
  };
}

/** The store seen by one person: every read goes through `visibilityScope`. */
class ScopedStore {
  constructor(store, viewer) {
    this.base = store;
    this.viewer = viewer;
    this.scope = visibilityScope(viewer);
    this.db = store.db;
  }
  // people are not secret inside the family: names and colours are shown to everyone signed in
  listPeople() {
    return this.base.listPeople();
  }
  getPerson(id) {
    return this.base.getPerson(id);
  }
  getDocument(id) {
    return this.base.canSee(this.viewer, id) ? this.base.getDocument(id) : null;
  }
  findBySha256(sha256) {
    const d = this.base.findBySha256(sha256);
    return d && this.base.canSee(this.viewer, d.id) ? d : null;
  }
  listDocuments(f = {}) {
    return this.base.listDocuments(f, this.scope);
  }
  listPages(id) {
    return this.base.canSee(this.viewer, id) ? this.base.listPages(id) : [];
  }
  listMeasurements(f = {}) {
    return this.base.listMeasurements(f, this.scope);
  }
  analyteSummary(personId) {
    return this.base.analyteSummary(personId, this.scope);
  }
  listItems(id, kind) {
    return this.base.canSee(this.viewer, id) ? this.base.listItems(id, kind) : [];
  }
  listChunks(f = {}) {
    return this.base.listChunks(f, this.scope);
  }
  listDecisions(id) {
    return this.base.canSee(this.viewer, id) ? this.base.listDecisions(id) : [];
  }
  // each person sees and forgets only their own questions
  listAsks(f = {}) {
    return this.base.listAsks({ ...f, askedBy: this.viewer.id });
  }
  removeAsks(id = null) {
    return this.base.removeAsks(id, this.viewer.id);
  }
  counts() {
    return this.base.counts(this.scope);
  }
  upcomingDates(f) {
    return this.base.upcomingDates(f, this.scope);
  }
  documentSha256(id) {
    return this.base.canSee(this.viewer, id) ? this.base.documentSha256(id) : null;
  }
}

const PERSON_COLS = 'id, name, born, color, aliases, role, created, pin_hash IS NOT NULL AS has_pin';
function rowToPerson(p) {
  return { id: p.id, name: p.name, born: p.born, color: p.color, aliases: p.aliases, role: p.role, hasPin: !!p.has_pin, created: p.created };
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** "nonna, Grandma ,mamie" -> "nonna, Grandma, mamie" (at most 8 names, 120 characters), or null. */
export function cleanAliases(v) {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((x) => String(x).trim().slice(0, 30))
    .filter(Boolean)
    .slice(0, 8);
  return list.length ? list.join(', ').slice(0, 120) : null;
}

function rowToDoc(d) {
  return {
    id: d.id,
    personId: d.person_id,
    state: d.state,
    kind: d.kind,
    module: d.module,
    visibility: d.visibility,
    uploadedBy: d.uploaded_by,
    date: d.date,
    title: d.title,
    issuer: d.issuer,
    language: d.language,
    text: d.text,
    summary: d.summary,
    personHint: d.person_hint,
    originalName: d.original_name,
    originalType: d.original_type,
    originalBytes: d.original_bytes,
    pages: d.pages,
    error: d.error,
    readerModel: d.reader_model,
    readerMs: d.reader_ms,
    reviewedAt: d.reviewed_at,
    editedFields: d.edited_fields ? safeJson(d.edited_fields) : null,
    created: d.created,
    updated: d.updated,
  };
}
