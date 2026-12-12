// Plans workspace (docs/plans-workspace-design.md): every plan in an index on the left
// (closed ones too, sorted by a column you pick, filtered); the one picked in the middle, made
// for big plans: an overview (the tree folded to its parts, each with its progress, a state
// filter), its timeline (what happened, by day) and a search over all of it (when was X
// done?); the details docked on the right as an inspector, following the cursor. What
// changed since you last read a plan is marked in place; nothing moves on its own.
import { outcome, changedSince, filterRows, sortRows, keepOrder, partStats, keepTasks, teamItems, timeline, terms, SOURCES } from './plan.mjs';

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false && c !== '') e.append(c instanceof Node ? c : String(c));
  return e;
}

// a plan's colour, as the cockpit's (public/app.js colourOf): the same plan, the same colour
const COLOURS = ['blue', 'mauve', 'teal', 'peach', 'flamingo', 'sapphire', 'green', 'yellow'];
function colourOf(key) {
  let x = 0;
  for (const ch of key) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return `color-mix(in srgb, var(--${COLOURS[x % COLOURS.length]}) 70%, transparent)`;
}
const STATE = { todo: 'to do', in_progress: 'at work', review: 'in review', blocked: 'waiting', done: 'done', failed: 'failed', cancelled: 'cancelled' };
const PLAN_STATE = { active: 'active', paused: 'paused', completed: 'completed', failed: 'failed', cancelled: 'cancelled' };
function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - Date.parse(ts)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
}
const when = (ts) => (ts ? new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const LAYOUT = (k) => `atf.layout.plans.${k}`;
const SEEN = 'atf.plans.seen'; // plan key -> the last seq read
const seenAll = () => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) || '{}');
  } catch {
    return {};
  }
};
const seenOf = (key) => seenAll()[key];
function setSeen(key, seq) {
  const all = seenAll();
  all[key] = seq;
  localStorage.setItem(SEEN, JSON.stringify(all));
}

export async function search(atf, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const r = await atf.fetch('index').catch(() => ({ rows: [] }));
  return r.rows
    .filter((x) => words.every((w) => `${x.title} ${x.project} ${x.goal}`.toLowerCase().includes(w)))
    .slice(0, 8)
    .map((x) => ({ label: x.title, detail: `read the plan · ${x.project}${x.open ? '' : ` · ${x.status}`}`, icon: '▦', run: async () => (await atf.switchTo('plans'), PICK?.(x.key)) }));
}
let PICK = null; // the mounted workspace's pick(key), for the search

