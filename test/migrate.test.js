// A HealthFile database opened by FamilyLife: people get roles (minors become
// children), documents get their module and the module's default visibility,
// and nothing that was there is lost.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';

test('a HealthFile archive is migrated in place', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'familylife-migrate-'));
  const file = join(dir, 'healthfile.db');
  try {
    // the two tables as HealthFile v0.1 made them (the rest are created by the store)
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT NOT NULL, born TEXT, color TEXT, created TEXT NOT NULL, aliases TEXT);
      CREATE TABLE documents (id TEXT PRIMARY KEY, person_id TEXT, state TEXT NOT NULL, kind TEXT, date TEXT, title TEXT, issuer TEXT, language TEXT, text TEXT, summary TEXT, person_hint TEXT,
        original_name TEXT, original_type TEXT, original_bytes INTEGER, pages INTEGER NOT NULL DEFAULT 0, error TEXT, reader_model TEXT, reader_ms INTEGER, reviewed_at TEXT, edited_fields TEXT,
        created TEXT NOT NULL, updated TEXT NOT NULL, sha256 TEXT);
      INSERT INTO people VALUES ('p-adult', 'Marco Demo', '1979-03-14', '#2f6fed', '2026-11-01T00:00:00Z', 'papà');
      INSERT INTO people VALUES ('p-child', 'Tommaso Demo', '2014-06-21', '#d9480f', '2026-11-01T00:00:01Z', NULL);
      INSERT INTO people VALUES ('p-nodate', 'Adele Demo', NULL, '#2b8a3e', '2026-11-01T00:00:02Z', 'nonna');
      INSERT INTO documents (id, person_id, state, kind, date, title, created, updated, pages) VALUES ('d-lab', 'p-adult', 'filed', 'lab_report', '2026-09-01', 'Esami', 'x', 'x', 1);
      INSERT INTO documents (id, person_id, state, kind, date, title, created, updated, pages) VALUES ('d-ped', 'p-child', 'filed', 'letter', '2025-10-07', 'Pediatra', 'x', 'x', 1);
      INSERT INTO documents (id, person_id, state, kind, created, updated) VALUES ('d-reading', NULL, 'reading', NULL, 'x', 'x');
    `);
    old.close();

    const s = new Store(file);
    const roles = Object.fromEntries(s.listPeople().map((p) => [p.id, p.role]));
    assert.deepEqual(roles, { 'p-adult': 'adult', 'p-child': 'child', 'p-nodate': 'adult' });
    assert.equal(s.getPerson('p-adult').aliases, 'papà');
    assert.ok(s.listPeople().every((p) => !p.hasPin), 'nobody has a PIN: the first visitor sets up the admin');
    const lab = s.getDocument('d-lab');
    assert.equal(lab.module, 'health');
    assert.equal(lab.visibility, 'owner');
    assert.equal(lab.title, 'Esami');
    assert.equal(s.getDocument('d-reading').visibility, 'owner', 'a document not read yet is private');
    // the parent sees the child's record, not the other way round
    assert.ok(s.as({ id: 'p-adult', role: 'adult' }).getDocument('d-ped'));
    assert.equal(s.as({ id: 'p-child', role: 'child' }).getDocument('d-lab'), null);
    // opening it again changes nothing (a role set by hand is not reset)
    s.updatePerson('p-child', { role: 'adult' });
    s.close();
    const again = new Store(file);
    assert.equal(again.getPerson('p-child').role, 'adult');
    again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
