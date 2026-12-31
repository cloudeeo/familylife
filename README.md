# FamilyLife

The family's papers, dates and errands, handled at home. You photograph or
upload a document: a lab report, a tax form, a utility bill, a booking, a car
insurance renewal. A vision model running on the home server reads it,
recognises what it is and whose it is, and finds the dates in it. You review
what was read and confirm, and the document is filed under the right person
and module. Each person sees only what is theirs or what was shared with them.
Then you ask questions in your own words and get answers from the documents,
with citations.

Nothing leaves the house. Every model runs through
[`qvac serve`](https://github.com/tetherto/qvac) on the same machine. The app
makes no outbound calls, and the page says so on every screen.

FamilyLife grows out of [HealthFile](https://github.com/cloudeeo/healthfile),
which becomes its **Health** module. Where the work goes next, and why, is in
[ROADMAP.md](ROADMAP.md). The plan is in [SPEC.md](SPEC.md):

- a calendar synchronised with the family's phones (Radicale, CalDAV);
- taxes, holidays, the car, the house and school;
- agents that the family creates from the page or by voice, and that run only
  after the family confirms them;
- e-mail as an input;
- Jarvis as the voice.

## Status

**M0**, the core, and **M1**, the calendar with the phones, work. Agents
(M2) and the other modules' own features do not exist yet.

- **Documents, reading, review, Ask, voice and the record of decisions** come
  from HealthFile and work as they did there. The Health module's
  documentation and its measurements are in [docs/HEALTH.md](docs/HEALTH.md).
- **Modules and kinds.** Every document kind belongs to one module (see the
  table below). The reader is asked for the kind among all modules' kinds,
  and the module follows from it. Changing the kind in review moves the
  document to the other module.
- **Dates.** The reader also lists the dates a document asks the family to
  act on or be present for: payments due, appointments, expiries, departures.
  Review lists them with a tick each: the ones kept, corrected if needed,
  become calendar events when the document is confirmed.
- **Open home, sign-in for the rest.** Any browser of the tailnet, with nobody
  signed in, sees what the whole family may see: the coming days, the
  calendar, the board and the family's lists, which it can tick. Anything else
  (writing an event, a note or a post-it, adding a document, asking Jarvis)
  asks "who are you?": a face and a PIN. Before the first setup nobody reads
  anything. The tailnet is the boundary: the app is not published beyond it.
- **My space.** Each person's own page (`#/me`, their name in the header):
  their account (PIN, phone link), private notes and lists, private events,
  their health documents and values, their personal documents (visibility
  `owner`) and the questions they asked Jarvis. The other pages show only what
  is shared. People and the family's documents are under Documents.
- **People, roles and sign-in.** Each person has a role (admin, adult, child)
  and a PIN of 4 to 12 digits. After 5 wrong PINs in a row each further
  mistake locks the person out for longer: 1 minute, then 2, then 4, up to a
  day. Each device has its own session cookie (HttpOnly, SameSite=Strict, and
  Secure when served over HTTPS). Setting a new PIN signs that person out
  everywhere else. Passkeys come next, next to the PIN.
- **Who sees what.** Each document has a visibility:
  - `owner`: the person it belongs to and, when that person is a child, the
    adults;
  - `adults`: every adult and admin;
  - `family`: everyone.

  The default comes from the module. Its owner can change it; whoever
  uploaded it can see and change it only until it is confirmed, so scanning
  another adult's letter does not open it for good. Being admin manages people and PINs but does not open other
  adults' private documents. A document someone may not see does not exist
  for them: it is missing from the lists, the search and Ask's sources, and
  its pages answer 404. Each person sees only their own questions.

- **Kitchen console.** [`/console`](public/console.html) is a page for a
  shared tablet on the wall, made for touch (an iPad Pro in landscape, also
  portrait and smaller tablets). The admin pairs the tablet once, from the
  tablet. After that, with nobody signed in, it shows only what the whole
  family may see:
  - the dates coming up in the next 30 days;
  - three large buttons: take a photo of a new paper, ask by voice, and how
    many documents wait to be checked (the number only);
  - the family's faces.

  A tap on a face and the PIN on the on-screen keypad open that person's own
  view. Two minutes without a touch bring the family's view back, with a
  warning 15 seconds before. The server ends any sign-in made on a console
  after 15 minutes, whatever the page does. A photo sent with nobody signed
  in has no uploader and waits for an adult in "To check". The page is light
  by day and dark from 19:30 to 7:00, and keeps the screen on where the
  browser allows it. An unpaired browser sees only the pairing screen.

- **Calendar.** One calendar for the family on the page (Calendar tab):
  what is coming, by day, for everyone or one person; overdue deadlines with
  a "done" button; events added by hand; dates from documents still waiting
  for review, marked "to confirm". Each event has an owner and a visibility,
  those of its document when it comes from one, and the same rule as the
  documents decides who sees it.
- **Landing page.** A greeting and the date, then a few big buttons:
  calendar, board and lists, each with one line of what is in it ("2 things
  today", "Shopping: 4 to do"); signed in, also documents, Ask Jarvis and My
  space. Today's events follow, when there are any. With nobody signed in, the
  family's faces come first: a tap and a PIN to come in.
- **Board, notes and lists.** Each has its own page, opened from the landing
  page. Post-its go on the family's board: everyone
  reads them, on the kitchen console too, and they can stay up until a date.
  Notes and lists (a shopping list) have the same visibility rule as events;
  whoever sees a list may tick it, add to it and clear what is done, while
  renaming or deleting it is for whoever wrote it or an adult. The console
  shows the board and the family's lists: anyone may tick a line there, and
  writing a post-it asks who is writing (a face and a PIN).
- **Phones.** Each person can link a phone (on their page, or the admin for
  anyone): a user name and an app password, shown once, revocable. The
  phone's own calendar app then shows, with reminders, the events that
  person may see, in up to four calendars: Family, Adults, their own, and
  one per child for an adult. iPhone and iPad get a configuration profile to
  install; Android uses DAVx⁵. A change or an event added on a phone reaches
  the page and the other phones within a minute (at once when the phone
  writes through the server). A change someone may not make, like a child
  deleting a family event, is undone at the next pass.

  Under it is [Radicale](https://radicale.org) (CalDAV, GPL-3.0), on
  loopback only. Radicale has no shared calendars, so FamilyLife writes each
  event into every calendar of every person who may see it, and phones talk
  to Radicale only through FamilyLife's `/dav`, which checks the app
  password and keeps each phone to its own calendars. Times are the
  family's wall-clock times (`FAMILY_TZ`); reminders go off the evening
  before a whole-day event (and three days before a deadline) and an hour
  before a timed one.

Known limit: Ask's rule for "what should I do" questions is still
HealthFile's. A question like "should I pay this bill?" gets the answer that
sends it to the doctor. Each module will get its own rule.

All of it is enforced in one place, `store.as(viewer)` in
[src/store.js](src/store.js). Routes, search and Ask only get that view of
the store. [test/access.test.js](test/access.test.js) checks it through the
HTTP API.

| Module | Default visibility | Kinds |
| --- | --- | --- |
| Health | owner | lab report, visit letter, prescription, vaccination, imaging report, discharge letter, medical invoice, health insurance |
| Taxes | adults | income certificate (CU), tax return (730), tax payment (F24), tax office notice |
| Holidays | family | travel booking |
| Car | adults | car insurance, car tax, inspection, service or repair |
| Home | adults | utility bill, rent, mortgage or home insurance |
| School | family | school report, notice, enrolment or fee |
| Family | adults | identity document, bank statement, contract, other |

## How well it reads, with the wider prompt

The reader's prompt now lists the kinds of all modules and asks for the
dates. The question was whether that costs anything on the health documents
HealthFile read well. It was measured on the same 23 synthetic PDFs, with
the same model (Qwen3.5-4B on the RTX 3060) and the same ground truth, one
run per version:

- **Kind, person and every lab value:** as before (23/23 and 170/170).
- **Medications:** 9 of 10 found, against 8 of 10 before.
- **Date:** the first version of the prompt got one document's date wrong.
  An added rule fixed it: 23/23 again.

Details in [MEASUREMENTS.md](MEASUREMENTS.md).

## Run

Requirements, as for HealthFile:

- Node 22.5 or later;
- `pdftoppm` and `pdfinfo` (poppler-utils);
- `convert` and `identify` (ImageMagick);
- a `qvac serve` with a vision model, a text model and an embedding model.

```bash
npm test                 # 108 tests, mock mode, no models needed (the phone tests use Radicale when it is installed)
npm run dev              # mock mode on http://127.0.0.1:8101: a fictional family, PIN 1234 for everyone
node src/server.js       # real mode: qvac serve on 127.0.0.1:11434, key in ~/qvac-lab/api-key.txt
```

On the iPad: open `https://<server>:8448/console` in Safari, sign in as the
admin, pair it, then use Share → Add to Home Screen so it opens full screen.
Guided Access (Settings → Accessibility) keeps it on that page.

On the first start of a real archive nobody can sign in yet: the page asks the
first visitor for their name and a PIN, and that person becomes the admin. The
admin then adds people, sets their roles and their first PINs from each
person's page.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT`, `HOST` | `8101`, `127.0.0.1` | where it listens |
| `DATA_DIR` | `~/.local/share/familylife` | database and files (mode 0700) |
| `AUTH` | on | `AUTH=0` turns sign-in off: everyone sees everything, as in HealthFile |
| `COOKIE_SECURE` | off | `1` when the page is reached only over HTTPS (tailscale serve) |
| `DEMO` | off | `1` labels the copy as the fictional family's demo everywhere |
| `READER_MODEL`, `WRITER_MODEL`, `EMBED_MODEL` | `qwen35-4b`, `qwen35-4b`, `embgemma` | `qvac serve` aliases |
| `FAMILY_TZ` | the system's | the family's time zone, e.g. `Europe/Zurich` |
| `CALDAV_URL` | unset | Radicale on loopback, e.g. `http://127.0.0.1:5232`; unset: no phones, the calendar stays on the page |
| `PUBLIC_URL` | unset | the page's address as phones reach it, for links from events to their documents |
| `CALENDAR_POLL_MS` | `60000` | how often the phones' changes are read |

The scripts in [scripts/](scripts/) (corpus loading, import, measurements)
sign in as one person with `FL_PERSON` and `FL_PIN` in the environment.
To fill the demo: set up its first admin on the page, then
`FL_PERSON=<admin> FL_PIN=<pin> FL_DEMO_PIN=<pin> node scripts/reset-demo.mjs`;
`FL_DEMO_PIN` gives the other people of the fictional family a PIN, so every
face shows on the sign-in page and the console.

Services on the home server: [deploy/](deploy/) holds `familylife.service`
(port 8101, HTTPS 8448 on the tailnet) and `familylife-demo.service` (port
8102, HTTPS 8449), each with its own Radicale (`familylife-radicale.service`
on 5232, `familylife-radicale-demo.service` on 5233, loopback only; installed
with `uv tool install radicale`, no sudo). Both run. The family's copy started
from a copy of HealthFile's archive; HealthFile keeps running until it is
retired (M3).

## API

As HealthFile's ([docs/HEALTH.md](docs/HEALTH.md#api)), plus:

| Route | |
| --- | --- |
| `GET /api/session` | sign-in on or off, whether the first setup is needed, the signed-in person, or who can sign in |
| `POST /api/session` | `{ personId, pin }`: signs in, sets the cookie; `429` with `retryAfter` while locked |
| `DELETE /api/session` | signs out |
| `POST /api/setup` | `{ name \| personId, pin }`: only while there is no admin with a PIN; makes the admin |
| `PUT /api/people/<id>/pin` | `{ pin, currentPin? }`: your own PIN (with the current one), or anyone's as admin |
| `PATCH /api/people/<id>` | also `role` (admin only; the last admin stays) |
| `GET /api/documents?module=` | filter by module |
| `PATCH /api/documents/<id>` | also `visibility`; a new `kind` moves the module |
| `GET /api/console/home?days=` | the console's screen: dates coming up, how many documents wait, the faces |
| `POST /api/console` | `{ name }`, admin only, from the tablet: makes this browser a console (cookie `fl_console`) and ends the admin's session there |
| `DELETE /api/console` | admin signed in on the console: unpairs it |
| `GET /api/consoles`, `DELETE /api/consoles/<id>` | admin: list and unpair consoles (a lost tablet) |
| `GET /api/calendar?from=&to=&personId=` | events the viewer may see (each with `canEdit`), dates still to confirm, whether phones are linked |
| `POST /api/events` | `{ title, date, time?, endDate?, type, visibility, personId?, notes? }`; a child adds events for themselves only |
| `GET`, `PATCH`, `DELETE /api/events/<id>` | an event; changed or deleted by its owner, or by an adult when it is shared, a child's or nobody's. An event from a document keeps the document's person and visibility |
| `GET /api/notes` | notes and lists the viewer may see, and the board (post-its still up today); each with `canEdit` |
| `POST /api/notes` | a note `{ title?, body?, items?: [text], visibility, personId? }` or a post-it `{ kind: 'post', body, color?, until? }` (always the family's) |
| `GET`, `PATCH`, `DELETE /api/notes/<id>` | changed or deleted by whoever wrote it, or by an adult (as for events) |
| `POST /api/notes/<id>/items`, `PATCH`/`DELETE /api/notes/<id>/items/<item>`, `POST /api/notes/<id>/clear` | a list's lines: whoever sees the list, the console included |
| `POST /api/documents/<id>/confirm` | also `dates: [{ what, date, time?, type }]`: the dates to file as events (default: all those read) |
| `GET`, `POST`, `DELETE /api/people/<id>/phone` | your own phone, or anyone's as admin: its user name; `POST` makes a new app password and returns it once; `DELETE` unlinks |
| `/dav/…`, `/.well-known/caldav` | CalDAV for the phones (HTTP Basic: user name and app password), passed to Radicale |

Without a session, any browser may call `GET /api/status`, `GET /api/people`
(names and colours only), `GET /api/calendar` and `GET /api/notes`, all
limited to what the whole family may see, and the lines of the family's lists;
every other `/api/` route answers `401`. A console with
nobody signed in may call only its home, `GET /api/status`, a photo upload
(`POST /api/documents`), `POST /api/ask`, the two voice routes, `GET
/api/notes` and the lines of the family's lists; everything else answers
`401`. Requests that
change something are refused (`403`) when the browser says they come from
another site.

- `GET /api/ops` (for [qvac-dashboard](https://github.com/cloudeeo/qvac-dashboard)'s cockpit): only from this machine and only with the bearer token in `~/.local/share/familylife/ops-token` (made at first start, mode 0600; `OPS_TOKEN_FILE`, `OPS=0` turns the route off); requests forwarded by `tailscale serve` are refused. `?since=<cursor>` returns `{ app, version, startedAt, now, mock, summary: [{ id, label: { it, fr, en }, value, warn? }], models: [{ model, purpose, calls, errors, p50, p95, lastError }], events: [{ seq, at, kind, who?, model?, purpose?, ms?, ok, detail? }], cursor, gap }`. Events say who did what and how long it took (sign-in, upload, reading, review, ask, voice, note, event, refused phone, error, and each call to qvac serve), never document text, titles, values, questions or answers. The last 2 000 events are kept in memory.

## What it is not

The same line as HealthFile, widened. FamilyLife reads, files, finds and
reminds. It gives no diagnosis, treatment or dose (the doctor decides) and no
tax or legal advice (the accountant or the CAF decides).

## Licence

MIT, see [LICENSE](LICENSE).
