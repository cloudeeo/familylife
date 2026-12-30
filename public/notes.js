// The family's board (post-its everyone reads) and its notes and lists (a
// shopping list), on the home page. The page's helpers come in through `ctx`,
// set once by app.js.

import './notes-i18n.js';

let ctx;
/** @param {{ el, api, t, toast, fmtDate, state, personOf, colorOf, initials, render }} c */
export function setup(c) {
  ctx = c;
}

export const COLORS = ['yellow', 'pink', 'blue', 'green', 'orange'];

/** Notes and the board, as the signed-in person may see them; null when they cannot be read. */
export async function load() {
  try {
    return await ctx.api('notes');
  } catch {
    return null;
  }
}

const firstName = (p) => (p ? p.name.split(/\s+/)[0] : null);
const me = () => ctx.state.session?.person ?? null;
const isChild = () => me()?.role === 'child';

// The board ------------------------------------------------------------------------

export function boardSection(data, slot) {
  const { el, t } = ctx;
  const posts = data.board;
  return el('section', { class: 'card board' },
    el('h2', {}, t('board.title'), el('span', { class: 'sub', text: t('board.sub') }),
      // nobody signed in: the board is read, not written
      me() ? el('button', { type: 'button', class: 'chip primary', text: `+ ${t('board.add')}`, onclick: () => openForm(slot, postForm(null)) }) : null),
    posts.length ? el('div', { class: 'postits' }, posts.map(postIt)) : el('p', { class: 'empty', text: t('board.empty') }));
}

function postIt(n) {
  const { el, t, api, toast, personOf, fmtDate } = ctx;
  const who = firstName(personOf(n.createdBy));
  const node = el('article', { class: `postit c-${n.color || 'yellow'}${n.canEdit ? ' editable' : ''}` },
    el('p', { class: 'txt', text: n.body }),
    el('footer', {},
      el('span', { text: [who, fmtDate(n.created.slice(0, 10), { day: 'numeric', month: 'short' })].filter(Boolean).join(' · ') }),
      n.until ? el('span', { class: 'until', text: t('board.untilShort', { date: fmtDate(n.until, { day: 'numeric', month: 'short' }) }) }) : null),
    n.canEdit ? el('div', { class: 'post-acts' },
      el('button', { type: 'button', class: 'mini', 'aria-label': t('notes.edit'), text: '✎', onclick: () => node.replaceWith(postForm(n)) }),
      el('button', { type: 'button', class: 'mini', 'aria-label': t('board.remove'), text: '×', onclick: async () => {
        if (!confirm(t('board.confirmRemove'))) return;
        try {
          await api(`notes/${n.id}`, { method: 'DELETE' });
          ctx.render();
        } catch (e) {
          toast(e.message);
        }
      } })) : null);
  return node;
}

function swatches(current) {
  const { el, t } = ctx;
  let value = current || 'yellow';
  const wrap = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': t('board.color') });
  const paint = () => {
    for (const b of wrap.children) b.setAttribute('aria-checked', String(b.dataset.c === value));
  };
  wrap.append(...COLORS.map((c) => el('button', { type: 'button', role: 'radio', class: `sw c-${c}`, dataset: { c }, 'aria-label': t(`board.c.${c}`), onclick: () => ((value = c), paint()) })));
  paint();
  return { node: wrap, get value() { return value; } };
}

function postForm(n) {
  const { el, t, api, toast } = ctx;
  const text = el('textarea', { rows: 3, maxlength: 500, required: true, placeholder: t('board.placeholder') }, n?.body ?? '');
  const until = el('input', { type: 'date', value: n?.until ?? '' });
  const color = swatches(n?.color);
  const form = el('form', { class: 'note-form card', onsubmit: async (e) => {
    e.preventDefault();
    if (!text.value.trim()) return;
    try {
      const body = { body: text.value, color: color.value, until: until.value || null };
      await api(n ? `notes/${n.id}` : 'notes', { method: n ? 'PATCH' : 'POST', body: n ? body : { ...body, kind: 'post' } });
      ctx.render();
    } catch (err) {
      toast(err.message);
    }
  } },
    el('h3', { text: n ? t('board.editTitle') : t('board.add') }),
    el('label', { class: 'field' }, el('span', { text: t('board.text') }), text),
    el('div', { class: 'grid-2' },
      el('div', { class: 'field' }, el('span', { text: t('board.color') }), color.node),
      el('label', { class: 'field' }, el('span', { text: t('board.until') }), until)),
    el('p', { class: 'hint', text: t('board.everyone') }),
    el('div', { class: 'row-actions' }, el('button', { type: 'submit', class: 'chip primary', text: t('notes.save') }), el('button', { type: 'button', class: 'chip', text: t('notes.cancel'), onclick: () => ctx.render() })));
  setTimeout(() => text.focus(), 0);
  return form;
}

// Notes and lists ------------------------------------------------------------------------

/**
 * A card of notes and lists. The home page shows the shared ones; a person's own space passes
 * its private ones with { title, add, empty, visibility: 'owner' }.
 */
