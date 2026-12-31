// The phones' way to the family's calendars: /dav on FamilyLife's own address
// (and /.well-known/caldav, where phones look first). Each phone signs in with
// its person's user name and app password (HTTP Basic, over the tailnet's
// HTTPS); FamilyLife checks them, keeps the phone to its own person's
// calendars, and passes the request to Radicale on loopback saying whose it is.
// A phone may read and change events; it may not make or delete calendars.

import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { hashPin, verifyPin, lockMs } from '../auth.js';

const PASSWORD_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
/** An app password: 4 groups of 4 letters and digits, easy to type on a phone ("k7mq-2xhr-…"). */
export function newAppPassword() {
  const b = randomBytes(16);
  const chars = [...b].map((x) => PASSWORD_CHARS[x % PASSWORD_CHARS.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}
export const hashSecret = hashPin;

/** A user name for a person's phone: the first name, lower case, plain letters ("Adèle Ferrante" -> "adele"); unique. */
export function davUserFor(person, taken) {
  const base =
    String(person.name)
      .split(/\s+/)[0]
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '') || 'persona';
  let u = base;
  for (let i = 2; taken.has(u) || u === 'dav'; i++) u = `${base}${i}`;
  return u;
}

const METHODS = new Set(['OPTIONS', 'GET', 'HEAD', 'PUT', 'DELETE', 'PROPFIND', 'PROPPATCH', 'REPORT']);
const WRITES = new Set(['PUT', 'DELETE', 'PROPPATCH']);
const MAX_BODY = 2 * 1024 * 1024;

/**
 * @param {{ store, sync: import('./sync.js').CalendarSync, radicaleUrl: string, now?: () => number, log? }} o
 * @returns {(req, res, path: string) => Promise<boolean>}  true when it answered the request
 */
export function davProxy({ store, sync, radicaleUrl, now = () => Date.now(), log = () => {}, ops = null }) {
  const target = new URL(radicaleUrl);
  // a phone asks many times a minute: a checked password is remembered for a few minutes (its hash only)
  const okCache = new Map();
  const CACHE_MS = 5 * 60_000;

  function deny(res, status, msg) {
    const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
    if (status === 401) headers['WWW-Authenticate'] = 'Basic realm="FamilyLife", charset="UTF-8"';
    res.writeHead(status, headers);
    res.end(msg);
  }

  function authenticate(req) {
    const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) return { status: 401 };
    const [user, ...rest] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
    const secret = rest.join(':');
    const key = createHash('sha256').update(m[1]).digest('hex');
    const acct = store.davAccountByUser(String(user).toLowerCase());
    if (!acct?.secretHash) return { status: 401 };
    const cached = okCache.get(key);
    if (cached && cached.until > now() && cached.hash === acct.secretHash) return { status: 200, acct };
    if (acct.lockedUntil && Date.parse(acct.lockedUntil) > now()) return { status: 429, retryAfter: Math.ceil((Date.parse(acct.lockedUntil) - now()) / 1000) };
    if (!verifyPin(secret.replace(/\s+/g, '').toLowerCase(), acct.secretHash)) {
      const wait = lockMs(acct.failures + 1);
      store.noteDavResult(acct.user, false, wait ? new Date(now() + wait).toISOString() : null);
      return { status: 401 };
    }
    store.noteDavResult(acct.user, true);
    okCache.set(key, { until: now() + CACHE_MS, hash: acct.secretHash });
    return { status: 200, acct };
  }

  return async function handle(req, res, path) {
    if (path === '/.well-known/caldav' || path === '/.well-known/carddav') {
      res.writeHead(301, { Location: '/dav/', 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    if (path !== '/dav' && !path.startsWith('/dav/')) return false;
    if (!METHODS.has(req.method)) {
      log(`dav: 403 ${req.method} ${path} (method not allowed)`);
      ops?.event({ kind: 'dav-refused', ok: false, detail: `${req.method}: method not allowed` });
      deny(res, 403, 'not allowed here');
      return true;
    }
    const a = authenticate(req);
    if (a.status === 429) {
      res.setHeader('Retry-After', String(a.retryAfter));
      deny(res, 429, 'too many wrong passwords');
      return true;
    }
    if (a.status !== 200) {
      if (req.headers.authorization) {
        log(`dav: 401 ${req.method} ${path} (wrong user name or password)`);
        ops?.event({ kind: 'dav-refused', ok: false, detail: `${req.method}: wrong user name or password` });
      }
      deny(res, 401, 'sign in with the user name and app password shown on the family page');
      return true;
    }
    const user = a.acct.user;
    const rel = path.slice(4) || '/';
    const parts = rel.split('/').filter(Boolean);
    // the root and the person's own home and calendars, nothing of anyone else's
    if (parts.length && decodeURIComponent(parts[0]) !== user) {
      log(`dav: 403 ${req.method} ${path} for ${user} (not their calendar)`);
      ops?.event({ kind: 'dav-refused', who: store.getPerson(a.acct.personId)?.name, ok: false, detail: `${req.method}: not their calendar` });
      deny(res, 403, 'not your calendar');
      return true;
    }
    // calendars are FamilyLife's to make and remove: a phone works inside them
    // (a phone may still set a calendar's colour or order: PROPPATCH on the calendar itself)
    if ((req.method === 'DELETE' && parts.length < 3) || (req.method === 'PROPPATCH' && parts.length < 2)) {
      log(`dav: 403 ${req.method} ${path} for ${user} (calendars are managed on the page)`);
      ops?.event({ kind: 'dav-refused', who: store.getPerson(a.acct.personId)?.name, ok: false, detail: `${req.method}: calendars are managed on the page` });
      deny(res, 403, 'calendars are managed on the family page');
      return true;
    }
    const search = new URL(req.url, 'http://x').search;
    const headers = { ...req.headers };
    for (const h of ['authorization', 'cookie', 'x-remote-user', 'x-script-name', 'connection', 'host']) delete headers[h];
    headers['x-remote-user'] = user;
    headers['x-script-name'] = '/dav';
    headers.host = target.host;
    await new Promise((resolve) => {
      let size = 0;
      const up = http.request({ hostname: target.hostname, port: target.port, method: req.method, path: rel + search, headers }, (r) => {
        res.writeHead(r.statusCode, { ...r.headers, 'Cache-Control': 'no-store' });
        r.pipe(res);
        r.on('end', () => {
          // a phone wrote: read that calendar now, so the change reaches the family and the other phones
          if (WRITES.has(req.method) && r.statusCode < 300 && parts.length >= 2) sync.pullSoon(user, decodeURIComponent(parts[1]));
          resolve();
        });
      });
      up.on('error', (e) => {
        log(`dav: ${e.message}`);
        if (!res.headersSent) deny(res, 502, 'the calendar server is not answering');
        else res.destroy();
        resolve();
      });
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          up.destroy();
          if (!res.headersSent) deny(res, 413, 'too large');
          resolve();
        }
      });
      req.pipe(up);
    });
    return true;
  };
}
