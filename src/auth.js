// Sign-in (M0): one PIN per person, a session cookie per device. Passkeys come
// later and sit next to the PIN, not instead of it. The PIN is kept as an
// scrypt hash with its own salt; the cookie holds a random token whose
// SHA-256 is all the database knows. Wrong PINs lock the person out for a
// while, longer each time, so four digits cannot be tried one by one.

import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'fl_session';
export const SESSION_DAYS = 180;
/** The device cookie of a shared console (the kitchen iPad); 400 days is the longest browsers keep one. */
export const CONSOLE_COOKIE = 'fl_console';
export const CONSOLE_DAYS = 400;
/** A person signed in on a console is signed out after this long, whatever the page does. */
export const CONSOLE_SESSION_MS = 15 * 60_000;
/** PINs are 4 to 12 digits. */
export const PIN_RE = /^\d{4,12}$/;
/** After this many wrong PINs in a row, every further one locks for longer. */
export const FREE_TRIES = 5;

const N = 16384;

export function hashPin(pin) {
  const salt = randomBytes(16);
  const key = scryptSync(String(pin), salt, 32, { N, r: 8, p: 1 });
  return `scrypt$${N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPin(pin, stored) {
  const m = /^scrypt\$(\d+)\$([^$]+)\$([^$]+)$/.exec(stored ?? '');
  if (!m) return false;
  const key = Buffer.from(m[3], 'base64');
  const got = scryptSync(String(pin), Buffer.from(m[2], 'base64'), key.length, { N: Number(m[1]), r: 8, p: 1 });
  return timingSafeEqual(key, got);
}

/** How long the next lock lasts after `failures` wrong PINs: none for the first few, then 1, 2, 4 … minutes, at most a day. */
export function lockMs(failures) {
  if (failures < FREE_TRIES) return 0;
  return Math.min(24 * 3600_000, 60_000 * 2 ** (failures - FREE_TRIES));
}

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function readCookie(req, name = COOKIE) {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function sessionCookie(token, { secure = false, clear = false, name = COOKIE, days = SESSION_DAYS } = {}) {
  const attrs = [`${name}=${clear ? '' : encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${clear ? 0 : days * 86400}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

/**
 * A request that changes something must come from this same site: browsers
 * send Origin on such requests, and it must name the host the request went to.
 * Tools without a browser (curl, the tests) send no Origin and are let through:
 * they still need the session cookie.
 */
export function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  let host;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  // behind `tailscale serve` the browser's host arrives as Host or X-Forwarded-Host (as in qvac-dashboard)
  const candidates = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean).flatMap((h) => String(h).split(',').map((s) => s.trim().toLowerCase()));
  return candidates.includes(host);
}
