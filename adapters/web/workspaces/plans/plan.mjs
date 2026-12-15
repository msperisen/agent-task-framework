// Plans workspace: what it makes of a folded plan (docs/plans-workspace-design.md), without
// the page or the server: the index's row, the plan as the workspace reads it, outcomes,
// parts, the timeline and the search, sorting and filtering. Used by both parts; tested in test/atf.test.mjs.

export const OPEN = new Set(['active', 'paused']);
const ENDED = new Set(['done', 'failed', 'cancelled']);
// what is not the plan's work: runs (their logs are the live views'), shown elsewhere
const RUN_KINDS = new Set(['maven', 'tests', 'pipeline', 'build', 'deploy', 'wait', 'log']);

/**
 * A plan's row in the index: enough to compare plans at a glance. `forYou`: its items that
 * wait for the human (the server counts them: src/core.mjs driverInbox).
 */
export function indexRow(st, { root, project, forYou = 0, forYouNamed = 0, away = null }) {
  const c = st.counts ?? {};
  return {
    key: `${root}#${st.id}`,
    root,
    id: st.id,
    title: st.title,
    goal: st.goal ?? '',
    project,
    status: st.status,
    open: OPEN.has(st.status) && !away, // put away (src/away.mjs): with the closed ones, read-only
    away: away ? { at: away.at ?? null, freed: away.freed ?? null } : null,
    total: st.total ?? 0,
    done: c.done ?? 0,
    progress: st.progress ?? 0,
    working: c.in_progress ?? 0,
    blocked: c.blocked ?? 0,
    review: c.review ?? 0,
    forYou,
    forYouNamed, // of them addressed to you by name: what a muted plan counts
    shared: !!st.shared,
    coordinator: st.coordinator ?? null,
    created_at: st.created_at ?? null,
    updated_at: st.updated_at ?? null,
    seq: st.last_seq ?? 0,
    checkpoint: st.checkpoint ? { message: st.checkpoint.message, ts: st.checkpoint.ts } : null,
  };
}

/**
 * The plan as the document reads it: its own parts, and per task what was done and decided
 * (its description, acceptance, steps, notes, status changes, the artifacts that are not
 * runs). What drives agents (sessions, attempts, prompts) stays out. `said(c)`: a conflict
 * in a sentence (the server's: src/core.mjs conflictSaid, as Needs you says it).
 */
