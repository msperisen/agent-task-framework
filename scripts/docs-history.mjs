#!/usr/bin/env node
// A shared plan's document versions, from its log (read-only): who saved which version when,
// and on which version it was based. Marks what looks like an untouched old copy uploaded as
// an edit (a devpod whose docsync.json was missing or out of date, docs/team-plans.md,
// Documents):
//   OLD CONTENT AGAIN      the content of an earlier version, saved again
//   BASED ON NOTHING       a document that had versions, saved as if new (docsync.json missing)
//   on an older version    based on a version that was not the latest (docsync.json stale)
//
//   node scripts/docs-history.mjs [<plan>] [<document>]
// <plan>: its id, its id without the random end, or words of its title, in any project ATF
// knows on this machine (as atf plans --all); none: the current plan of the project you are
// in, else the plans here with document versions. A plan's folder (.atf/plans/<id>) works too.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const { findRoot, getCurrentPlan, knownRoots, listPlanIds, loadPlan, projectName } = await import(path.join(src, 'store.mjs'));

const [arg, only] = process.argv.slice(2);
// the project you are in first, then every one ATF knows (nothing pruned: read-only)
const roots = () => {
  const here = findRoot();
  return [...new Set([...(here ? [here] : []), ...knownRoots({ prune: false })])];
};
const titleOf = (root, id) => {
  try {
    return loadPlan(root, id).title ?? '';
  } catch {
    return '';
  }
};
const hasDocs = (root, id) => fs.readFileSync(path.join(root, 'plans', id, 'events.jsonl'), 'utf8').includes('"plan.doc_saved"');
const say = (x) => `  ${x.id}  ${x.title}  (${projectName(x.root)}: ${path.dirname(x.root)})`;

let dir = null;
if (arg && fs.existsSync(path.join(arg, 'events.jsonl'))) dir = arg;
else if (!arg) {
  const here = findRoot();
  const cur = here && getCurrentPlan(here);
  if (cur) dir = path.join(here, 'plans', cur);
  else {
    const all = roots().flatMap((root) => listPlanIds(root).filter((id) => hasDocs(root, id)).map((id) => ({ root, id, title: titleOf(root, id) })));
    console.error(all.length ? `which plan? those with document versions:\n${all.map(say).join('\n')}` : 'no plan on this machine has document versions');
    process.exit(2);
  }
} else {
  const all = roots().flatMap((root) => listPlanIds(root).map((id) => ({ root, id, title: titleOf(root, id) })));
  const q = arg.toLowerCase();
  // the closest kind of match wins: the id, the id without its end, the title, words of it
  const tries = [(x) => x.id === arg, (x) => x.id.replace(/-[0-9a-f]{4}$/, '') === arg, (x) => x.title.toLowerCase() === q, (x) => x.title.toLowerCase().includes(q) || x.id.includes(q)];
  let hit = [];
  for (const t of tries) if ((hit = all.filter(t)).length) break;
  if (hit.length !== 1) {
    console.error(hit.length ? `${arg}: more than one plan, name one by its id:\n${hit.map(say).join('\n')}` : `no plan ${arg} in the projects ATF knows here (atf plans --all --closed lists them)`);
    process.exit(1);
  }
  dir = path.join(hit[0].root, 'plans', hit[0].id);
}
const file = path.join(dir, 'events.jsonl');
console.log(`${file}\n`);

const seen = {}; // document -> [sha], in the log's order
const s8 = (x) => (x ? String(x).slice(0, 8) : 'none');
let marked = 0;
for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
  if (!l.trim()) continue;
  let ev;
  try {
    ev = JSON.parse(l);
  } catch {
    continue;
  }
  if (ev.type !== 'plan.doc_saved' && ev.type !== 'plan.doc_deleted') continue;
  const d = ev.data ?? {};
  const prev = (seen[d.path] ??= []);
  const flags = [];
  if (ev.type === 'plan.doc_saved' && prev.includes(d.sha) && prev.at(-1) !== d.sha) flags.push('OLD CONTENT AGAIN');
  if (d.base == null && prev.length) flags.push('BASED ON NOTHING');
  if (d.base != null && prev.length && prev.at(-1) !== d.base) flags.push(`on an older version (the latest was ${s8(prev.at(-1))})`);
  if (d.sha) prev.push(d.sha);
  if (only && d.path !== only) continue;
  if (flags.length) marked++;
  const who = ev.actor?.person ?? ev.actor?.id ?? '?';
  const what = ev.type === 'plan.doc_deleted' ? 'deleted' : 'saved  ';
  console.log(`#${ev.seq} ${String(ev.ts).slice(0, 19)} ${String(who).padEnd(28)} ${what} ${d.path}  ${s8(d.sha)} on ${s8(d.base)}${flags.length ? `   <-- ${flags.join('; ')}` : ''}`);
}
console.log(marked ? `\n${marked} version(s) marked` : '\nnothing marked');