export function notesSection(data, slot, o = {}) {
  const { el, t } = ctx;
  const list = o.notes ?? data.notes;
  return el('section', { class: 'card notes' },
    el('h2', {}, o.title ?? t('notes.title'),
      me() ? el('button', { type: 'button', class: 'chip primary', text: `+ ${o.add ?? t('notes.add')}`, onclick: () => openForm(slot, noteForm(null, o.visibility)) }) : null),
    list.length ? el('div', { class: 'note-grid' }, list.map(noteCard)) : el('p', { class: 'empty', text: o.empty ?? t('notes.empty') }));
}

function noteCard(n) {
  const { el, t, api, toast, personOf } = ctx;
  const owner = personOf(n.personId);
  const done = n.items.filter((x) => x.done).length;
  const call = async (path, opts) => {
    try {
      await api(`notes/${n.id}${path}`, opts);
      ctx.render();
    } catch (e) {
      toast(e.message);
    }
  };
  const add = el('input', { type: 'text', maxlength: 200, placeholder: t('notes.addItem'), enterkeyhint: 'done' });
  const node = el('article', { class: 'note' },
    el('header', {},
      el('h3', { text: n.title || (n.items.length ? t('notes.untitledList') : t('notes.untitled')) }),
      n.visibility !== 'family' ? el('span', { class: 'tag', text: n.visibility === 'owner' && owner ? t('notes.only', { name: firstName(owner) }) : t(`vis.${n.visibility}`) }) : null),
    n.body ? el('p', { class: 'body', text: n.body }) : null,
    n.items.length ? el('ul', { class: 'checklist' }, n.items.map((x) => el('li', { class: x.done ? 'done' : '' },
      el('label', {},
        el('input', { type: 'checkbox', checked: x.done, onchange: (e) => call(`/items/${x.id}`, { method: 'PATCH', body: { done: e.target.checked } }) }),
        el('span', { text: x.text })),
      el('button', { type: 'button', class: 'mini', 'aria-label': t('notes.removeItem'), text: '×', onclick: () => call(`/items/${x.id}`, { method: 'DELETE' }) })))) : null,
    el('form', { class: 'add-item', onsubmit: (e) => {
      e.preventDefault();
      if (add.value.trim()) call('/items', { method: 'POST', body: { text: add.value } });
    } }, add, el('button', { type: 'submit', class: 'chip', text: '+' })),
    el('footer', { class: 'row-actions' },
      done ? el('button', { type: 'button', class: 'chip', text: t('notes.clearDone', { n: done }), onclick: () => call('/clear', { method: 'POST' }) }) : null,
      n.canEdit ? el('button', { type: 'button', class: 'chip', text: t('notes.edit'), onclick: () => node.replaceWith(noteForm(n)) }) : null,
      n.canEdit ? el('button', { type: 'button', class: 'chip', text: t('notes.delete'), onclick: () => confirm(t('notes.confirmDelete')) && call('', { method: 'DELETE' }) }) : null));
  return node;
}

function noteForm(n, visibility = 'family') {
  const { el, t, api, toast } = ctx;
  const title = el('input', { type: 'text', maxlength: 120, value: n?.title ?? '', placeholder: t('notes.titleHint') });
  const body = el('textarea', { rows: 3, maxlength: 5000 }, n?.body ?? '');
  const items = n ? null : el('textarea', { rows: 4, placeholder: t('notes.itemsHint') });
  const vis = el('select', {}, ['family', 'adults', 'owner'].filter((v) => !isChild() || v !== 'adults').map((v) => el('option', { value: v, text: v === 'owner' ? t('notes.onlyMe') : t(`vis.${v}`), selected: v === (n?.visibility ?? visibility) })));
  const field = (key, input) => el('label', { class: 'field' }, el('span', { text: t(`notes.f.${key}`) }), input);
  const form = el('form', { class: 'note-form card', onsubmit: async (e) => {
    e.preventDefault();
    const b = { title: title.value || null, body: body.value || null, visibility: vis.value };
    if (!n) b.items = items.value.split('\n').map((x) => x.trim()).filter(Boolean);
    if (!b.title && !b.body && !b.items?.length && !n?.items.length) return toast(t('notes.needSomething'));
    try {
      await api(n ? `notes/${n.id}` : 'notes', { method: n ? 'PATCH' : 'POST', body: b });
      ctx.render();
    } catch (err) {
      toast(err.message);
    }
  } },
    el('h3', { text: n ? t('notes.editTitle') : t('notes.add') }),
    field('title', title),
    field('body', body),
    items ? field('items', items) : null,
    field('vis', vis),
    el('div', { class: 'row-actions' }, el('button', { type: 'submit', class: 'chip primary', text: t('notes.save') }), el('button', { type: 'button', class: 'chip', text: t('notes.cancel'), onclick: () => ctx.render() })));
  setTimeout(() => title.focus(), 0);
  return form;
}

export const newNoteForm = (visibility) => noteForm(null, visibility);
export const newPostForm = () => postForm(null);

/** Show one form at a time in the home page's slot, scrolled into view. */
export function openForm(slot, form) {
  slot.replaceChildren(form);
  slot.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