export function docPlan(st, { said = null } = {}) {
  const tasks = {};
  for (const id of st.order) {
    const t = st.tasks[id];
    tasks[id] = {
      id,
      title: t.title,
      description: t.description ?? '',
      acceptance: t.acceptance ?? [],
      status: t.status,
      rollup: t.rollup_status ?? null, // a parent's: what its parts' states come to
      parent: t.parent ?? null,
      children: t.children ?? [],
      depth: t.depth ?? 0,
      deps: t.deps ?? [],
      waiting_on: t.waiting_on ?? [],
      blocked_for: t.blocked_for ?? null,
      recommend: t.recommend ?? null,
      assignee: t.assignee ?? null,
      reviewer: t.reviewer ?? null,
      owner_person: t.owner_person ?? null,
      // a shared plan (docs/team-plans.md): whose `human` its question or review is, who holds it
      reviewer_person: t.reviewer_person ?? null,
      blocked_person: t.blocked_person ?? null,
      holder: t.holder ?? null,
      taken: t.taken ?? null,
      steps: (t.steps ?? []).map((s) => ({ n: s.n, title: s.title, status: s.status })),
      notes: (t.notes ?? []).filter((n) => n.kind !== 'seen').map(note),
      history: (t.history ?? []).filter((x) => x.type === 'status').map((x) => ({ seq: x.seq, ts: x.ts, actor: x.actor, ...(x.person ? { person: x.person } : {}), from: x.from, to: x.to, message: x.message ?? null, ...(x.blocked ? { blocked: x.blocked } : {}) })),
      artifacts: (t.artifacts ?? []).filter((a) => !a.live && !a.cmd && !RUN_KINDS.has(a.kind)).map((a) => ({ seq: a.seq, ts: a.ts, actor: a.actor, ...(a.person ? { person: a.person } : {}), kind: a.kind, ref: a.ref, description: a.description ?? null })),
      // (the Lanes: when it showed signs of work, when it changed hands)
      activity: [...(t.history ?? []).filter((x) => x.type === 'progress' || x.type === 'step' || x.type === 'steps'), ...(t.notes ?? []).filter((n) => n.kind !== 'seen'), ...(t.artifacts ?? [])].map((x) => x.ts).filter(Boolean).sort(),
      moves: (t.history ?? []).filter((x) => x.type === 'held' || x.type === 'assigned').map((x) => ({ ts: x.ts, type: x.type, to: x.type === 'held' ? x.holder ?? null : x.assignee ?? null, from: x.from ?? null, actor: x.actor, person: x.person ?? null })),
      changes_requested: !!t.changes_requested,
      created_at: t.created_at ?? null,
      started_at: t.started_at ?? null,
      finished_at: t.finished_at ?? null,
      updated_at: t.updated_at ?? null,
    };
  }
  return {
    id: st.id,
    title: st.title,
    goal: st.goal ?? '',
    description: st.description ?? '',
    status: st.status,
    status_message: st.status_message ?? null, // why it was paused or closed
    shared: !!st.shared, // with a team (docs/team-plans.md)
    coordinator: st.coordinator ?? null,
    created_by: st.created_by ?? null,
    created_at: st.created_at ?? null,
    updated_at: st.updated_at ?? null,
    seq: st.last_seq ?? 0,
    total: st.total ?? 0,
    progress: st.progress ?? 0,
    counts: st.counts ?? {},
    docs: st.documents ?? st.docs ?? [],
    notes: (st.notes ?? []).filter((n) => n.kind !== 'seen').map(note),
    // the team's (docs/team-plans.md): plan questions (not a coordinator's own to its person:
    // their conversation), conflicts from writing out of sync
    questions: (st.forder ?? []).map((id) => st.fquestions?.[id]).filter((q) => q && !q.own).map((q) => ({
      id: q.id, seq: q.seq, ts: q.ts, actor: q.actor, person: q.person ?? null, message: q.message, for: q.for ?? null, links: q.links ?? [], status: q.status,
      answer: q.answer ? { seq: q.answer.seq, ts: q.answer.ts, actor: q.answer.actor, person: q.answer.person ?? null, message: q.answer.message } : null,
    })),
    conflicts: Object.values(st.conflicts ?? {}).map((c) => ({ id: c.id, item: c.item, persons: c.persons ?? [], what: c.what ?? null, said: said?.(c) ?? null, seq: c.seq ?? null, ts: c.ts, actor: c.actor, status: c.status })),
    order: st.order,
    tasks,
  };
}
const note = (n) => ({ seq: n.seq, ts: n.ts, actor: n.actor, ...(n.person ? { person: n.person } : {}), kind: n.kind || 'info', message: n.message, ...(n.for ? { for: n.for } : {}) });

/**
 * What a task came to, in its own words: an ended task's last message (done, failed,
 * cancelled), one in review's hand-in, a blocked one's question; else where it stands (its
 * last checkpoint note). {kind: 'done' | 'failed' | 'cancelled' | 'review' | 'blocked' | 'checkpoint', message, ts} or null.
 */
export function outcome(t) {
  const last = t.history.at(-1);
  if (last && last.to === t.status && ['done', 'failed', 'cancelled', 'review', 'blocked'].includes(t.status) && last.message) return { kind: t.status, message: last.message, ts: last.ts };
  const cp = t.notes.findLast((n) => n.kind === 'checkpoint');
  return cp && !ENDED.has(t.status) ? { kind: 'checkpoint', message: cp.message, ts: cp.ts } : null;
}

/** Tasks and notes changed after `seq` (what the human saw last): {tasks: Set, notes: Set of seq}. */
export function changedSince(doc, seq) {
  const tasks = new Set();
  const notes = new Set();
  if (seq == null) return { tasks, notes };
  for (const id of doc.order) {
    const t = doc.tasks[id];
    const marks = [...t.history, ...t.notes, ...t.artifacts].filter((x) => x.seq > seq);
    if (marks.length) tasks.add(id);
    for (const n of t.notes) if (n.seq > seq) notes.add(n.seq);
  }
  for (const n of doc.notes) if (n.seq > seq) notes.add(n.seq);
  return { tasks, notes };
}

