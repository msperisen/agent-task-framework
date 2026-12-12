// Leaving a shared plan (docs/team-plans.md, Leaving, putting away, disk): no longer on it.
//
// Before it, what is the person's is settled, walked through rather than refused: each open
// task they hold given to someone or to nobody, each open question for them redirected to
// someone or to nobody (anyone may take it up). Then `plan.left` (the person) is written and
// synced, and the plan goes from this devpod: its task directories (under the checks of
// putting away: nothing that would be lost, nothing running) and its folder. Its scratch
// folder (never shared) is kept aside in .atf/kept/<plan>-scratch. Their trace stays in the
// log; joining again (atf plan join) undoes it (`plan.left` {back: true}).
//
//   leaveReport  what is theirs, what stands in the way (putAwayReport's blockers)
//   leavePlan    settled as said, left, synced, removed here
import fs from 'node:fs';
import path from 'node:path';
import { TERMINAL } from './core.mjs';
import { loadPlan, planDir, transact } from './store.mjs';
import { isShared, openRemote, pendingOf, remoteConfig } from './sync.mjs';
import { syncShared } from './docsync.mjs';
import { processCwds, removeTaskDir } from './disk.mjs';
import { putAwayReport } from './away.mjs';

/** What person `email` has in the plan: open tasks they hold, open questions for them (by name, or their own "human"). */
export function theirsIn(plan, email) {
  const tasks = (plan.order ?? []).map((id) => plan.tasks[id]).filter((t) => t.holder === email && !TERMINAL.has(t.status)).map((t) => ({ id: t.id, title: t.title, status: t.status }));
  // for them by name, or for "human" asked by them (their coordinator's escalation: the asker's person)
  const questions = (plan.forder ?? []).map((id) => plan.fquestions[id]).filter((q) => q.status === 'open' && (q.for === email || (q.for === 'human' && q.person === email))).map((q) => ({ id: q.id, message: q.message }));
  return { tasks, questions };
}

/**
 * What leaving plan `id` would do for `email`: {plan, title, theirs: {tasks, questions},
 * dirs, scratch, blockers, left (already: synced but still here)}. A shared plan only.
 */
export async function leaveReport(root, id, { email, cwds = processCwds() } = {}) {
  if (!isShared(root, id)) throw new Error(`${id} is not shared: a plan of your own is closed, not left`);
  if (!email) throw new Error('ATF does not know who you are: set git user.email, or [person] in your ATF config');
  const away = await putAwayReport(root, id, { cwds });
  const st = loadPlan(root, id);
  return {
    plan: id,
    title: away.title,
    theirs: theirsIn(st, email),
    dirs: away.dirs,
    scratch: away.scratch,
    blockers: away.blockers.filter((b) => !/^put away already/.test(b)),
    left: !!st.left?.[email],
  };
}

/**
 * Leave plan `id` as `email`. `settle`: {tasks: {T1: email|null}, questions: {Q2: email|null}}
 * (null: nobody); `toNobody`: whatever is not in it goes to nobody. Refused, saying what,
 * while something of theirs is not settled or something stands in the way (the report).
 * {plan, settled: {tasks, questions}, removed: [task], keptScratch}
 */
export async function leavePlan(root, id, { actor, email, settle = {}, toNobody = false, cwds = processCwds() } = {}) {
  const r = await leaveReport(root, id, { email, cwds });
  if (r.blockers.length) throw Object.assign(new Error(`${id} not left: ${r.blockers.join('; ')}`), { report: r });
  const to = (kind, x) => (Object.hasOwn(settle[kind] ?? {}, x) ? settle[kind][x] || null : toNobody ? null : undefined);
  const open = [...r.theirs.tasks.filter((t) => to('tasks', t.id) === undefined).map((t) => t.id), ...r.theirs.questions.filter((q) => to('questions', q.id) === undefined).map((q) => q.id)];
  if (open.length) throw Object.assign(new Error(`${id} not left: first say who takes ${open.join(', ')} (someone, or nobody)`), { report: r });
  if ([...Object.values(settle.tasks ?? {}), ...Object.values(settle.questions ?? {})].includes(email)) throw new Error('to someone else, or to nobody: you are leaving');
  // settled and left, in one write: others see it all at once
  transact(root, id, actor, () => [
    ...r.theirs.tasks.map((t) => ({ type: 'task.held', task: t.id, data: { holder: to('tasks', t.id), message: `${email} left the plan` } })),
    ...r.theirs.questions.map((q) => ({ type: 'question.updated', data: { id: q.id, for: to('questions', q.id), message: `${email} left the plan` } })),
    ...(r.left ? [] : [{ type: 'plan.left', data: { person: email, message: `${email} left the plan` } }]),
  ]);
  // pushed before anything goes here: what only this devpod has would be lost
  const { remote, close } = await openRemote(remoteConfig(root, id));
  try {
    const s = await syncShared(root, id, remote, actor, null);
    if (!s.ok) throw new Error(`${id}: left, but not synced yet (${s.error}); it stays here until it is: atf plan leave ${id} again`);
  } finally {
    close();
  }
  if (pendingOf(root, id).length) throw new Error(`${id}: left, but not synced yet; it stays here until it is: atf plan leave ${id} again`);
  const projDir = path.dirname(root);
  const removed = [];
  for (const x of r.dirs) {
    removeTaskDir(x.dir, { projDir, cwds });
    removed.push(x.task);
  }
  // scratch: never shared, only this devpod has it
  const scratch = path.join(planDir(root, id), 'scratch');
  let keptScratch = null;
  if (fs.existsSync(scratch) && fs.readdirSync(scratch).length) {
    keptScratch = path.join(projDir, '.atf', 'kept', `${id}-scratch`);
    fs.mkdirSync(path.dirname(keptScratch), { recursive: true });
    fs.rmSync(keptScratch, { recursive: true, force: true });
    fs.renameSync(scratch, keptScratch);
  }
  fs.rmSync(planDir(root, id), { recursive: true, force: true });
  const cur = path.join(root, 'current');
  if (fs.existsSync(cur) && fs.readFileSync(cur, 'utf8').trim() === id) fs.rmSync(cur);
  return { plan: id, title: r.title, settled: { tasks: Object.fromEntries(r.theirs.tasks.map((t) => [t.id, to('tasks', t.id)])), questions: Object.fromEntries(r.theirs.questions.map((q) => [q.id, to('questions', q.id)])) }, removed, keptScratch };
}
