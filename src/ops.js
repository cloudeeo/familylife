// What happens inside FamilyLife, for the dashboard's cockpit (GET /api/ops).
// A ring of recent events with a sequence number (each call to qvac serve is
// one too, kind "model"), and figures per model since the start.
// Events say who did what and how long it took, never what: no document text,
// titles, values, questions or answers. The dashboard polls with ?since=<seq>.

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';

export const OPS_KINDS = ['model', 'upload', 'read', 'review', 'ask', 'voice', 'note', 'event', 'signin', 'signin-failed', 'signout', 'dav-refused', 'error'];
export const OPS_CAPACITY = 2000;
export const OPS_PAGE = 500;
const SAMPLES = 500; // durations kept per model and purpose, for the percentiles
const DETAIL_MAX = 80;

/** The purpose of the model calls made inside `fn` (reading, ask, ...), carried across awaits. */
const purposeStore = new AsyncLocalStorage();
export const withPurpose = (purpose, fn) => purposeStore.run(purpose, fn);

/** What a call to qvac serve is for, from its path when nobody said. */
function purposeOf(pathname) {
  if (pathname.endsWith('/embeddings')) return 'embed';
  if (pathname.endsWith('/audio/transcriptions')) return 'stt';
  if (pathname.endsWith('/audio/speech')) return 'tts';
  if (pathname.endsWith('/chat/completions')) return 'chat';
  return null;
}

function percentile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

const short = (s) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim().slice(0, DETAIL_MAX) || null);

export class Ops {
  /** @param {{ now?: () => number, version?: string|null, capacity?: number }} o */
  constructor({ now = Date.now, version = null, capacity = OPS_CAPACITY } = {}) {
    this.now = now;
    this.version = version;
    this.capacity = capacity;
    this.startedAt = new Date(now()).toISOString();
    this.events = [];
    this.seq = 0;
    this.models = new Map(); // "alias\tpurpose" -> figures
  }

  /** Record one event. Unknown kinds are refused, so the list stays the documented one. */
  event({ kind, who = null, model = null, purpose = null, ms = null, ok = true, detail = null }) {
    if (!OPS_KINDS.includes(kind)) throw new Error(`unknown ops event kind: ${kind}`);
    const e = { seq: ++this.seq, at: new Date(this.now()).toISOString(), kind, ok: !!ok };
    if (who) e.who = short(who);
    if (model) e.model = short(model);
    if (purpose) e.purpose = short(purpose);
    if (Number.isFinite(ms)) e.ms = Math.round(ms);
    if (detail) e.detail = short(detail);
    this.events.push(e);
    if (this.events.length > this.capacity) this.events.splice(0, this.events.length - this.capacity);
    return e;
  }

  /** Events after `cursor`, oldest first. `gap`: some were dropped from the ring before they were read. */
  since(cursor = 0, limit = OPS_PAGE) {
    const c = Math.max(0, Math.floor(Number(cursor) || 0));
    // the app restarted: a cursor from before is ahead of the new sequence
    const restarted = c > this.seq;
    const from = restarted ? 0 : c;
    const oldest = this.events[0]?.seq ?? this.seq + 1;
    const gap = restarted || (from > 0 && from < oldest - 1) || (from === 0 && oldest > 1);
    const events = this.events.filter((e) => e.seq > from).slice(0, limit);
    return { events, gap, restarted, cursor: events.length ? events[events.length - 1].seq : from };
  }

  /** Record one call to qvac serve. */
  modelCall({ model, purpose, ms, ok, error = null, tokens = null }) {
    const key = `${model ?? '?'}\t${purpose ?? 'other'}`;
    let m = this.models.get(key);
    if (!m) {
      m = { model: model ?? '?', purpose: purpose ?? 'other', calls: 0, errors: 0, lastError: null, lastErrorAt: null, lastAt: null, tokens: 0, samples: [] };
      this.models.set(key, m);
    }
    m.calls++;
    m.lastAt = new Date(this.now()).toISOString();
    if (!ok) {
      m.errors++;
      m.lastError = short(error) ?? 'error';
      m.lastErrorAt = m.lastAt;
    }
    if (Number.isFinite(tokens)) m.tokens += tokens;
    if (Number.isFinite(ms)) {
      m.samples.push(Math.round(ms));
      if (m.samples.length > SAMPLES) m.samples.shift();
    }
    // every call is an event too, so the dashboard can count any time window
    this.event({ kind: 'model', model: m.model, purpose: m.purpose, ms, ok, detail: ok ? null : m.lastError });
  }

