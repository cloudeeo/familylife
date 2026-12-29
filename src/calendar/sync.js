// The calendar between FamilyLife and Radicale.
//
// Radicale has no shared calendars, so every event is written once per person
// who may see it, into one of that person's own calendars:
//   family   events the whole family sees
//   adults   events for the adults (and anything with no owner)
//   own      the person's own private events
//   p-<id8>  for an adult, each child's private events
// FamilyLife is the source of truth for who sees what. A phone that changes or
// deletes its copy changes the event for everyone who may change it; a phone
// that adds an event to one of these calendars adds it to the family's
// calendar with that calendar's visibility. Changes by someone who may not
// make them are undone at the next pass.

import { toIcs, parseEvent } from './ics.js';
import { eventScope } from '../store.js';

const LABELS = {
  it: { family: 'Famiglia', adults: 'Adulti', own: (n) => `${n} (personale)`, child: (n) => n },
  fr: { family: 'Famille', adults: 'Adultes', own: (n) => `${n} (personnel)`, child: (n) => n },
  en: { family: 'Family', adults: 'Adults', own: (n) => `${n} (personal)`, child: (n) => n },
};
const isAdult = (p) => p?.role === 'admin' || p?.role === 'adult';
const childColl = (personId) => `p-${personId.slice(0, 8)}`;

/** May `person` change or delete event `e` (also from a phone)? Its owner; an adult when it is shared or a child's or nobody's. */
export function canEditEvent(person, e) {
  if (!person) return true;
  if (e.personId === person.id) return true;
  if (!isAdult(person)) return false;
  if (e.visibility !== 'owner' || !e.personId) return true;
  return e.ownerRole === 'child';
}

export class CalendarSync {
  /**
   * @param {{ store, dav?: import('./caldav.js').CalDav|null, config, log?, now?: () => number }} o
   */
  constructor({ store, dav = null, config, log = () => {}, now = () => Date.now() }) {
    this.store = store;
    this.dav = dav;
    this.config = config;
    this.log = log;
    this.now = now;
    this.chain = Promise.resolve();
    this.timer = null;
    this.ready = new Set(); // "user/collection" made in Radicale during this run
    this.lastError = null;
    this.lastPass = null;
  }

  get enabled() {
    return !!this.dav;
  }

  /** One thing at a time: writes and reads never interleave. */
  run(fn) {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  start(everyMs = 60_000) {
    if (!this.dav || this.timer) return;
    const tick = () => this.pass().catch((e) => this.log(`calendar: ${e.message}`));
    this.timer = setInterval(tick, everyMs);
    this.timer.unref?.();
    setTimeout(tick, 500).unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const t of Object.values(this.soon ?? {})) clearTimeout(t);
    clearTimeout(this.kickTimer);
    this.stopped = true;
  }

  /** Something changed in FamilyLife: a pass shortly (several changes in a row make one pass). */
  kick() {
    if (this.stopped) return;
    clearTimeout(this.kickTimer);
    this.kickTimer = setTimeout(() => this.pass().catch((e) => this.log(`calendar: ${e.message}`)), 200);
    this.kickTimer.unref?.();
  }

  /** People with a phone account, each with the calendars they have. */
  accounts() {
    const people = new Map(this.store.listPeople().map((p) => [p.id, p]));
    return this.store
      .listDavAccounts()
      .map((a) => ({ ...a, person: people.get(a.personId) }))
      .filter((a) => a.person);
  }

  collectionsOf(person) {
    const L = LABELS[this.config.lang] ?? LABELS.it;
    const list = [
      { id: 'family', name: L.family, color: '#E07A5F' },
      { id: 'own', name: L.own(person.name), color: person.color || '#2f6fed' },
    ];
    if (isAdult(person)) {
      list.push({ id: 'adults', name: L.adults, color: '#3D405B' });
      for (const c of this.store.listPeople().filter((x) => x.role === 'child')) list.push({ id: childColl(c.id), name: L.child(c.name), color: c.color || '#81B29A', childId: c.id });
    }
    return list;
  }

  /** Which of `person`'s calendars event `e` goes in, or null if they may not see it. */
  collectionFor(person, e) {
    const s = eventScope(person);
    const sees = !!this.store.db.prepare(`SELECT 1 FROM events e WHERE e.id = ? AND ${s.sql}`).get(e.id, ...s.args);
    if (!sees) return null;
    if (e.visibility === 'family') return 'family';
    if (e.visibility === 'adults' || !e.personId) return 'adults';
    if (e.personId === person.id) return 'own';
    return childColl(e.personId);
  }

