# FamilyLife: the family's paperwork, calendar and errands, handled at home

Name: **FamilyLife**. Draft of 27 December 2026.

## 1. What it is

A web application for one family, running on the home server next to `qvac serve`. It grows out of HealthFile: the same idea (photograph or upload a document, it is read, filed under the right person, searchable, answerable with citations) applied to everything a family keeps track of: health, the calendar, taxes, holidays, the car, the house, school. On top of the documents it keeps one list of dates and deadlines, synchronised with the family's phone calendars, and it runs **agents**: small, scoped assistants that watch for something and act on it, each one created by the family from the page or by voice and confirmed before it runs.

Every model runs on the home server through QVAC. What leaves the house is listed, per feature and per agent, and is nothing by default.

## 2. Decisions taken (27 Dec 2026)

| Question | Decision |
| --- | --- |
| Relation to HealthFile | New public repository. HealthFile's code becomes the **Health** module; the real archive migrates. The HealthFile repository stays published as the history and the measurements. |
| Calendar | **Radicale** (CalDAV, GPL-3.0) on omen01. Phones subscribe in their native calendar app; the app and the agents read and write through CalDAV. Nothing goes to Google or Apple. |
| Agents | Created from the page (a form) or by voice/chat ("create an agent that…": the model fills the form, the family confirms). Every action that writes or sends asks for confirmation unless the agent's card says otherwise and the action is on the safe list (section 7). |
| First module after the core | **Calendar and deadlines**, which also completes HealthFile's missing reminders (its M3). |
| E-mail | Yes: booking confirmations, bills and notices are read from the family's mailbox (IMAP, read-only), opt-in per mailbox, listed as an outbound connection. After M2. |
| Voice | Jarvis (home-router) becomes the voice front of FamilyLife: the satellite and the wake word stay in Jarvis, the questions and actions go to FamilyLife. After M2. |
| CPU model | A 35B model on the CPU for long agent runs is accepted; Qwen3.6-35B-A3B or Qwen4-35B-A3B chosen by the tool-call measurements. |

## 3. Who uses it

A family of two to six people on the same tailnet, from phones and laptops. Unlike HealthFile v0.1, **per-person access is required from the start**: taxes and adults' health are not for everyone in the house.

- Roles: `admin` (adds people, manages agents and integrations), `adult`, `child`.
- Each document and each date has an owner and a visibility: `owner`, `adults`, `family`. Defaults per module: Health `owner` (children's records visible to their parents), Taxes `adults`, Calendar `family`, Holidays `family`.
- Sign-in: a PIN per person (M0), then a passkey per person on each device next to it; the session is per device. Tailnet membership remains the outer wall.
- Retrieval, Ask, the calendar and the agents all apply the same visibility check, in one place in the store, tested.

## 4. Architecture

Same shape as HealthFile and qvac-dashboard: Node 22, no framework, `node:sqlite`, vanilla JS page with it/fr/en, `node --test`, mock mode for development, demo and screenshots.

```
            phones (CalDAV)        browser / PWA / voice
                  │                       │
             Radicale  ◄──CalDAV──►  FamilyLife server ──► qvac serve (models, embeddings, vector stores)
                                      │   core: people, access, documents, dates, ask, trace
                                      │   modules: calendar, health, taxes, holidays, …
                                      │   agents: runner, triggers, tool registry
                                      └──► MCP tool servers (local by default; outbound only when an agent's card allows it)
```

### 4.1 Core (taken from HealthFile)

- **People and access** (section 3).
- **Documents**: upload, page rendering, reading with the vision model into JSON, review before filing, originals never modified, chunks embedded. What changes: the reader first classifies the document by **module and kind**, then applies that module's extraction schema. Each module declares its kinds and schema (HealthFile's lab report, prescription, …; an F24, a tax certificate, a booking confirmation, an insurance policy, a car tax notice, …).
- **Dates**: one table of events and deadlines, each with owner, visibility, the module, the source document and page when there is one, and its CalDAV identity. Found at reading time ("follow-up in 6 months", "payment due 16/06", "flight 12/08 07:40", "passport expires 03/2027") and proposed, never filed without a confirm.
- **Ask**: one chat across modules with citations `[doc 12, p. 2]`, scoped by the asker's visibility; each module can add its own retrieval (Health's measurements table, Taxes' sums).
- **Trace**: HealthFile's record of decisions (who, what, before and after, which model and version) extended to agents' runs and actions.
- **Voice**: HealthFile's speech path (TranscribePsy or Whisper in, Supertonic out, numbers and dates written out before synthesis).

