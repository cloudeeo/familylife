// Entry point: config, store, ingestor, HTTP server. `startServer` is used
// by the tests too. In mock mode (MOCK=1) no qvac serve is needed: the
// reader answers from the synthetic corpus, and the family of the corpus is
// created on first start so the page has something to show.

import http from 'node:http';
import { join } from 'node:path';
import { mkdirSync, chmodSync } from 'node:fs';
import { loadConfig } from './config.js';
import { realDeps } from './deps.js';
import { Store } from './store.js';
import { SlotQueue } from './llm/queue.js';
import { Ingestor } from './ingest/pipeline.js';
import { Search } from './search.js';
import { createHandler, ROOT } from './app.js';
import { Trace, Models, appVersion } from './trace.js';
import { CalDav } from './calendar/caldav.js';
import { CalendarSync } from './calendar/sync.js';
import { Ops, loadOpsToken } from './ops.js';

/** The PIN of every person of the fictional family in mock mode (public on purpose: it is printed on the sign-in page). */
export const DEMO_PIN = '1234';

export async function startServer(env = process.env, { log = console.log } = {}) {
  const config = loadConfig(env);
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(config.dataDir, 0o700);
  } catch {
    /* not ours to change */
  }
  let deps;
  if (config.mock) {
    const { mockDeps } = await import('./mock/deps.js');
    deps = mockDeps({ readerMs: Number(env.MOCK_READER_MS ?? 1200), noise: Number(env.MOCK_NOISE ?? 0.1) });
  } else {
    deps = realDeps();
  }
  const store = new Store(env.DB_FILE || join(config.dataDir, 'familylife.db'));
  if (config.mock && !store.listPeople().length && env.MOCK_SEED !== '0') {
    const { loadTruth } = await import('./mock/deps.js');
    const colors = ['#2f6fed', '#d9480f', '#2b8a3e', '#862e9c'];
    // the fictional family signs in with the PIN printed on the demo's sign-in page
    const { hashPin } = await import('./auth.js');
    const pin = hashPin(DEMO_PIN);
    loadTruth().family.people.forEach((p, i) => {
      const x = store.addPerson({ name: p.name, born: p.born, color: colors[i % colors.length], role: i === 0 ? 'admin' : ageOn(p.born, deps.now()) < 18 ? 'child' : 'adult' });
      store.setPinHash(x.id, pin);
    });
  }
  // the cockpit: what happens inside, for qvac-dashboard (GET /api/ops, with the token from its file)
  const ops = new Ops({ now: () => deps.now(), version: appVersion(ROOT) });
  deps.fetch = ops.wrapFetch(deps.fetch, config.qvac.baseUrl);
  const opsToken = env.OPS === '0' ? null : loadOpsToken(env.OPS_TOKEN_FILE || join(config.dataDir, 'ops-token'));
  const queue = new SlotQueue({ maxWaiting: 50, waitMs: 30 * 60_000 });
  // the record of decisions: versions stamped on every row (TRACE=0 turns it off)
  const trace = env.TRACE === '0' ? null : new Trace({ store, models: new Models({ qvac: config.qvac, deps, serveConfig: config.qvac.serveConfig }), version: appVersion(ROOT), log });
  const ingestor = new Ingestor({ store, config, deps, queue, trace, log, ops });
  const search = new Search({ store, config, deps, trace, log });
  // the calendar: in FamilyLife always, written to Radicale for the phones when CALDAV_URL is set
  const calendar = new CalendarSync({ store, dav: config.caldavUrl ? new CalDav({ url: config.caldavUrl }) : null, config, log, now: () => deps.now() });
  const handler = createHandler({ config, store, ingestor, deps, search, trace, calendar, log, ops, opsToken });
  const server = http.createServer(handler);
  server.requestTimeout = 10 * 60_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const port = server.address().port;
  log(`familylife listening on http://${config.host}:${port}${config.mock ? ' (mock mode)' : ''} · data in ${config.dataDir}`);
  if (env.CALENDAR_SYNC !== '0') calendar.start(config.calendarPollMs);
  return {
    port,
    config,
    store,
    deps,
    ingestor,
    search,
    trace,
    calendar,
    ops,
    opsToken,
    close: () =>
      new Promise((resolve) => {
        calendar.stop();
        server.closeAllConnections?.();
        server.close(() => {
          // a calendar pass still running finishes before the database closes
          calendar.chain.then(() => {
            store.close();
            resolve();
          });
        });
      }),
  };
}

/** Whole years from `born` (YYYY-MM-DD) to the time `now`. */
export function ageOn(born, now) {
  const b = new Date(born);
  const d = new Date(now);
  let y = d.getUTCFullYear() - b.getUTCFullYear();
  if (d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())) y--;
  return y;
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  startServer().catch((e) => {
    console.error(e?.message || e);
    process.exit(1);
  });
}