  modelStats() {
    return [...this.models.values()].map(({ samples, ...m }) => {
      const s = [...samples].sort((a, b) => a - b);
      return { ...m, tokens: m.tokens || null, p50: percentile(s, 0.5), p95: percentile(s, 0.95) };
    });
  }

  /**
   * A fetch that records every call to qvac serve (`baseUrl`): alias, purpose, time and outcome.
   * Streamed answers are timed to their last byte.
   */
  wrapFetch(fetch, baseUrl) {
    const base = new URL(baseUrl);
    return async (url, init = {}) => {
      const u = new URL(String(url));
      const path = purposeOf(u.pathname);
      if (u.origin !== base.origin || !path) return fetch(url, init);
      const purpose = purposeStore.getStore() ?? path;
      let model = null;
      if (typeof init.body === 'string') {
        try {
          model = JSON.parse(init.body).model ?? null;
        } catch {
          /* not JSON */
        }
      } else if (init.body && typeof init.body.get === 'function') {
        model = init.body.get('model'); // FormData (speech to text)
      }
      const t0 = this.now();
      const done = (ok, error = null, tokens = null) => this.modelCall({ model, purpose, ms: this.now() - t0, ok, error, tokens });
      let res;
      try {
        res = await fetch(url, init);
      } catch (e) {
        done(false, e?.name === 'AbortError' || e?.name === 'TimeoutError' ? 'no answer in time' : 'qvac serve not reachable');
        throw e;
      }
      if (!res.ok) {
        done(false, `HTTP ${res.status}`);
        return res;
      }
      const type = res.headers.get('content-type') || '';
      if (!res.body || !type.includes('text/event-stream')) {
        if (type.includes('json')) {
          // the usage, when qvac serve reports it; the caller reads the original
          res.clone().json().then((j) => done(true, null, j?.usage?.completion_tokens ?? null), () => done(true));
        } else done(true);
        return res;
      }
      let settled = false;
      const settle = (ok, error) => {
        if (!settled) {
          settled = true;
          done(ok, error);
        }
      };
      const reader = res.body.getReader();
      const stream = new ReadableStream({
        async pull(ctrl) {
          try {
            const { done: end, value } = await reader.read();
            if (end) {
              settle(true);
              ctrl.close();
            } else ctrl.enqueue(value);
          } catch (e) {
            settle(false, e?.name === 'AbortError' ? 'stopped' : 'stream broken');
            ctrl.error(e);
          }
        },
        cancel(reason) {
          settle(true);
          return reader.cancel(reason);
        },
      });
      return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers });
    };
  }
}

/** The token the dashboard sends, from its file; made (0600) on first start. */
export function loadOpsToken(file) {
  if (!existsSync(file)) writeFileSync(file, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* not ours to change */
  }
  return readFileSync(file, 'utf8').trim();
}

/** True when the request carries `token` as a bearer token (constant time). */
export function bearerOk(req, token) {
  const h = req.headers.authorization || '';
  const m = /^Bearer (\S+)$/.exec(h);
  if (!m || !token) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * True when the request comes straight from this machine (the dashboard runs next to the app).
 * `tailscale serve` also connects from loopback, but it adds forwarding headers: those are refused.
 */
export function fromLoopback(req) {
  const a = req.socket?.remoteAddress || '';
  const local = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  const forwarded = Object.keys(req.headers).some((h) => h === 'x-forwarded-for' || h === 'x-forwarded-host' || h === 'forwarded' || h.startsWith('tailscale-'));
  return local && !forwarded;
}
