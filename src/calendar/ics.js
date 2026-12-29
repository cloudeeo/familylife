// iCalendar (RFC 5545), only as much as FamilyLife's events need: write one
// VEVENT per file, and read back what a phone may have changed in it (or a
// new event a phone created). Times are the family's local times; in the files
// they travel as UTC, and whatever zone a phone writes is turned back into the
// family's.

/** Offset of `tz` from UTC at the instant `ms`, in ms. */
export function tzOffset(ms, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(ms)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000;
}

/** A wall-clock date and time in `tz` as a UTC instant (ms). */
export function zonedToUtc(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = (time || '00:00').split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let ms = wall - tzOffset(wall, tz);
  ms = wall - tzOffset(ms, tz);
  return ms;
}

/** A UTC instant as { date: 'YYYY-MM-DD', time: 'HH:MM' } in `tz`. */
export function utcToZoned(ms, tz) {
  const t = new Date(ms + tzOffset(ms, tz));
  return { date: t.toISOString().slice(0, 10), time: t.toISOString().slice(11, 16) };
}

/** Whether `tz` is a time zone this runtime knows. */
export function knownZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const pad = (n) => String(n).padStart(2, '0');
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateValue = (date) => date.replace(/-/g, '');
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);

export function escapeText(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
export function unescapeText(s) {
  return String(s ?? '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** Fold a content line at 75 octets (UTF-8), as RFC 5545 asks. */
function fold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** The reminders: the evening before for a whole day (and three days before a deadline), an hour before a time. */
function alarms(e) {
  const list = e.time ? ['-PT1H'] : ['-PT6H'];
  if (!e.time && (e.type === 'due' || e.type === 'expiry')) list.push('-P2DT6H');
  return list.flatMap((trigger) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(e.title)}`, `TRIGGER:${trigger}`, 'END:VALARM']);
}

/**
 * One event as an iCalendar file.
 * @param {{ uid, title, date, time?, endDate?, endTime?, notes?, type?, module?, seq?, updated? }} e
 * @param {{ tz: string, now: number, url?: string|null }} o
 */
export function toIcs(e, { tz, now, url = null }) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FamilyLife//Calendar//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${utcStamp(now)}`];
  if (e.time) {
    const start = zonedToUtc(e.date, e.time, tz);
    const end = e.endDate || e.endTime ? zonedToUtc(e.endDate || e.date, e.endTime || e.time, tz) : start + 3600_000;
    lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(Math.max(end, start))}`);
  } else {
    const last = e.endDate && e.endDate >= e.date ? e.endDate : e.date;
    lines.push(`DTSTART;VALUE=DATE:${dateValue(e.date)}`, `DTEND;VALUE=DATE:${dateValue(nextDay(last))}`);
  }
  lines.push(`SUMMARY:${escapeText(e.title)}`);
  const notes = [e.notes, url].filter(Boolean).join('\n\n');
  if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`);
  if (url) lines.push(`URL:${url}`);
  if (e.module) lines.push(`CATEGORIES:${escapeText(e.module)}`);
  if (e.type) lines.push(`X-FAMILYLIFE-TYPE:${escapeText(e.type)}`);
  lines.push(`SEQUENCE:${e.seq ?? 0}`, 'TRANSP:TRANSPARENT', ...alarms(e), 'END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** Content lines of an iCalendar text: [{ name, params, value }], unfolded. */
export function contentLines(text) {
  const raw = String(text).replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  for (const line of raw) {
    if (!line) continue;
    // the name and parameters end at the first colon outside quotes
    let i = 0;
    let q = false;
    for (; i < line.length; i++) {
      if (line[i] === '"') q = !q;
      else if (line[i] === ':' && !q) break;
    }
    if (i >= line.length) continue;
    const [name, ...ps] = line.slice(0, i).split(';');
    const params = Object.fromEntries(ps.map((x) => x.split('=')).map(([k, v]) => [k.toUpperCase(), (v ?? '').replace(/^"|"$/g, '')]));
    out.push({ name: name.toUpperCase(), params, value: line.slice(i + 1) });
  }
  return out;
}

/** A DTSTART/DTEND value as the family's { date, time|null }. */
export function readTime(line, tz) {
  if (!line) return null;
  const v = line.value.trim();
  if (line.params.VALUE === 'DATE' || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(v);
    return m ? { date: `${m[1]}-${m[2]}-${m[3]}`, time: null } : null;
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const time = `${m[4]}:${m[5]}`;
  if (m[7]) return utcToZoned(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), tz);
  // a named zone: from there to the family's; an unknown name or a floating time is taken as the family's own
  const zone = line.params.TZID;
  if (zone && zone !== tz && knownZone(zone)) return utcToZoned(zonedToUtc(date, time, zone), tz);
  return { date, time };
}

/**
 * The first VEVENT of an iCalendar text, as FamilyLife's fields; null if there is none.
 * Whole-day events end the day before DTEND (RFC 5545's exclusive end).
 */
export function parseEvent(text, tz) {
  const lines = contentLines(text);
  const begin = lines.findIndex((l) => l.name === 'BEGIN' && l.value.toUpperCase() === 'VEVENT');
  if (begin < 0) return null;
  const ev = [];
  let depth = 0;
  for (const l of lines.slice(begin + 1)) {
    if (l.name === 'BEGIN') depth++;
    if (l.name === 'END' && depth === 0 && l.value.toUpperCase() === 'VEVENT') break;
    if (l.name === 'END') depth--;
    else if (depth === 0) ev.push(l);
  }
  const get = (n) => ev.find((l) => l.name === n);
  const start = readTime(get('DTSTART'), tz);
  if (!get('UID') || !start) return null;
  let end = readTime(get('DTEND'), tz);
  if (end && !start.time && !end.time) end = { date: new Date(Date.parse(`${end.date}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10), time: null };
  if (end && end.date < start.date) end = null;
  const fromUs = 'X-FAMILYLIFE-TYPE';
  return {
    uid: get('UID').value.trim(),
    title: unescapeText(get('SUMMARY')?.value ?? '').trim() || '—',
    date: start.date,
    time: start.time,
    endDate: end && end.date !== start.date ? end.date : null,
    endTime: end && start.time ? end.time : null,
    notes: get('DESCRIPTION') ? unescapeText(get('DESCRIPTION').value) : null,
    type: get(fromUs) ? unescapeText(get(fromUs).value) : null,
  };
}

export const _test = { fold, pad, nextDay };