/** The index's rows that `q` finds (every word in title, project, goal or id) and `show` keeps ('open' | 'closed' | 'all'). */
export function filterRows(rows, q = '', show = 'open') {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (show === 'open' && !r.open) return false;
    if (show === 'closed' && r.open) return false;
    const hay = `${r.title} ${r.project} ${r.goal} ${r.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export const SORTS = {
  title: (r) => r.title.toLowerCase(),
  project: (r) => `${r.project.toLowerCase()} ${r.title.toLowerCase()}`,
  progress: (r) => r.progress,
  activity: (r) => r.updated_at ?? '',
  you: (r) => r.forYou,
  created: (r) => r.created_at ?? '',
};
/** Rows in the order of column `by` (`desc`: highest first); ties keep the order they had. */
export function sortRows(rows, by = 'activity', desc = true) {
  const f = SORTS[by] ?? SORTS.activity;
  return rows
    .map((r, i) => [r, i])
    .sort(([a, i], [b, j]) => {
      const x = f(a),
        y = f(b);
      return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1) || i - j;
    })
    .map(([r]) => r);
}

/**
 * The index's order kept while plans change: the keys in `prev` stay where they were, new
 * ones come at the end (sorted among themselves), gone ones go. Nothing moves on its own;
 * sorting again is the human's (a column's header). The keys, in that order.
 */
export function keepOrder(prev, rows, by, desc) {
  const at = new Map(rows.map((r) => [r.key, r]));
  const seen = new Set(prev);
  return [...prev.filter((k) => at.has(k)), ...sortRows(rows.filter((r) => !seen.has(r.key)), by, desc).map((r) => r.key)];
}

// ---------------------------------------------------------------- overview and timeline

const LEAF_STATES = { left: (s) => !['done', 'cancelled'].includes(s), done: (s) => s === 'done', working: (s) => s === 'in_progress', waiting: (s) => s === 'blocked' || s === 'review' };
/** A task's leaves (itself when it has no parts). */
function leavesOf(doc, id) {
  const t = doc.tasks[id];
  return t.children.length ? t.children.flatMap((c) => (doc.tasks[c] ? leavesOf(doc, c) : [])) : [id];
}
/**
 * Whether task `t` waits for you (`me`: your email, null when unknown): its question or review
 * is for `human` (on a shared plan the writer's person: yours only when that is you) or for your email.
 */
export function waitsForMe(t, me = null) {
  const mine = (whom, person) => (whom === 'human' ? !person || !me || person === me : !!me && whom === me);
  return (t.status === 'blocked' && mine(t.blocked_for, t.blocked_person)) || (t.status === 'review' && mine(t.reviewer, t.reviewer_person));
}
/**
 * What a part comes to: over its leaves, how many are done, at work, waiting (a question or a
 * review), waiting for you (`me`: your email); of how many (cancelled ones not counted).
 */
export function partStats(doc, id, me = null) {
  const out = { total: 0, done: 0, working: 0, waiting: 0, forYou: 0, failed: 0 };
  for (const l of leavesOf(doc, id)) {
    const t = doc.tasks[l];
    if (t.status === 'cancelled') continue;
    out.total++;
    if (t.status === 'done') out.done++;
    else if (t.status === 'in_progress') out.working++;
    else if (t.status === 'failed') out.failed++;
    else if (t.status === 'blocked' || t.status === 'review') {
      out.waiting++;
      if (waitsForMe(t, me)) out.forYou++;
    }
  }
  return out;
}
/**
 * The tasks a filter keeps: a leaf in that state ('all' | 'left' | 'working' | 'waiting' |
 * 'done'), or (a shared plan) held by you (`mine`, `me`: your email) or by nobody yet and not
 * ended (`nobody`: open to take); and the parts above it.
 */
export function keepTasks(doc, filter = 'all', me = null) {
  const keep = new Set();
  const want = filter === 'mine' ? (s, t) => !!me && t.holder === me : filter === 'nobody' ? (s, t) => !t.holder && !['done', 'cancelled', 'failed'].includes(s) : LEAF_STATES[filter];
  for (const id of doc.order) {
    const t = doc.tasks[id];
    if (t.children.length) continue;
    if (want && !want(t.status, t)) continue;
    for (let x = id; x; x = doc.tasks[x]?.parent) keep.add(x);
  }
  return keep;
}

/**
 * A shared plan's open team items, for its Team section: plan questions (for whom; nobody's
 * yet), conflicts, tasks taken over from you. `mine`: for you to act on. Yours first, then
 * newest first. [{kind: 'question' | 'conflict' | 'taken', id, task, text, whose, persons, by, ts, actor, person, mine}]
 */
export function teamItems(doc, me = null) {
  const out = [];
  const isMe = (x, person) => (x === 'human' ? !!me && (!person || person === me) : !!me && x === me);
  for (const q of doc.questions ?? [])
    if (q.status === 'open') out.push({ kind: 'question', id: q.id, task: null, text: q.message, whose: q.for, ts: q.ts, actor: q.actor, person: q.person, mine: isMe(q.for, q.person) });
  for (const c of doc.conflicts ?? [])
    if (c.status === 'open') out.push({ kind: 'conflict', id: c.id, task: doc.tasks[c.item] ? c.item : null, text: c.said ?? c.what ?? 'changed at once, out of sync', persons: c.persons, ts: c.ts, actor: c.actor, person: null, mine: !!me && c.persons.includes(me) });
  for (const id of doc.order) {
    const k = doc.tasks[id].taken;
    if (k && me && k.from === me) out.push({ kind: 'taken', id, task: id, text: doc.tasks[id].title, by: k.by, ts: k.ts, actor: null, person: null, mine: true });
  }
  return out.sort((a, b) => b.mine - a.mine || String(b.ts ?? '').localeCompare(String(a.ts ?? '')));
}

/**
 * What happened in the plan, as a reader wants it (not the raw log: no steps, no progress
 * beats): tasks started, handed in, waiting, done, failed, cancelled (with their words);
 * decisions, questions, warnings, checkpoints and other notes, the plan's and its tasks';
 * what tasks left (commits, branches, links). Newest first: {seq, ts, task, kind, text, actor, person, ref?}.
 */
export function timeline(doc) {
  const out = [];
  const add = (x) => x.ts && out.push(x);
  // the team's: plan questions asked and answered (or dropped), conflicts
  for (const q of doc.questions ?? []) {
    add({ seq: q.seq, ts: q.ts, task: null, kind: 'question', text: `${q.id}: ${q.message}`, actor: q.actor, person: q.person });
    if (q.answer) add({ seq: q.answer.seq, ts: q.answer.ts, task: null, kind: q.status === 'dropped' ? 'dropped' : 'answered', text: `${q.id}: ${q.answer.message}`, actor: q.answer.actor, person: q.answer.person });
  }
  for (const c of doc.conflicts ?? []) if (c.seq != null) add({ seq: c.seq, ts: c.ts, task: /^T\d/.test(c.item ?? '') ? c.item : null, kind: 'conflict', text: `${c.id}: ${c.said ?? c.what ?? 'changed at once, out of sync'}`, actor: c.actor, person: null });
  for (const n of doc.notes) add({ seq: n.seq, ts: n.ts, task: null, kind: n.kind, text: n.message, actor: n.actor, person: n.person ?? null });
  for (const id of doc.order) {
    const t = doc.tasks[id];
    for (const h of t.history) {
      const kind = { in_progress: h.from === 'todo' || h.from == null ? 'started' : 'resumed', review: 'review', blocked: 'blocked', done: 'done', failed: 'failed', cancelled: 'cancelled' }[h.to];
      if (kind && !(kind === 'resumed' && !h.message)) add({ seq: h.seq, ts: h.ts, task: id, kind, text: h.message ?? '', actor: h.actor, person: h.person ?? null });
    }
    for (const n of t.notes) add({ seq: n.seq, ts: n.ts, task: id, kind: n.kind, text: n.message, actor: n.actor, person: n.person ?? null });
    for (const a of t.artifacts) add({ seq: a.seq, ts: a.ts, task: id, kind: a.kind, text: a.description ?? '', ref: a.ref, actor: a.actor, person: a.person ?? null });
  }
  return out.sort((a, b) => b.ts.localeCompare(a.ts) || b.seq - a.seq);
}

/** A stretch at work with nothing written to the plan longer than this is quiet (Lanes). */
export const QUIET_MS = 30 * 60_000;
const LANE_STATES = { todo: 'waiting', in_progress: 'working', blocked: 'blocked', review: 'review' };

/**
 * Where the time went (the Lanes, docs/plans-workspace-design.md): per task its time in each
 * state, from the status changes in its history: waiting to start (`todo`), working
 * (`in_progress`), blocked (on whom: `human`, `coordinator`, `tasks`), in review (whose:
 * `human` or `agent`); quiet stretches while working (nothing written to the plan for
 * `quietMs`: progress, steps, notes, artifacts); when it changed hands. Open stretches end at
 * `now` (a closed plan's: when it closed). Parents span their parts. Plus the plan's totals per
 * state and the tasks that took longest in each. Time in ms since the epoch.
 */
export function lanes(doc, now = Date.now(), quietMs = QUIET_MS) {
  const ms = (ts) => (ts ? Date.parse(ts) : NaN);
  const ok = Number.isFinite;
  const open = OPEN.has(doc.status);
  // a closed plan ends when it was last written to, not now
  let last = ms(doc.created_at);
  for (const id of doc.order) for (const h of doc.tasks[id].history) if (ok(ms(h.ts))) last = ok(last) ? Math.max(last, ms(h.ts)) : ms(h.ts);
  const end = open ? now : Math.max(ok(ms(doc.updated_at)) ? ms(doc.updated_at) : 0, ok(last) ? last : 0) || now;
  let start = ms(doc.created_at);
  const rows = {};
  const totals = { waiting: 0, working: 0, quiet: 0, 'blocked-human': 0, 'blocked-coordinator': 0, 'blocked-tasks': 0, 'review-human': 0, 'review-agent': 0 };
  for (const id of doc.order) {
    const t = doc.tasks[id];
    if (t.children.length) continue;
    const created = ok(ms(t.created_at)) ? ms(t.created_at) : ok(ms(t.history[0]?.ts)) ? ms(t.history[0].ts) : ms(doc.created_at);
    if (!ok(created)) continue;
    if (!ok(start) || created < start) start = created;
    const segs = [];
    let cur = { state: 'todo', from: created, who: null, by: null, person: null };
    let endMark = null;
    const close = (to) => {
      if (LANE_STATES[cur.state] && to >= cur.from) segs.push({ ...cur, state: LANE_STATES[cur.state], to });
    };
    for (const h of [...t.history].sort((a, b) => a.seq - b.seq)) {
      const at = ms(h.ts);
      if (!ok(at)) continue;
      close(at);
      cur = { state: h.to, from: at, who: h.to === 'blocked' ? h.blocked ?? null : h.to === 'review' ? (t.reviewer === 'human' ? 'human' : 'agent') : null, by: h.actor ?? null, person: h.person ?? null };
      endMark = ENDED.has(h.to) ? { state: h.to, at, by: h.actor ?? null, person: h.person ?? null } : null;
    }
    if (!endMark) close(Math.max(end, cur.from));
    if (segs.length && !endMark) segs[segs.length - 1].open = true;
    const acts = t.activity.map(ms).filter(ok);
    // quiet: at work with nothing written for longer than quietMs (to now, if still at work)
    const quiet = [];
    for (const g of segs.filter((x) => x.state === 'working')) {
      let prev = g.from;
      for (const a of [...acts.filter((x) => x > g.from && x < g.to), g.to]) {
        if (a - prev > quietMs) quiet.push({ from: prev, to: a, open: a === g.to && !!g.open });
        prev = a;
      }
    }
    const sum = (f) => segs.filter(f).reduce((n, x) => n + (x.to - x.from), 0);
    const firstStart = segs.find((x) => x.state === 'working')?.from ?? null;
    const st = {
      waiting: sum((x) => x.state === 'waiting' && (firstStart == null || x.from < firstStart)),
      working: sum((x) => x.state === 'working'),
      blocked: sum((x) => x.state === 'blocked'),
      review: sum((x) => x.state === 'review'),
      quiet: quiet.reduce((n, x) => Math.max(n, x.to - x.from), 0),
      blockedOn: { human: sum((x) => x.state === 'blocked' && x.who === 'human'), coordinator: sum((x) => x.state === 'blocked' && (x.who ?? 'coordinator') === 'coordinator'), tasks: sum((x) => x.state === 'blocked' && x.who === 'tasks') },
      quietAll: quiet.reduce((n, x) => n + (x.to - x.from), 0),
      stretches: segs.filter((x) => x.state === 'working').length, // started, then resumed
      sentBack: t.history.filter((h) => h.from === 'review' && (h.to === 'in_progress' || h.to === 'todo')).length,
      writes: acts.length,
      age: (endMark?.at ?? Math.max(end, created)) - created, // added to its end, or to now
      lead: endMark ? endMark.at - created : null,
      cycle: endMark && firstStart != null ? endMark.at - firstStart : null,
      started: firstStart != null,
    };
    for (const x of segs) {
      const k = x.state === 'blocked' ? `blocked-${x.who ?? 'coordinator'}` : x.state === 'review' ? `review-${x.who}` : x.state;
      totals[k] = (totals[k] ?? 0) + (x.to - x.from);
    }
    totals.quiet += quiet.reduce((n, x) => n + (x.to - x.from), 0);
    rows[id] = { id, from: created, to: endMark?.at ?? end, segs, end: endMark, quiet, activity: acts, moves: t.moves.map((m) => ({ ...m, at: ms(m.ts) })).filter((m, i, all) => ok(m.at) && (m.type === 'held' || all.slice(0, i).some((x) => x.type === 'assigned'))), stats: st };
  }
  // parents: from their first part's start to their last's end
  for (const id of [...doc.order].reverse()) {
    const t = doc.tasks[id];
    if (!t.children.length) continue;
    const kids = t.children.map((c) => rows[c]).filter(Boolean);
    if (kids.length) rows[id] = { id, group: true, from: Math.min(...kids.map((k) => k.from)), to: Math.max(...kids.map((k) => k.to)), open: kids.some((k) => !k.end) };
  }
  const leaves = Object.values(rows).filter((r) => !r.group);
  const top = (f, n = 3) => leaves.map((r) => ({ id: r.id, ms: f(r) })).filter((x) => x.ms > 0).sort((a, b) => b.ms - a.ms).slice(0, n);
  return {
    start: ok(start) ? start : end,
    end,
    open,
    rows,
    totals,
    top: {
      working: top((r) => r.stats.working),
      blocked: top((r) => r.stats.blocked),
      review: top((r) => r.stats.review),
      quiet: top((r) => r.stats.quiet),
      waiting: top((r) => r.stats.waiting),
    },
  };
}

/** A duration as people say it: 40 s, 12 min, 3 h 05, 2 d 4 h. */
export function span(ms) {
  if (ms == null || !Number.isFinite(ms)) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, '0')}`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/**
 * What a search looks for: its words and "quoted phrases", in lower case (any case matches).
 * `a "b c" d` -> ['a', 'b c', 'd'].
 */
export function terms(q) {
  const out = [];
  for (const m of String(q ?? '').matchAll(/"([^"]*)"?|(\S+)/g)) {
    const t = (m[1] ?? m[2]).toLowerCase().replace(/\s+/g, ' ').trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
const hasAll = (ts) => (s) => {
  const x = String(s).toLowerCase().replace(/\s+/g, ' ');
  return ts.every((w) => x.includes(w));
};
// ---------------------------------------------------------------- the plan's full-text search
// Everything in a plan's folder (.atf/plans/<id>/) and the documents it lists, by where it
// is: its log (every event), its documents, the files its agents wrote (recorded, each
// version), its scratch folder, its runs' output. The server finds the files (rg when
// installed), these say what matches and where.

/** The sources, in the order shown, and their names. */
export const SOURCES = { log: 'Plan log', docs: 'Documents', written: 'Written files', scratch: 'Scratch', runs: 'Run output' };
/** What a file of the plan's folder is (`rel`: its path in the folder), or null: not searched (the plan's state, locks, live views' state). */
export function sourceOf(rel) {
  const r = String(rel).split(/[\\/]/).join('/');
  if (r === 'events.jsonl') return 'log';
  if (r.startsWith('docs/')) return 'docs';
  if (r.startsWith('files/')) return 'written';
  if (r.startsWith('scratch/')) return 'scratch';
  if (r.startsWith('live/runs/') && !r.endsWith('.baseline.json')) return 'runs';
  return null;
}
/** A run's output file (live/runs/<task>-<ms>-<kind>.log): {task, ts, kind}, or null. */
export function runOf(name) {
  const m = String(name).match(/^(.+)-(\d{12,})-([^/]+?)\.(?:log|txt|out)$/);
  return m ? { task: m[1], ts: new Date(Number(m[2])).toISOString(), kind: m[3] } : null;
}

/** The words of `ts` (a phrase's words one by one). */
export const wordsOf = (ts) => [...new Set(ts.flatMap((t) => t.split(' ')))];
/** Does a file match: every term in its text or its name (`label`: the path shown). */
export const fileMatches = (text, label, ts) => ts.length > 0 && hasAll(ts)(`${label}\n${text}`);

/**
 * The lines of a file that hold a word of the search (1-based, cut to about `width`
 * characters around it), at most `max`; `total`: how many there are.
 * {lines: [{line, text}], total}.
 */
export function lineHits(text, ts, { max = 20, width = 240 } = {}) {
  const ws = wordsOf(ts);
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let total = 0;
  lines.forEach((l, i) => {
    const x = l.toLowerCase();
    if (!ws.some((w) => x.includes(w))) return;
    total++;
    if (out.length < max) out.push({ line: i + 1, text: cut(l.trim(), ws, width) });
  });
  return { lines: out, total };
}

/** An event's words: the strings in its data (any depth), its task, who wrote it. */
export function eventStrings(ev) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') v.trim() && out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(ev.data);
  return out;
}
/**
 * The plan's log searched (events.jsonl's text): the events that hold every term (in their
 * data's words, task or writer), newest first, at most `max`; `total`: how many.
 * (its type is not searched: every event has one). Per event its words that hold the most terms. {events: [{seq, ts, type, task, actor, person, text, line}], total}.
 */
export function logHits(text, ts, { max = 500, width = 320 } = {}) {
  if (!ts.length) return { events: [], total: 0 };
  const ws = wordsOf(ts);
  const has = hasAll(ts);
  const lines = String(text).split('\n');
  const out = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i];
    const low = raw.toLowerCase();
    if (!raw || !ws.every((w) => low.includes(w))) continue; // what cannot hold them all (JSON's escapes aside)
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    const strs = eventStrings(ev);
    if (!has([ev.task ?? '', ev.actor?.id ?? '', ...strs].join('\n'))) continue;
    total++;
    if (out.length >= max) continue;
    let best = strs[0] ?? '';
    let n = -1;
    for (const s of strs) {
      const x = s.toLowerCase();
      const k = ws.filter((w) => x.includes(w)).length;
      if (k > n) (n = k), (best = s);
    }
    out.push({ seq: ev.seq ?? null, ts: ev.ts ?? null, type: ev.type ?? '', task: ev.task ?? null, actor: ev.actor?.id ?? null, person: ev.actor?.person ?? null, text: cut(best.replace(/\s+/g, ' ').trim(), ws, width), line: i + 1 });
  }
  return { events: out, total };
}
function cut(s, ts, width) {
  if (s.length <= width) return s;
  const x = s.toLowerCase();
  const at = Math.min(...ts.map((w) => x.indexOf(w)).filter((i) => i >= 0), s.length);
  const from = Math.max(0, Math.min(at - Math.floor(width / 3), s.length - width));
  return `${from > 0 ? '…' : ''}${s.slice(from, from + width)}${from + width < s.length ? '…' : ''}`;
}