### 4.2 Calendar and deadlines (first module)

- Radicale serves one calendar per person plus a shared family calendar, and a task list (VTODO) for deadlines. Accounts in Radicale map to FamilyLife people; the page shows the subscription link for each phone.
- FamilyLife writes the events and tasks it files (with the source document in the description as a tailnet link) and reads what the family adds from their phones, so Ask and the agents know about both.
- Reminders: CalDAV alarms (the phone notifies, with no push service needed). An optional self-hosted **ntfy** for agent messages that are not calendar events, decided later.
- Views: today and the week ahead per person and for the family; overdue deadlines; everything a given document generated.

As built in M1 (December 2026):
- Radicale has no shared calendars, so FamilyLife writes each event into every calendar of every person who may see it (Family, Adults, the person's own, one per child for an adult) and is the only one that decides who sees what. Phones never reach Radicale directly: they talk CalDAV to FamilyLife's `/dav` with a per-person app password, and FamilyLife passes the request on with the user's name (Radicale `http_x_remote_user`, `owner_only`).
- Deadlines are whole-day events with two reminders, not a VTODO task list: every phone calendar shows events, while VTODO support varies (iOS Calendar ignores it). "Done" is kept on the page. A task list can come later if the family misses it.
- A phone's change or new event comes back within a minute (at once when it writes through `/dav`); a change by someone who may not make it is written back as it was.

### 4.3 Later modules

- **Health**: HealthFile as it is (timeline, values and charts, Ask with citations, voice), with its boundary unchanged: it reads, files, charts and explains documents, and sends every "what should I do" to the doctor (HealthFile SPEC section 9). Its pending M3 (explain with MedPsy, export for the doctor) moves here.
- **Taxes** (Italy first): CU, 730 and its receipts, F24, IMU, the car tax. Deductible expenses gathered from the documents already filed (medical receipts from Health, school, sport, insurance), each with its source; the yearly deadlines as tasks. Same boundary as Health: it gathers, sums and reminds, and says "check with your CAF or accountant"; it does not compute what is owed or file anything.
- **Holidays**: trips built from booking confirmations (flights, hotels, trains, car hire), travel documents with expiry dates for every person (passport, ID card, health card), checklists per trip. Web search only when asked, through the local SearXNG, and marked as leaving the house.
- **Car, house, school**: insurance, inspections, bills, maintenance, school calendars and forms. Each one is mostly kinds and schemas on the core, little new code.

## 5. Models and where they run

| Role | Model | Where | Notes |
| --- | --- | --- | --- |
| Reading pages, classifying, extracting dates | `qwen35-4b` (Qwen3.5-4B, vision) | GPU | as in HealthFile |
| Ask, interactive agent steps, tool calls | `qwen35-4b`; `botpsy` as a tool router where it measures better | GPU | `reasoning_budget: 0` for speed |
| Longer agent runs, summaries, planning | `qwen35b` (Qwen3.6-35B-A3B) or `qwen4-35b` (Qwen4-35B-A3B) | CPU | measured first: in section 17 of the qvac-lab draft Qwen4 got more of the harder questions right, but generated more slowly |
| Embeddings | `embgemma` | CPU | vector stores in `qvac serve` |
| Voice | TranscribePsy / Whisper, Supertonic 3 | GPU | already served |

One queue in front of `qvac serve` with two priorities: people first, agents after. Agent runs that need the 35B models are scheduled outside busy hours by default. VRAM stays the constraint (about 10.6 of 12 GB used): no new GPU model without moving one off first.

## 6. Open source, only where it earns its place

| Component | Licence | Why |
| --- | --- | --- |
| Radicale | GPL-3.0 | CalDAV/CardDAV server; native calendars on phones without a cloud. Runs as its own service; FamilyLife talks to it over HTTP, so its licence does not reach FamilyLife's code. |
| SearXNG | AGPL-3.0 | Already running on omen01; the only web search, opt-in per agent or request. |
| `@modelcontextprotocol/sdk` | MIT | MCP client for agent tools; the QVAC SDK ships an MCP example and types (`McpClient`, tool search for deferred tools). |
| ntfy (optional) | Apache-2.0 / GPL-2.0 | Self-hosted push for agent messages, if calendar alarms are not enough. |

Considered and not taken: **Paperless-ngx** (it would duplicate the reading pipeline with a heavier stack, and its OCR is weaker than the vision model on photos; an import from it can come later); **Nextcloud** (too much for a calendar); cloud calendars (data leaves the house).

## 7. Agents

An agent is a card stored in the database:

| Field | Meaning |
| --- | --- |
| name, owner, purpose | who it belongs to and what it is for, in one sentence |
| model | an alias from section 5 |
| instructions | its prompt, written or generated, always visible and editable |
| data scope | the modules and people it may read, never wider than its owner's |
| tools | an allowlist from the tool registry (below) |
| triggers | schedule (cron), event (a document of a kind is filed, a date is N days away, a calendar change), or on request (page, chat, voice) |
| outbound | `none` (default) or a list of named destinations (SearXNG, a given site); shown on the card and in every run |
| approvals | which actions run without asking: only the safe list, chosen per agent |
| limits | steps per run, runs per day, time per run |

**Tool registry.** Internal tools (read documents, search, read and propose dates, write a calendar event, create a task, send a message to a person in the app, compute with dates and amounts) plus tools from MCP servers the admin registers. Each tool declares whether it reads or writes, and whether it leaves the house. **Safe list**: read-only tools and proposals (a proposed event is a draft until a person confirms). Writing to the calendar, messaging, and anything outbound need a confirm unless the card allows it for that tool.

**Hard rules, enforced in code and tested**:
- an agent that can read Health or Taxes has `outbound: none`; the editor refuses the combination;
- an agent cannot create or edit agents, nor widen its own scope, tools or approvals;
- every run is in the trace: trigger, model and version, each tool call with its arguments and result size, what was proposed, what was confirmed and by whom;
- an agent's run can be stopped from the page, and an agent can be paused.

**Creating one by voice or chat.** "Create an agent that reminds me two weeks before each car inspection and books nothing" → the model fills the card from a fixed schema; the page shows the card with what it may read, what it may do and what leaves the house; nothing runs until the owner confirms. Measured (section 9).

**First agents, as examples and tests**: deadlines from new documents (on filing, propose the dates found); weekly family summary (Sunday evening, the week ahead, read aloud on request); document expiry watch (passports and ID cards 6 months ahead); tax receipts gatherer (on filing a medical or school receipt, add it to the year's deductible list).

## 8. Privacy

HealthFile's rules extend to every module: data under `~/.local/share/familylife/` with mode 0700, real deletion, logs without document text, values or names, no outbound calls except those listed per feature and agent, and the page shows the count. The real archive never appears in commits, screenshots or tests; the public demo is a fictional family, extended to the new modules (fictional tax forms, bookings, car documents).

## 9. Measurements (qvac-lab style)

- **Classification and dates**: on a synthetic corpus per module, module and kind exact; dates found, with their meaning (due, appointment, expiry) exact.
- **Agent creation**: 30 requests in it/fr/en, the card produced against the intended one, field by field; requests that should be refused (Health plus outbound) refused.
- **Tool calls**: per model (`qwen35-4b`, `botpsy`, `qwen35b`, `qwen4-35b`) on 40 agent tasks: right tool, right arguments, steps, time.
- **Load**: an agent run on the CPU model while a person asks on the GPU model.
- First run and steady state separately; single runs said so.

## 10. Milestones

| | Content | Done when |
| --- | --- | --- |
| M0 | Repository; core taken from HealthFile (documents, reading, review, ask, trace, voice) generalised to modules and kinds; people, roles, PIN sign-in, visibility | HealthFile's 60 tests pass in their new home, plus the access tests; demo family runs; the reader with the wider prompt measured on HealthFile's corpus |
| M1 | Radicale service; calendar and deadlines module; dates extracted and proposed; phones subscribed | the demo family's phones show events filed from documents, and edits on the phone appear in the app |
| M2 | Agents: card, registry, runner, triggers, editor, voice creation, trace | the four example agents run on the demo, measurements of section 9 done |
| M3 | Health module live; the real archive migrated; `healthfile` services retired | the real archive is complete in FamilyLife, checked document by document against HealthFile |
| M4 | Taxes | the demo family's 2026 receipts gathered with sources |
| M5 | Holidays, then car, house, school | |

## 11. Open questions

- Which mail provider and how its credentials are kept (an app password in a file outside the repository, as the qvac serve key).
- How Jarvis hands a question to FamilyLife and on whose behalf (the satellite knows the room, not the person).
- Qwen4-35B-A3B or Qwen3.6-35B-A3B as the CPU model: decided by the tool-call measurements, not before.