  async ensureCollections(account) {
    for (const c of this.collectionsOf(account.person)) {
      const key = `${account.user}/${c.id}`;
      if (this.ready.has(key)) continue;
      const r = await this.dav.mkcalendar(account.user, c.id, c);
      if (r === 'exists') await this.dav.rename(account.user, c.id, c.name).catch(() => {});
      this.ready.add(key);
    }
  }

  /** The link to an event's document on the family's page, when the page's address is known. */
  urlFor(e) {
    return e.documentId && this.config.publicUrl ? `${this.config.publicUrl.replace(/\/$/, '')}/#/doc/${e.documentId}` : null;
  }

  icsFor(e) {
    return toIcs(e, { tz: this.config.tz, now: this.now(), url: this.urlFor(e) });
  }

  /** Write one event to every calendar it belongs in, and take it out of those it no longer does. */
  async pushEvent(e, accounts = this.accounts()) {
    const copies = new Map(this.store.listCopies(e.id).map((c) => [c.user, c]));
    const ics = e.deleted ? null : this.icsFor(e);
    for (const a of accounts) {
      const want = e.deleted ? null : this.collectionFor(a.person, e);
      const have = copies.get(a.user);
      copies.delete(a.user);
      if (have && have.collection !== want) {
        await this.dav.remove(a.user, have.href);
        this.store.removeCopy(e.id, a.user);
      }
      if (!want) continue;
      await this.ensureCollections(a);
      const href = have && have.collection === want ? have.href : `/${a.user}/${want}/${e.uid.replace(/[^A-Za-z0-9._-]/g, '_')}.ics`;
      // our own last version: overwrite it; a version we have not seen (a phone just changed it): it is read at the next pass first
      let etag = await this.dav.put(a.user, href, ics, { etag: have && have.collection === want ? have.etag : null });
      if (etag === null) {
        if (have && have.collection === want) continue;
        etag = await this.dav.put(a.user, href, ics, {});
      }
      this.store.setCopy(e.id, a.user, want, href, etag);
    }
    // copies for people who no longer have a phone account
    for (const c of copies.values()) {
      await this.dav.remove(c.user, c.href).catch(() => {});
      this.store.removeCopy(e.id, c.user);
    }
  }

  /** Write everything that changed in FamilyLife since the last pass. */
  async pushDirty() {
    const accounts = this.dav ? this.accounts() : [];
    let n = 0;
    for (const e of this.store.dirtyEvents()) {
      if (this.dav) await this.pushEvent(e, accounts);
      if (e.deleted) this.store.purgeEvent(e.id);
      else this.store.markEventClean(e.id, e.updated);
      n++;
    }
    return n;
  }

  /** Read what the phones changed in one calendar. */
  async pullCollection(account, coll) {
    const r = await this.dav.changes(account.user, coll, this.store.syncToken(account.user, coll));
    if (r.missing) {
      this.ready.delete(`${account.user}/${coll}`);
      return 0;
    }
    let n = 0;
    const seen = new Set();
    for (const c of r.changed) {
      seen.add(c.href);
      const known = this.store.copyByHref(c.href);
      if (known && known.etag === c.etag) continue; // our own write
      n += this.fromPhone(account, coll, c, known);
    }
    for (const href of r.removed) n += this.removedOnPhone(account, href);
    // a full listing: whatever we wrote here and is not listed was deleted on the phone
    if (r.full) {
      for (const row of this.store.db.prepare('SELECT href FROM event_copies WHERE dav_user = ? AND collection = ?').all(account.user, coll)) {
        if (!seen.has(row.href)) n += this.removedOnPhone(account, row.href);
      }
    }
    if (r.token) this.store.setSyncToken(account.user, coll, r.token);
    return n;
  }