export default function mount(host, atf) {
  if (!document.getElementById('ws-plans-css')) document.head.append(el('link', { id: 'ws-plans-css', rel: 'stylesheet', href: '/ws/plans/plans.css' }));
  const S = {
    rows: [], // the index's rows, as the server sent them
    order: [], // their keys in the order shown (kept while plans change)
    sort: localStorage.getItem(LAYOUT('sort')) || 'activity',
    desc: localStorage.getItem(LAYOUT('desc')) !== 'false',
    show: localStorage.getItem(LAYOUT('show')) || 'open',
    q: '',
    sel: localStorage.getItem(LAYOUT('sel')) || null, // the plan read
    doc: null, // {root, project, plan} of the plan read
    loading: false,
    error: null,
    seen: null, // what had been read of the plan shown, when it was opened (its marks)
    shownTask: null, // the task the inspector shows (of the plan read)
    mode: localStorage.getItem(LAYOUT('mode')) || 'tree', // the plan as 'tree' (Overview) or 'time' (Timeline)
    filter: 'all', // the overview's state filter: all | left | working | waiting | done
    unfold: new Set(), // the parts unfolded in the overview
    q2: '', // the Search's words (kept from plan to plan)
    src: 'all', // the Search's source shown: all | log | docs | written | scratch | runs
    found: null, // the Search's last answer: {for: plan key|words, plan, q, seq (the plan's then), log, files, counts, by, ms, more} | {…, error}
    finding: null, // the plan key|words asked for and not answered yet
    curKey: null, // the row under the cursor (data-key)
    more: false, // the timeline past its first rows
    insp: Number(localStorage.getItem(LAYOUT('insp'))) || 560, // the inspector's width
    docked: false, // the details docked in the inspector column (room for three columns)
    side: localStorage.getItem(LAYOUT('side')) !== 'hidden',
    width: Number(localStorage.getItem(LAYOUT('width'))) || 340,
  };

  // ---------------------------------------------------------------- layout
  const filter = el('input', { class: 'px-field', type: 'search', placeholder: 'Filter plans  i', spellcheck: 'false', oninput: () => ((S.q = filter.value), drawIndex()), onkeydown: (e) => {
    if (e.key === 'Escape') (filter.value ? ((filter.value = ''), (S.q = ''), drawIndex()) : filter.blur()), e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'ArrowDown') e.preventDefault(), filter.blur(), move(0);
  } });
  const shows = el('div', { class: 'px-seg', role: 'tablist' });
  const sorts = el('div', { class: 'px-sorts' });
  const list = el('div', { class: 'px-list', tabindex: '-1' });
  const side = el('aside', { class: 'px-side' }, el('div', { class: 'px-top' }, filter, shows, sorts), list);
  const grip = el('div', { class: 'px-grip g1', title: 'drag: the index wider or narrower' });
  const main = el('main', { class: 'px-main' });
  // the inspector: the details docked here (atf.inspector), beside the document
  const grip2 = el('div', { class: 'px-grip g2', title: 'drag: the inspector wider or narrower' });
  const insp = el('section', { class: 'px-insp' }, el('div', { class: 'px-insp-empty' }, 'Click a task to inspect it here: its actions, live runs and changes.', el('br'), el('span', { class: 'dim' }, 'j k: the next and previous task')));
  const root = el('div', { class: 'px' }, side, grip, main, grip2, insp);
  host.append(root);
  const DOC_MIN = 420; // the document's narrowest beside the inspector
  const INSP_MIN = 380;
  const applySide = () => {
    root.style.setProperty('--px-side', `${S.width}px`);
    root.classList.toggle('noside', !S.side);
    fit();
  };
  /** Three columns where there is room (the details docked beside the document), else the details slide in as elsewhere. */
  function fit() {
    if (!root.clientWidth) return; // not shown: as it was
    const room = root.clientWidth - (S.side ? S.width + 5 : 0) - 5;
    const dock = room >= DOC_MIN + INSP_MIN;
    if (dock) root.style.setProperty('--px-insp', `${Math.round(Math.max(INSP_MIN, Math.min(S.insp, room - DOC_MIN)))}px`);
    root.classList.toggle('noinsp', !dock);
    if (dock === S.docked) return;
    S.docked = dock;
    atf.inspector(dock ? insp : null);
    if (dock && S.sel && !atf.details()) atf.openPlan(S.sel, { replace: false }); // nothing shown yet: the plan read
  }
  new ResizeObserver(fit).observe(root);
  grip2.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip2.setPointerCapture(e.pointerId);
    grip2.classList.add('drag');
    const x0 = e.clientX, w0 = insp.offsetWidth;
    const mv = (ev) => ((S.insp = Math.round(Math.max(INSP_MIN, w0 + x0 - ev.clientX))), fit());
    const up = () => (grip2.removeEventListener('pointermove', mv), grip2.classList.remove('drag'), localStorage.setItem(LAYOUT('insp'), String(S.insp)));
    grip2.addEventListener('pointermove', mv);
    grip2.addEventListener('pointerup', up, { once: true });
  });
  applySide();
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('drag');
    const x0 = e.clientX, w0 = S.width; // by how far it moved: the same with the page zoomed
    const mv = (ev) => ((S.width = Math.round(Math.min(Math.max(w0 + ev.clientX - x0, 220), root.clientWidth - DOC_MIN))), applySide());
    const up = () => (grip.removeEventListener('pointermove', mv), grip.classList.remove('drag'), localStorage.setItem(LAYOUT('width'), String(S.width)));
    grip.addEventListener('pointermove', mv);
    grip.addEventListener('pointerup', up, { once: true });
  });

  // ---------------------------------------------------------------- the index
  const SORT_LABELS = [['activity', 'Activity', 'last change first'], ['progress', 'Progress', 'furthest first'], ['you', 'For you', 'most waiting for you first'], ['title', 'Title', 'A to Z'], ['project', 'Project', 'by project, A to Z']];
  function sortBy(by) {
    if (S.sort === by) S.desc = !S.desc;
    else (S.sort = by), (S.desc = ['activity', 'progress', 'you'].includes(by));
    localStorage.setItem(LAYOUT('sort'), S.sort);
    localStorage.setItem(LAYOUT('desc'), String(S.desc));
    S.order = sortRows(S.rows, S.sort, S.desc).map((r) => r.key);
    drawIndex();
  }
  function setShow(v) {
    S.show = v;
    localStorage.setItem(LAYOUT('show'), v);
    drawIndex();
  }
  const visible = () => {
    const at = new Map(S.rows.map((r) => [r.key, r]));
    return filterRows(S.order.map((k) => at.get(k)).filter(Boolean), S.q, S.show);
  };
  function drawIndex() {
    const counts = { open: S.rows.filter((r) => r.open).length, closed: S.rows.filter((r) => !r.open).length, all: S.rows.length };
    shows.replaceChildren(
      ...[['open', 'Open'], ['closed', 'Closed'], ['all', 'All']].map(([v, label]) => el('button', { role: 'tab', 'aria-selected': String(S.show === v), title: v === 'open' ? 'active and paused plans' : v === 'closed' ? 'completed, failed and cancelled plans' : 'every plan', onclick: () => setShow(v) }, label, el('span', { class: 'n' }, String(counts[v])))),
    );
    sorts.replaceChildren(
      el('span', { class: 'dim' }, 'Sort'),
      ...SORT_LABELS.map(([by, label, tip]) => el('button', { class: S.sort === by ? 'on' : null, title: `${tip} (again: the other way)`, onclick: () => sortBy(by) }, label, S.sort === by ? (S.desc ? ' ↓' : ' ↑') : '')),
    );
    const rows = visible();
    if (!S.rows.length) return list.replaceChildren(el('p', { class: 'px-meta' }, S.error ? S.error : 'Loading the plans…'));
    if (!rows.length) return list.replaceChildren(el('p', { class: 'px-meta' }, S.q ? 'No plan matches.' : S.show === 'closed' ? 'No closed plans.' : 'No open plans.'));
    list.replaceChildren(...rows.map(rowOf));
  }
  function rowOf(r) {
    const seen = seenOf(r.key);
    const changed = seen != null && r.seq > seen && r.key !== S.sel;
    const pct = Math.round(r.progress * 100);
    return el(
      'div',
      { class: `px-row${r.key === S.sel ? ' on' : ''}${r.open ? '' : ' closed'}`, 'data-key': r.key, style: { '--pc': colourOf(r.key) }, onclick: () => pick(r.key) },
      el('div', { class: 'l1' },
        el('span', { class: 'mk' }),
        el('span', { class: 'tt' }, r.title),
        sharedMark(r.key, r.shared),
        changed ? el('span', { class: 'chg', title: `changed since you last read it` }) : '',
        r.forYou ? el('span', { class: 'you', title: `${r.forYou} waiting for you` }, String(r.forYou)) : '',
      ),
      el('div', { class: 'l2' },
        el('span', { class: 'pj' }, r.project),
        r.status !== 'active' ? el('span', { class: `ps ${r.status}` }, PLAN_STATE[r.status] ?? r.status) : '',
        el('span', { class: 'bar', title: `${r.done} of ${r.total} tasks done` }, el('i', { style: { width: `${pct}%` } })),
        el('span', { class: 'nums' }, `${r.done}/${r.total}`),
        r.working ? el('span', { class: 'wk', title: 'tasks at work' }, `${r.working} at work`) : '',
        el('span', { class: 'ag', title: when(r.updated_at) }, ago(r.updated_at)),
      ),
    );
  }

  // ---------------------------------------------------------------- picking a plan
  function leave() {
    if (S.doc) setSeen(S.sel, S.doc.plan.seq);
  }
  async function pick(key, { keepMarks = false } = {}) {
    if (key !== S.sel) {
      leave();
      S.sel = key;
      localStorage.setItem(LAYOUT('sel'), key);
      S.doc = null;
      S.shownTask = null;
      S.unfold = new Set();
      S.filter = 'all';
      S.curKey = null;
      S.more = false;
      body.scrollTop = 0;
    }
    if (!keepMarks) S.seen = seenOf(key) ?? null;
    // the inspector shows the plan until a task is picked (in place of another plan's: no step back to it)
    if (S.docked && atf.details()?.plan !== key) atf.openPlan(key, { replace: !!atf.details() });
    drawIndex();
    list.querySelector('.px-row.on')?.scrollIntoView({ block: 'nearest' });
    await loadDoc();
  }
  PICK = (key) => (S.show !== 'all' && !S.rows.find((r) => r.key === key && (S.show === 'open') === r.open) && setShow('all'), pick(key));
  function move(d) {
    const rows = visible();
    if (!rows.length) return;
    const i = rows.findIndex((r) => r.key === S.sel);
    const n = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + d));
    if (rows[n].key !== S.sel || !S.doc) pick(rows[n].key);
  }
  /** Who `a` is, as the cockpit names people (a shared plan: `human` is the writer's person, `person`). */
  const who = (a, person = null) => (a ? (atf.who?.(S.sel, a, person, S.doc?.team ?? null) ?? (a === 'human' ? 'you' : a)) : '');
  /** A shared plan's ⇄ (who is on it, its sync on hover: the cockpit's own); a closed one's, plain. */
  const sharedMark = (key, shared, team = null) => (shared ? (atf.sharedChip?.(key, team) ?? el('span', { class: 'shchip', title: 'shared with your team' }, '⇄')) : '');
  async function loadDoc() {
    const r = S.rows.find((x) => x.key === S.sel);
    if (!r) return drawDoc();
    S.loading = true;
    drawDoc();
    try {
      const d = await atf.fetch(`plan?root=${encodeURIComponent(r.root)}&id=${encodeURIComponent(r.id)}`);
      if (S.sel !== r.key) return;
      S.doc = d;
      S.error = null;
    } catch (e) {
      S.error = e.message;
    } finally {
      S.loading = false;
    }
    if (S.seen == null) S.seen = S.doc?.plan.seq ?? null; // never read before: nothing marked
    redrawDoc();
  }

  // ---------------------------------------------------------------- the plan (middle)
  // its head (what it is, where it stands), the tools (Overview | Timeline, the state
  // filter, the plan's search: kept while typing), then the tree or the timeline, scrolling
  const dInfo = el('div', { class: 'px-dinfo' });
  const modes = el('div', { class: 'px-seg px-modes', role: 'tablist' });
  const chips = el('div', { class: 'px-chips' });
  const q2 = el('input', { class: 'px-field px-q2', type: 'search', placeholder: 'Search everything in this plan: its log, documents, written files, scratch, run output', spellcheck: 'false',
    oninput: () => ((S.q2 = q2.value), (S.src = 'all'), (S.curKey = null), (body.scrollTop = 0), drawBody(), drawChips()),
    onkeydown: (e) => {
      if (e.key === 'Escape') (q2.value ? ((q2.value = ''), (S.q2 = ''), drawBody()) : q2.blur()), e.stopPropagation();
      if (e.key === 'Enter' || e.key === 'ArrowDown') e.preventDefault(), q2.blur(), cursor(0, true);
    } });
  const dTools = el('div', { class: 'px-dtools' }, modes, chips, q2);
  const body = el('div', { class: 'px-body' });
  main.append(el('div', { class: 'px-dhead' }, dInfo, dTools), body);

  let pendingRedraw = false;
  document.addEventListener('selectionchange', () => pendingRedraw && getSelection()?.isCollapsed && redrawDoc());
  /** Redraw keeping what is read where it was (the first row in view stays at its place), not under a click or a selection. */
  function redrawDoc() {
    if (atf.pressing()) return atf.afterPress(redrawDoc);
    const sel = getSelection();
    if (sel && !sel.isCollapsed && main.contains(sel.anchorNode)) return void (pendingRedraw = true);
    pendingRedraw = false;
    const top = body.getBoundingClientRect().top;
    const anchor = [...body.querySelectorAll('[data-key]')].find((x) => x.getBoundingClientRect().bottom > top + 4);
    const name = anchor?.dataset.key;
    const off = anchor ? anchor.getBoundingClientRect().top - top : 0;
    drawDoc();
    const again = name && body.querySelector(`[data-key="${CSS.escape(name)}"]`);
    if (again) body.scrollTop += again.getBoundingClientRect().top - top - off;
  }

  function drawDoc() {
    const r = S.rows.find((x) => x.key === S.sel);
    main.classList.toggle('empty', !r || !S.doc);
    if (!r || !S.doc) {
      dInfo.replaceChildren();
      return body.replaceChildren(el('div', { class: 'px-empty' }, !r ? (S.rows.length ? 'Pick a plan on the left to read it here.' : '') : S.error ? S.error : 'Loading the plan…'));
    }
    main.style.setProperty('--pc', colourOf(r.key));
    if (!S.doc.plan.shared && (S.filter === 'mine' || S.filter === 'nobody')) S.filter = 'all'; // only a shared plan has them
    drawInfo(r, S.doc.plan, S.doc.project);
    drawBody();
  }
  function drawInfo(r, p, project) {
    const c = p.counts;
    const seg = (n, cls, label) => (n ? el('i', { class: cls, style: { flexGrow: String(n) }, title: `${n} ${label}` }) : '');
    const cp = p.notes.findLast((n) => n.kind === 'checkpoint');
    const why = p.status !== 'active' && p.status_message ? p.status_message : null;
    dInfo.replaceChildren(
      el('div', { class: 'crumbs' }, el('span', { class: 'mk' }), project, ' · ', el('span', { class: 'mono' }, p.id), ' ', sharedMark(r.key, p.shared, S.doc.team), el('span', { class: 'grow' }),
        r.open ? el('button', { class: 'btn', title: 'ask its coordinator, in its terminal', onclick: () => atf.askCoordinator('Where does this plan stand, in a few sentences?', { plan: r.key }) }, 'Ask the coordinator') : ''),
      el('h1', {}, p.title, ' ', el('span', { class: `ps ${p.status}` }, PLAN_STATE[p.status] ?? p.status)),
      el('div', { class: 'sbar', title: ['done', 'review', 'in_progress', 'blocked', 'todo'].filter((k) => c[k]).map((k) => `${c[k]} ${STATE[k]}`).join(' · ') + ` · of ${p.total}` },
        seg(c.done, 'done', 'done'), seg(c.review, 'review', 'in review'), seg(c.in_progress, 'in_progress', 'at work'), seg(c.blocked, 'blocked', 'waiting'), seg(c.todo, 'todo', 'to do'), seg((c.failed ?? 0) + (c.cancelled ?? 0), 'failed', 'failed or cancelled')),
      why || cp ? el('div', { class: 'stand', title: 'where it stands (click: all of it)', onclick: (e) => e.currentTarget.classList.toggle('all') },
        why ? el('b', {}, `${PLAN_STATE[p.status]}: `) : '', why ?? cp.message, !why && cp ? el('span', { class: 'by' }, ` · ${who(cp.actor, cp.person)} ${ago(cp.ts)}`) : '') : '',
    );
    const tl = timeline(p);
    modes.replaceChildren(
      el('button', { role: 'tab', 'aria-selected': String(S.mode === 'tree'), title: 'the tasks as a tree, folded to its parts (t)', onclick: () => setMode('tree') }, 'Overview'),
      el('button', { role: 'tab', 'aria-selected': String(S.mode === 'time'), title: 'what happened, newest first (t)', onclick: () => setMode('time') }, 'Timeline', el('span', { class: 'n' }, String(tl.length))),
      el('button', { role: 'tab', 'aria-selected': String(S.mode === 'find'), title: 'everything in the plan, its files too, searched (/)', onclick: () => setMode('find') }, 'Search'),
    );
    const n = (f) => (f === 'all' ? p.order.filter((id) => !p.tasks[id].children.length).length : [...keepTasks(p, f, S.doc.me)].filter((id) => !p.tasks[id].children.length).length);
    // a shared plan: also whose (yours, nobody's yet: open to take)
    const FILTERS = [['all', 'All', 'every task'], ['left', 'Left', 'what is not done yet'], ['working', 'At work', 'what agents work on now'], ['waiting', 'Waiting', 'questions and reviews'], ['done', 'Done', 'what is done'],
      ...(p.shared ? [['mine', 'Mine', 'the tasks you hold: your coordinator handles them'], ['nobody', 'Nobody’s', 'not held by anyone yet: open to take']] : [])];
    if (S.mode === 'find') return drawChips();
    chips.replaceChildren(...(S.mode === 'tree' ? FILTERS.map(([f, label, title]) => el('button', { class: S.filter === f ? 'on' : null, title, onclick: () => ((S.filter = f), redrawDoc(), drawInfo(r, p, project)) }, label, el('span', { class: 'n' }, String(n(f))))) : []));
  }
  function setMode(m) {
    if (S.mode === m) return;
    S.mode = m;
    localStorage.setItem(LAYOUT('mode'), m);
    S.curKey = null;
    body.scrollTop = 0;
    drawDoc();
  }
  /** The Search's sources, each with how many places it has (a click: that one only). */
  function drawChips() {
    if (S.mode !== 'find') return;
    const f = shownFound();
    const c = f?.counts ?? {};
    const all = Object.values(c).reduce((a, b) => a + b, 0);
    const chip = (k, label, n) => el('button', { class: S.src === k ? 'on' : null, onclick: () => ((S.src = k), (S.curKey = null), (body.scrollTop = 0), drawBody(), drawChips()) }, label, f?.counts ? el('span', { class: 'n' }, String(n ?? 0)) : '');
    chips.replaceChildren(...(S.q2.trim() ? [chip('all', 'All', all), ...Object.entries(SOURCES).map(([k, label]) => chip(k, label, c[k]))] : []));
  }

  function drawBody() {
    if (!S.doc) return;
    const r = S.rows.find((x) => x.key === S.sel);
    const p = S.doc.plan;
    const ch = changedSince(p, S.seen);
    let kids;
    if (S.mode === 'find') {
      if (S.q2.trim()) found();
      // the plan changing redraws only the line on top: the hits stay as they are (rows, cursor, scroll)
      const sig = [S.sel, S.q2.trim(), S.src, S.found, S.finding];
      if (findSig && sig.every((x, i) => x === findSig[i]) && body.firstChild?.classList.contains('px-fhead')) return void body.firstChild.replaceWith(findHead(shownFound()));
      findSig = sig;
      kids = findOf(p);
    } else {
      findSig = null;
      kids = S.mode === 'time' ? timeOf(p, timeline(p), ch) : treeOf(r, p, ch);
    }
    body.replaceChildren(...kids);
    markShown();
    if (S.curKey) body.querySelector(`[data-key="${CSS.escape(S.curKey)}"]`)?.classList.add('cur');
    chips.style.display = S.mode === 'tree' || S.mode === 'find' ? '' : 'none';
    q2.style.display = S.mode === 'find' ? '' : 'none';
    main.classList.toggle('finding', S.mode === 'find');
  }

  // ---- the overview: the tree, folded to its parts
  function treeOf(r, p, ch) {
    const keep = keepTasks(p, S.filter, S.doc.me);
    const shownIds = p.order.filter((id) => {
      if (!keep.has(id)) return false;
      for (let x = p.tasks[id].parent; x; x = p.tasks[x]?.parent) if (!S.unfold.has(x)) return false;
      return true;
    });
    if (!shownIds.length) return [...teamOf(p), el('div', { class: 'px-empty' }, S.filter === 'all' ? 'No tasks yet.' : 'No task is in that state.')];
    const out = [...teamOf(p), ...shownIds.map((id) => rowOf2(p, p.tasks[id], ch))];
    const parts = p.order.filter((id) => p.tasks[id].children.length && keep.has(id));
    if (parts.length) out.splice(out.findIndex((x) => x.classList.contains('px-task')), 0, el('div', { class: 'px-meta px-hint' }, `${parts.length} part${parts.length === 1 ? '' : 's'} with tasks inside: `, el('a', { onclick: () => foldAll(S.unfold.size < parts.length) }, S.unfold.size < parts.length ? 'unfold all' : 'fold all'), ' (e) · h l fold and unfold the one at the cursor'));
    return out;
  }
  function foldAll(open) {
    S.unfold = open ? new Set(S.doc.plan.order.filter((id) => S.doc.plan.tasks[id].children.length)) : new Set();
    redrawDoc();
  }
  function rowOf2(p, t, ch) {
    const parent = t.children.length > 0;
    const shown = parent && t.rollup && !['done', 'failed', 'cancelled', 'review'].includes(t.status) ? t.rollup : t.status;
    const open = S.unfold.has(t.id);
    const o = !parent ? outcome(t) : null;
    const deps = t.deps.filter((d) => p.tasks[d]);
    let right;
    if (parent) {
      const s = partStats(p, t.id, S.doc.me);
      right = [
        s.forYou ? el('span', { class: 'you', title: `${s.forYou} waiting for you` }, String(s.forYou)) : '',
        s.working ? el('span', { class: 'wk' }, `${s.working} at work`) : '',
        s.waiting - s.forYou > 0 ? el('span', { class: 'wt' }, `${s.waiting - s.forYou} waiting`) : '',
        el('span', { class: 'bar', title: `${s.done} of ${s.total} done` }, el('i', { style: { width: `${s.total ? Math.round((s.done / s.total) * 100) : 0}%` } })),
        el('span', { class: 'nums' }, `${s.done}/${s.total}`),
      ];
    } else
      right = [
        deps.length ? el('span', { class: 'after' }, 'after ', deps.map((d, i) => [i ? ', ' : '', el('a', { class: 'mono', title: p.tasks[d].title, onclick: (e) => (e.stopPropagation(), reveal(d)) }, d)])) : '',
        // (a person's own task on a shared plan: its holder says whose)
        t.assignee && !(p.shared && t.holder && who(t.assignee, t.owner_person) === who(t.holder)) ? el('span', { class: 'who' }, who(t.assignee, t.owner_person)) : '',
        el('span', { class: `chip ${shown}` }, STATE[shown] ?? shown),
      ];
    return el('div', { class: `px-task d${Math.min(t.depth, 4)} ${shown}${parent ? ' parent' : ''}${ch.tasks.has(t.id) ? ' new' : ''}`, 'data-key': `t-${t.id}`, 'data-pick': t.id, onclick: () => pickRow(`t-${t.id}`) },
      el('div', { class: 'th' },
        el('span', { class: 'tw', title: parent ? (open ? 'fold (h)' : 'unfold (l)') : null, onclick: parent ? (e) => (e.stopPropagation(), toggleFold(t.id)) : null }, parent ? (open ? '▾' : '▸') : ''),
        el('span', { class: 'mono id' }, t.id),
        el('span', { class: 'tt' }, t.title),
        ch.tasks.has(t.id) ? el('span', { class: 'chg', title: 'changed since you last read it' }) : '',
        el('span', { class: 'grow' }),
        holdOf(p, t),
        right),
      o ? el('div', { class: `out1 ${o.kind}` }, el('span', { class: 'k' }, OUT[o.kind]), o.message) : '');
  }
  /**
   * A shared plan's Team section, above its tasks: what is open for the team (plan questions,
   * for whom or nobody's yet; conflicts; your tasks taken over), yours first. A row opens it
   * as Needs you does (Answer, Take it, Settled, Seen). Nothing open: nothing shown.
   */
  function teamOf(p) {
    if (!p.shared) return [];
    const items = teamItems(p, S.doc.me);
    if (!items.length) return [];
    const ICON = { question: '?', conflict: '⇆', taken: '↷' };
    const whose = (x) => {
      if (x.kind === 'question') return x.mine ? el('span', { class: 'hold mine' }, 'for you') : x.whose ? el('span', { class: 'hold' }, `for ${who(x.whose, x.whose === 'human' ? x.person : null)}`) : el('span', { class: 'hold none', title: 'nobody took it up yet: Take it, in its details' }, 'nobody’s yet');
      if (x.kind === 'conflict') return el('span', { class: `hold${x.mine ? ' mine' : ''}` }, x.persons.map((e) => who(e)).join(', '));
      return el('span', { class: 'hold mine' }, `taken by ${who(x.by)}`);
    };
    const n = items.filter((x) => x.mine).length;
    return [
      el('div', { class: 'px-day px-sect px-team-h' }, 'Team', el('span', { class: 'n' }, ` ${items.length} open${n ? ` · ${n} for you` : ''}`)),
      ...items.map((x) => {
        const key = `n-${x.kind}-${x.id}`;
        return el('div', { class: `px-team ${x.kind}${x.mine ? ' mine' : ''}`, 'data-key': key, 'data-pick': '', 'data-need': x.kind, 'data-id': x.id, onclick: () => pickRow(key), title: x.text },
          el('span', { class: 'ic' }, ICON[x.kind]),
          el('span', { class: 'mono id' }, x.kind === 'conflict' && x.task ? `${x.id} · ${x.task}` : x.id),
          el('span', { class: 'tt' }, x.kind === 'taken' ? `${x.text}: taken over from you` : x.text),
          el('span', { class: 'grow' }),
          whose(x),
          x.kind === 'question' && x.actor ? el('span', { class: 'by dim' }, `asked by ${who(x.actor, x.person)}`) : '',
          el('span', { class: 'ago dim', title: when(x.ts) }, ago(x.ts)));
      }),
      el('div', { class: 'px-day px-sect' }, 'Tasks'),
    ];
  }
  /**
   * A shared plan: who holds task `t` (only their coordinator handles it: docs/team-plans.md),
   * where it differs from the part above it; nothing on a private plan (all of it is yours).
   */
  function holdOf(p, t) {
    if (!p.shared) return '';
    const up = t.parent ? p.tasks[t.parent] : null;
    if (up && up.holder === t.holder) return '';
    const me = S.doc.me;
    const ended = ['done', 'cancelled', 'failed'].includes(t.status);
    if (!t.holder) return ended ? '' : el('span', { class: 'hold none', title: 'nobody holds it yet: open to take (Take, in its details)' }, 'nobody’s');
    const taken = t.taken && t.taken.from === me ? ` · taken over from you by ${who(t.taken.by)}` : '';
    return el('span', { class: `hold${t.holder === me ? ' mine' : ''}`, title: `${t.holder === me ? 'yours: your coordinator handles it' : `${who(t.holder)} holds it: their coordinator handles it`}${taken}` }, t.holder === me ? 'yours' : `${who(t.holder)}’s`);
  }
  const OUT = { done: 'Done', failed: 'Failed', cancelled: 'Cancelled', review: 'Handed in', blocked: 'Asks', checkpoint: 'So far' };
  function toggleFold(id, open = !S.unfold.has(id)) {
    open ? S.unfold.add(id) : S.unfold.delete(id);
    redrawDoc();
  }
  /** Task `id` in view in the overview (its parts unfolded, the filter off if it hides it), the cursor on it. */
  function reveal(id) {
    const p = S.doc.plan;
    S.mode = 'tree';
    if (!keepTasks(p, S.filter, S.doc.me).has(id)) S.filter = 'all';
    for (let x = p.tasks[id]?.parent; x; x = p.tasks[x]?.parent) S.unfold.add(x);
    S.curKey = `t-${id}`;
    drawDoc();
    const at = body.querySelector(`[data-key="t-${CSS.escape(id)}"]`);
    at?.scrollIntoView({ block: 'center' });
    at?.classList.add('flash');
    setTimeout(() => at?.classList.remove('flash'), 1200);
    inspect(id);
  }

  // ---- the timeline, and the search's results
  const KIND = { started: 'started', resumed: 'resumed', review: 'handed in', blocked: 'waiting', done: 'done', failed: 'failed', cancelled: 'cancelled', decision: 'decision', question: 'question', answered: 'answered', dropped: 'dropped', conflict: 'conflict', warning: 'warning', checkpoint: 'checkpoint', info: 'note', feedback: 'feedback', reply: 'reply', commit: 'commit', branch: 'branch', pr: 'merge request', url: 'link', file: 'file', task: 'task' };
  const dayOf = (ts) => {
    const d = new Date(ts);
    const today = new Date();
    const y = new Date(Date.now() - 86400000);
    return d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  };
  /** `text` with the words of the search marked. */
  function marked(text, ws) {
    if (!ws.length || !text) return text ?? '';
    const re = new RegExp(`(${ws.map((w) => w.split(' ').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')).join('|')})`, 'gi');
    return text.split(re).map((part, i) => (i % 2 ? el('mark', {}, part) : part));
  }
  const MAX = 400;
  function timeOf(p, evs, ch, ws = []) {
    if (!evs.length) return [el('div', { class: 'px-empty' }, ws.length ? 'Nothing in this plan matches.' : 'Nothing happened yet.')];
    const out = [];
    let day = null;
    for (const e of evs.slice(0, S.more ? undefined : MAX)) {
      const d = e.ts ? dayOf(e.ts) : 'Undated';
      if (d !== day) out.push(el('div', { class: 'px-day', 'data-key': `d-${d}` }, (day = d)));
      const t = e.task ? p.tasks[e.task] : null;
      const key = e.hit === 'task' ? `k-${e.task}` : e.hit === 'plan' ? 'pl' : `e-${e.seq}`;
      out.push(el('div', { class: `px-ev ${e.kind}${S.seen != null && e.seq > S.seen ? ' new' : ''}`, 'data-key': key, 'data-pick': e.task ?? '', onclick: () => pickRow(key) },
        el('span', { class: 'tm', title: when(e.ts) }, e.ts ? new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''),
        el('span', { class: `kd ${e.kind}` }, KIND[e.kind] ?? e.kind),
        el('div', { class: 'what' },
          el('div', { class: 'on' }, t ? [el('span', { class: 'mono id' }, marked(e.task, ws)), ' ', el('span', { class: 'tt' }, marked(t.title, ws))] : el('span', { class: 'dim' }, 'the plan'), e.actor ? el('span', { class: 'by' }, ` · ${who(e.actor, e.person)}`) : ''),
          e.text ? el('div', { class: 'tx' }, marked(e.text, ws)) : '',
          e.ref ? el('div', { class: 'ref mono' }, /^https?:\/\//.test(e.ref) ? el('a', { href: e.ref, target: '_blank', rel: 'noopener noreferrer', onclick: (ev) => ev.stopPropagation() }, marked(e.ref, ws)) : marked(e.ref, ws)) : '')));
    }
    if (evs.length > MAX && !S.more) out.push(el('div', { class: 'px-meta px-hint' }, `${evs.length - MAX} older: `, el('a', { onclick: () => ((S.more = true), redrawDoc()) }, 'show them')));
    return out;
  }
  // ---- the Search: everything in the plan (server.mjs find), by source; a hit opens at its place
  const TYPE = (t) => String(t).replace(/^(task|plan|question)\./, '').replace(/_/g, ' ');
  // What is shown stays until the next answer is there (no blank “searching…” between two keys),
  // and a plan that changes does not search again on its own: the page says so, a click searches
  const wantOf = () => `${S.sel}|${S.q2.trim()}`;
  let findTimer = 0;
  /** The last answer, if it is this plan's (for other words maybe: the next is on its way). */
  const shownFound = () => (S.found?.plan === S.sel ? S.found : null);
  /** Asks the server for the words typed (a moment after typing) unless it answered them already; redraws when it does. */
  function found() {
    const want = wantOf();
    if ((S.found?.for === want && !S.found.again) || S.finding === want) return;
    const r = S.rows.find((x) => x.key === S.sel);
    const q = S.q2.trim();
    const seq = S.doc?.plan.seq ?? null;
    S.finding = want;
    clearTimeout(findTimer);
    findTimer = setTimeout(async () => {
      let got;
      try {
        got = await atf.fetch(`find?root=${encodeURIComponent(r.root)}&id=${encodeURIComponent(r.id)}&q=${encodeURIComponent(q)}`);
      } catch (e) {
        got = { error: e.message };
      }
      if (S.finding !== want) return;
      S.finding = null;
      S.found = { for: want, plan: r.key, q, seq, ...got };
      if (S.mode === 'find') redrawDoc(), drawChips();
    }, 200);
  }
  let findSig = null;
  /** The line on top of the hits: how many, how fast, whether the plan changed since. */
  function findHead(f) {
    const all = Object.values(f.counts).reduce((a, b) => a + b, 0);
    const again = () => ((f.again = true), drawBody());
    return el('div', { class: 'px-meta px-hint px-fhead' },
      S.finding ? 'searching…' : [all ? `${all} found` : 'Nothing found', ` · ${f.by === 'rg' ? 'ripgrep' : 'read here'}, ${f.ms} ms`, f.more ? ' · the first 200 files shown' : ''],
      !S.finding && S.doc.plan.seq !== f.seq ? [' · the plan changed since: ', el('a', { onclick: again }, 'search again')] : '');
  }
  function findOf(p) {
    if (!S.q2.trim())
      return [el('div', { class: 'px-find-help' },
        el('p', {}, 'Search everything in this plan:'),
        el('ul', {}, ...[['Plan log', 'every event: what was created, said, decided, asked and answered, handed in, done'], ['Documents', 'its documents folder and the documents it lists'], ['Written files', 'what its agents wrote outside the code, each version'], ['Scratch', 'its agents’ temporary files'], ['Run output', 'what its builds, tests and commands printed']].map(([a, b]) => el('li', {}, el('b', {}, a), ` · ${b}`))),
        el('p', { class: 'dim' }, 'Every word must be there (any case); "quotes" for a phrase. ⏎ goes to the hits, j k through them, a hit opens on the right at its place.'))];
    const f = shownFound();
    if (!f) return [el('div', { class: 'px-meta px-hint' }, 'searching…')];
    if (f.error) return [el('div', { class: 'px-meta px-hint c-red' }, f.error), S.finding ? el('div', { class: 'px-meta px-hint' }, 'searching…') : ''];
    const ts = terms(f.q);
    const all = Object.values(f.counts).reduce((a, b) => a + b, 0);
    const mine = S.src === 'all' ? all : (f.counts[S.src] ?? 0);
    const out = [findHead(f)];
    if (!S.finding && all && !mine) out.push(el('div', { class: 'px-meta px-hint' }, `Nothing in ${SOURCES[S.src]}, ${all} elsewhere: `, el('a', { onclick: () => ((S.src = 'all'), drawBody(), drawChips()) }, 'show all')));
    const show = (k) => S.src === 'all' || S.src === k;
    const head = (k, n) => el('div', { class: 'px-day px-sect' }, SOURCES[k], el('span', { class: 'n' }, ` ${n}`));
    if (show('log') && f.log.total) {
      out.push(head('log', f.log.total));
      let day = null;
      for (const e of f.log.events) {
        const d = e.ts ? dayOf(e.ts) : 'Undated';
        if (d !== day) out.push(el('div', { class: 'px-day px-sub', 'data-key': `d-${d}` }, (day = d)));
        const t = e.task ? p.tasks[e.task] : null;
        out.push(el('div', { class: 'px-ev', 'data-key': `e-${e.seq ?? e.line}`, 'data-pick': e.task ?? '', onclick: () => pickRow(`e-${e.seq ?? e.line}`) },
          el('span', { class: 'tm', title: when(e.ts) }, e.ts ? new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''),
          el('span', { class: 'kd' }, TYPE(e.type)),
          el('div', { class: 'what' },
            el('div', { class: 'on' }, e.task ? [el('span', { class: 'mono id' }, marked(e.task, ts)), ' ', el('span', { class: 'tt' }, t?.title ?? '')] : el('span', { class: 'dim' }, 'the plan'), e.actor ? el('span', { class: 'by' }, ` · ${who(e.actor, e.person)}`) : ''),
            e.text ? el('div', { class: 'tx' }, marked(e.text, ts)) : '')));
      }
      if (f.log.total > f.log.events.length) out.push(el('div', { class: 'px-meta px-hint' }, `${f.log.total - f.log.events.length} older events not shown: more words narrow it`));
    }
    let src = null;
    for (const x of f.files) {
      if (!show(x.src)) continue;
      if (x.src !== src) out.push(head((src = x.src), f.counts[src] ?? 0));
      const dir = x.label.split('/').slice(0, -1).join('/');
      const fk = `f-${x.path}`;
      out.push(el('div', { class: 'px-doc', 'data-key': fk, 'data-pick': '', 'data-file': x.path, onclick: () => pickRow(fk), title: `${x.path}\n${when(x.ts ?? x.mtime)}` },
        el('span', { class: 'nm' }, marked(x.name, ts)), dir ? el('span', { class: 'dir dim' }, marked(dir, ts)) : '',
        x.task ? el('span', { class: 'mono id' }, x.task) : '', el('span', { class: 'grow' }),
        el('span', { class: 'cnt dim' }, x.total ? `${x.total} line${x.total > 1 ? 's' : ''}` : 'by its name'), el('span', { class: 'ago dim' }, ago(x.ts ?? x.mtime))));
      for (const l of x.lines)
        out.push(el('div', { class: 'px-hit', 'data-key': `${fk}:${l.line}`, 'data-pick': '', 'data-file': x.path, 'data-line': l.line, onclick: () => pickRow(`${fk}:${l.line}`) },
          el('span', { class: 'tm mono' }, String(l.line)), el('div', { class: 'tx' }, marked(l.text, ts))));
      if (x.total > x.lines.length) out.push(el('div', { class: 'px-hit more dim' }, el('span'), el('span', {}, `${x.total - x.lines.length} more lines in it`)));
    }
    return out;
  }

  // ---- the cursor (j k), the inspector following it
  /** Task `id` in the inspector (`replace`: in place of what it shows: stepping with j k). */
  function inspect(id, { replace = false } = {}) {
    if (!id) return;
    S.shownTask = id;
    markShown();
    atf.openTask(S.sel, id, { replace });
  }
  function markShown() {
    for (const x of body.querySelectorAll('.sel')) x.classList.remove('sel');
    if (!S.shownTask) return;
    // One row marked: the one picked if it is the task shown, else the task's first (a search or the timeline lists a task many times)
    const mine = S.curKey && body.querySelector(`[data-key="${CSS.escape(S.curKey)}"]`);
    (mine?.dataset.pick === S.shownTask ? mine : body.querySelector(`[data-pick="${CSS.escape(S.shownTask)}"]`))?.classList.add('sel');
  }
  function pickRow(key, { replace = false } = {}) {
    S.curKey = key;
    for (const x of body.querySelectorAll('.cur')) x.classList.remove('cur');
    const row = body.querySelector(`[data-key="${CSS.escape(key)}"]`);
    row?.classList.add('cur');
    const id = row?.dataset.pick;
    if (row?.dataset.need) {
      // a team item: as Needs you opens it; one no longer open (or a closed plan's): what it is about
      const k = row.dataset.need;
      const shown = atf.openNeed?.(S.sel, { [k === 'question' ? 'question' : k === 'conflict' ? 'conflict' : 'taken']: row.dataset.id });
      const t = k === 'taken' ? row.dataset.id : null;
      if (!shown) t ? inspect(t, { replace }) : atf.openPlan(S.sel, { replace: true });
    } else if (row?.dataset.file != null) {
      // a file: at the hit's line, its words marked (the file itself: at its first)
      const line = Number(row.dataset.line) || 0;
      const text = row.querySelector('.tx')?.textContent ?? '';
      atf.openFile(S.sel, row.dataset.file, { replace, find: { terms: terms(S.q2), line, text: line ? text : '' } });
    } else if (id) inspect(id, { replace });
    else if (S.sel) atf.openPlan(S.sel, { replace: true });
  }
  /** The cursor `d` rows down (up: negative); `first`: to the first row. */
  function cursor(d, first = false) {
    const rows = [...body.querySelectorAll('[data-pick]')];
    if (!rows.length) return;
    const i = first ? -1 : rows.findIndex((x) => x.dataset.key === S.curKey);
    const n = i < 0 ? (d < 0 ? rows.length - 1 : 0) : Math.max(0, Math.min(rows.length - 1, i + d));
    const row = rows[n];
    if (row.dataset.key === S.curKey && i >= 0) return;
    pickRow(row.dataset.key, { replace: !!atf.details() });
    row.scrollIntoView({ block: 'nearest' });
  }
  function foldAtCursor(open) {
    const id = S.curKey?.startsWith('t-') ? S.curKey.slice(2) : null;
    const t = id && S.doc?.plan.tasks[id];
    if (!t) return;
    if (t.children.length && open !== S.unfold.has(id)) return toggleFold(id, open);
    if (!open && t.parent) {
      S.unfold.delete(t.parent);
      redrawDoc();
      pickRow(`t-${t.parent}`, { replace: true }); // the inspector follows the cursor up
      body.querySelector(`[data-key="${CSS.escape(S.curKey)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  }

  // ---------------------------------------------------------------- loading and changes
  async function loadIndex() {
    try {
      const { rows } = await atf.fetch('index');
      S.rows = rows;
      S.error = null;
    } catch (e) {
      S.error = e.message;
    }
    S.order = S.order.length ? keepOrder(S.order, S.rows, S.sort, S.desc) : sortRows(S.rows, S.sort, S.desc).map((r) => r.key);
    if (!S.sel || !S.rows.some((r) => r.key === S.sel)) S.sel = visible()[0]?.key ?? null;
    drawIndex();
    const r = S.rows.find((x) => x.key === S.sel);
    if (r && (!S.doc || S.doc.plan.seq !== r.seq || S.doc.plan.id !== r.id)) {
      if (!S.doc) pick(r.key);
      else loadDoc();
    } else if (!r) drawDoc();
  }
  let timer = null;
  atf.on('change', () => (clearTimeout(timer), (timer = setTimeout(loadIndex, 400))));
  atf.on('shown', loadIndex);
  addEventListener('pagehide', leave);
  const hidden = new MutationObserver(() => host.offsetParent === null && leave());
  hidden.observe(host.parentElement ?? host, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });

  // ---------------------------------------------------------------- the frame
  atf.context(() => (S.sel && S.rows.find((r) => r.key === S.sel)?.open ? { plan: S.sel } : {}));
  atf.key('j', 'Plans: down the plan (the inspector follows)', () => cursor(1));
  atf.key('k', 'Plans: up the plan (the inspector follows)', () => cursor(-1));
  atf.key('l', 'Plans: unfold the part at the cursor', () => foldAtCursor(true));
  atf.key('h', 'Plans: fold the part at the cursor (or the one it is in)', () => foldAtCursor(false));
  atf.key('e', 'Plans: unfold or fold every part', () => S.doc && foldAll(S.unfold.size === 0));
  atf.key('t', 'Plans: Overview or Timeline', () => setMode(S.mode === 'tree' ? 'time' : 'tree'));
  atf.key('/', 'Plans: search everything in this plan', () => (setMode('find'), q2.focus(), q2.select()));
  atf.key('i', 'Plans: filter the list of plans', () => (S.side || toggleSide(), filter.focus(), filter.select()));
  atf.key('J', 'Plans: the next plan', () => move(1));
  atf.key('K', 'Plans: the previous plan', () => move(-1));
  atf.key('p', 'Plans: open, closed or all plans', () => setShow({ open: 'closed', closed: 'all', all: 'open' }[S.show]));
  // what the details show: its task marked in the document (a task opened from elsewhere too)
  atf.on('details', (d) => {
    S.shownTask = d && d.plan === S.sel && d.task ? d.task : null;
    markShown();
  });
  function toggleSide() {
    S.side = !S.side;
    localStorage.setItem(LAYOUT('side'), S.side ? 'shown' : 'hidden');
    applySide();
  }
  atf.panel({ id: 'index', label: 'the plans', svg: '<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="M8 4v12M4.5 7.5h2M4.5 10h2M4.5 12.5h2"/>', shown: () => S.side, toggle: toggleSide });
  atf.command({ label: 'Plans: show closed plans too', run: () => setShow('all'), words: 'completed cancelled finished archive' });
  drawIndex();
  drawDoc();
  loadIndex();
  return { unmount: () => (leave(), hidden.disconnect(), atf.inspector(null), (PICK = null)) };
}
