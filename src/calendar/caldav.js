// A small CalDAV client for the family's own Radicale, on loopback. Radicale
// trusts the X-Remote-User header (auth type http_x_remote_user) and keeps
// each user to their own collections (rights owner_only); nothing but
// FamilyLife can reach it, and FamilyLife says on every request whose
// calendar it is touching.

const XML = 'application/xml; charset=utf-8';

export class CalDav {
  /** @param {{ url: string, fetch?: typeof fetch, timeoutMs?: number }} o */
  constructor({ url, fetch: f = globalThis.fetch, timeoutMs = 15_000 }) {
    this.url = url.replace(/\/$/, '');
    this.fetch = f;
    this.timeoutMs = timeoutMs;
  }

  async req(user, method, path, { body = null, headers = {} } = {}) {
    const res = await this.fetch(`${this.url}${path}`, {
      method,
      headers: { 'X-Remote-User': user, 'X-Script-Name': '/dav', ...(body != null ? { 'Content-Type': XML } : {}), ...headers },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    return { status: res.status, etag: res.headers.get('etag'), text };
  }

  /** Make a calendar collection; one that is already there is fine. */
  async mkcalendar(user, coll, { name, color }) {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/"><D:set><D:prop>
<D:displayname>${xmlEscape(name)}</D:displayname>${color ? `<I:calendar-color>${xmlEscape(color)}</I:calendar-color>` : ''}
<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
</D:prop></D:set></C:mkcalendar>`;
    const r = await this.req(user, 'MKCALENDAR', `/${user}/${coll}/`, { body });
    if (r.status === 201) return 'created';
    if (r.status === 405 || r.status === 409) return 'exists';
    throw new Error(`MKCALENDAR /${user}/${coll}/: HTTP ${r.status}`);
  }

  /** Rename a collection (its display name follows the family's language and names). */
  async rename(user, coll, name) {
    const body = `<?xml version="1.0" encoding="utf-8"?><D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><D:displayname>${xmlEscape(name)}</D:displayname></D:prop></D:set></D:propertyupdate>`;
    await this.req(user, 'PROPPATCH', `/${user}/${coll}/`, { body });
  }

  /** Write one file. `etag`: only if it is still that version; null: only if it does not exist yet. Returns the new ETag, or null on a conflict. */
  async put(user, href, ics, { etag } = {}) {
    const headers = { 'Content-Type': 'text/calendar; charset=utf-8' };
    if (etag) headers['If-Match'] = etag;
    else if (etag === null) headers['If-None-Match'] = '*';
    const r = await this.req(user, 'PUT', href, { body: ics, headers });
    if (r.status === 412) return null;
    if (r.status >= 300) throw new Error(`PUT ${href}: HTTP ${r.status}`);
    return r.etag;
  }

  async remove(user, href) {
    const r = await this.req(user, 'DELETE', href);
    if (r.status >= 300 && r.status !== 404) throw new Error(`DELETE ${href}: HTTP ${r.status}`);
  }

  async removeUser(user) {
    const r = await this.req(user, 'DELETE', `/${user}/`);
    if (r.status >= 300 && r.status !== 404) throw new Error(`DELETE /${user}/: HTTP ${r.status}`);
  }

  /**
   * What changed in a collection since `token` (RFC 6578), with each changed file's content.
   * Returns { token, changed: [{ href, etag, ics }], removed: [href] }; an expired token: everything, full = true.
   */
  async changes(user, coll, token) {
    const body = (t) => `<?xml version="1.0" encoding="utf-8"?>
<D:sync-collection xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:sync-token>${t ? xmlEscape(t) : ''}</D:sync-token><D:sync-level>1</D:sync-level>
<D:prop><D:getetag/><C:calendar-data/></D:prop></D:sync-collection>`;
    let r = await this.req(user, 'REPORT', `/${user}/${coll}/`, { body: body(token) });
    let full = !token;
    if (token && (r.status === 403 || r.status === 409 || r.status === 400)) {
      r = await this.req(user, 'REPORT', `/${user}/${coll}/`, { body: body(null) });
      full = true;
    }
    if (r.status === 404) return { token: null, changed: [], removed: [], missing: true, full };
    if (r.status !== 207) throw new Error(`REPORT /${user}/${coll}/: HTTP ${r.status}`);
    // Radicale writes hrefs under the prefix the phones see (/dav); this client talks to it without one
    const strip = (h) => h.replace(/^\/dav(?=\/)/, '');
    const ms = parseMultistatus(r.text);
    return { token: ms.token, changed: ms.changed.map((c) => ({ ...c, href: strip(c.href) })), removed: ms.removed.map(strip), full };
  }
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function xmlUnescape(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#13;/g, '\r')
    .replace(/&#x?([0-9a-fA-F]+);/g, (m, n) => (m.startsWith('&#x') ? String.fromCodePoint(parseInt(n, 16)) : String.fromCodePoint(Number(n))))
    .replace(/&amp;/g, '&');
}

/** The responses of a sync-collection REPORT: Radicale's own XML, read with patterns (no XML library). */
export function parseMultistatus(xml) {
  const tag = (name, s) => new RegExp(`<(?:[A-Za-z0-9]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9]+:)?${name}>`).exec(s)?.[1] ?? null;
  const token = tag('sync-token', xml.replace(/<(?:[A-Za-z0-9]+:)?response[\s>][\s\S]*?<\/(?:[A-Za-z0-9]+:)?response>/g, ''));
  const changed = [];
  const removed = [];
  for (const m of xml.matchAll(/<(?:[A-Za-z0-9]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?response>/g)) {
    const r = m[1];
    const href = decodeURI(xmlUnescape(tag('href', r) ?? '').trim());
    if (!href || href.endsWith('/')) continue;
    const status = tag('status', r.replace(/<(?:[A-Za-z0-9]+:)?propstat[\s>][\s\S]*?<\/(?:[A-Za-z0-9]+:)?propstat>/g, ''));
    if (status && / 404 /.test(status)) {
      removed.push(href);
      continue;
    }
    const etag = tag('getetag', r);
    const ics = tag('calendar-data', r);
    if (ics != null) changed.push({ href, etag: etag ? xmlUnescape(etag).trim() : null, ics: xmlUnescape(ics) });
  }
  return { token: token ? xmlUnescape(token).trim() : null, changed, removed };
}