  /** A changed or new file in a person's calendar. Returns 1 if the family's calendar changed. */
  fromPhone(account, coll, c, known) {
    const parsed = parseEvent(c.ics, this.config.tz);
    if (!parsed) return 0;
    let e = known ? this.store.getEvent(known.eventId) : this.store.eventByUid(parsed.uid);
    const person = account.person;
    if (e) {
      const owner = e.personId ? this.store.getPerson(e.personId) : null;
      this.store.setCopy(e.id, account.user, coll, c.href, c.etag);
      if (e.deleted) return 0;
      // the link to the document comes back in the notes: it is ours, not the family's text
      const url = this.urlFor(e);
      let notes = parsed.notes;
      if (notes && url) notes = notes.replace(url, '').trim() || null;
      const next = { title: parsed.title, date: parsed.date, time: parsed.time, endDate: parsed.endDate, endTime: parsed.endTime, notes };
      const changed = Object.keys(next).filter((k) => (next[k] ?? null) !== (e[k] ?? null));
      if (!changed.length) return 0;
      if (!canEditEvent(person, { ...e, ownerRole: owner?.role })) {
        // not theirs to change: their copy is written again as it was
        this.store.updateEvent(e.id, {});
        this.store.db.prepare('UPDATE events SET dirty = 1 WHERE id = ?').run(e.id);
        return 0;
      }
      this.store.updateEvent(e.id, Object.fromEntries(changed.map((k) => [k, next[k]])));
      this.log(`calendar: ${account.user} changed an event (${changed.join(', ')})`);
      return 1;
    }
    // new on the phone: it joins the calendar it was added to
    let visibility = 'owner';
    let personId = person.id;
    if (coll === 'family') visibility = 'family';
    else if (coll === 'adults') visibility = 'adults';
    else if (coll.startsWith('p-')) {
      const child = this.store.listPeople().find((x) => childColl(x.id) === coll);
      if (!child) return 0;
      personId = child.id;
    } else if (coll !== 'own') return 0;
    e = this.store.addEvent({ uid: parsed.uid, personId, visibility, module: 'calendar', type: parsed.type ?? 'other', title: parsed.title, date: parsed.date, time: parsed.time, endDate: parsed.endDate, endTime: parsed.endTime, notes: parsed.notes, source: 'phone', createdBy: person.id });
    this.store.setCopy(e.id, account.user, coll, c.href, c.etag);
    this.log(`calendar: ${account.user} added an event`);
    return 1;
  }

  removedOnPhone(account, href) {
    const known = this.store.copyByHref(href);
    if (!known) return 0;
    this.store.removeCopy(known.eventId, account.user);
    const e = this.store.getEvent(known.eventId);
    if (!e || e.deleted) return 0;
    const owner = e.personId ? this.store.getPerson(e.personId) : null;
    if (!canEditEvent(account.person, { ...e, ownerRole: owner?.role })) {
      this.store.db.prepare('UPDATE events SET dirty = 1 WHERE id = ?').run(e.id);
      return 0;
    }
    this.store.deleteEvent(e.id);
    this.log(`calendar: ${account.user} deleted an event`);
    return 1;
  }

  /** One full pass: write what changed here, read what changed on the phones, write again what that changed. */
  pass() {
    return this.run(async () => {
      try {
        if (!this.dav) return { pushed: await this.pushDirty(), pulled: 0 };
        let pushed = await this.pushDirty();
        let pulled = 0;
        for (const a of this.accounts()) {
          await this.ensureCollections(a);
          for (const c of this.collectionsOf(a.person)) pulled += await this.pullCollection(a, c.id);
        }
        // what the phones changed, and what has to be written back (a change undone), goes out now
        pushed += await this.pushDirty();
        this.lastError = null;
        this.lastPass = new Date(this.now()).toISOString();
        return { pushed, pulled };
      } catch (e) {
        this.lastError = e.message;
        throw e;
      }
    });
  }

  /** Read one calendar now (a phone just wrote to it through the proxy), then write what that changed. */
  pullSoon(user, coll) {
    if (this.stopped) return;
    clearTimeout(this.soon?.[`${user}/${coll}`]);
    this.soon ??= {};
    this.soon[`${user}/${coll}`] = setTimeout(() => {
      this.run(async () => {
        const a = this.accounts().find((x) => x.user === user);
        if (!a || !this.collectionsOf(a.person).some((c) => c.id === coll)) return;
        await this.pullCollection(a, coll);
        await this.pushDirty();
      }).catch((e) => this.log(`calendar: ${e.message}`));
    }, 300);
    this.soon[`${user}/${coll}`].unref?.();
  }

  /** A person's phone access ended: their calendars go from Radicale. */
  async dropUser(user) {
    return this.run(async () => {
      if (this.dav) await this.dav.removeUser(user).catch((e) => this.log(`calendar: ${e.message}`));
      this.store.forgetDavUser(user);
      for (const k of [...this.ready]) if (k.startsWith(`${user}/`)) this.ready.delete(k);
    });
  }
}
