#!/usr/bin/env node
// A shared plan's document versions, from its log (read-only): who saved which version when,
// and on which version it was based. Marks what looks like an untouched old copy uploaded as
// an edit (a devpod whose docsync.json was missing or out of date, docs/team-plans.md,
// Documents):
//   OLD CONTENT AGAIN      the content of an earlier version, saved again
//   BASED ON NOTHING       a document that had versions, saved as if new (docsync.json missing)
//   on an older version    based on a version that was not the latest (docsync.json stale)
//
//   node scripts/docs-history.mjs <plan-id>               (in the project folder)
//   node scripts/docs-history.mjs <project>/.atf/plans/<plan-id>
//   … [<document>]                                       only that document's versions
import fs from 'node:fs';
import path from 'node:path';

const [arg, only] = process.argv.slice(2);
if (!arg) {
  console.error('node scripts/docs-history.mjs <plan-id | path to .atf/plans/<plan-id>> [<document>]');
  process.exit(2);
}
const dir = fs.existsSync(path.join(arg, 'events.jsonl')) ? arg : path.join('.atf', 'plans', arg);
const file = path.join(dir, 'events.jsonl');
if (!fs.existsSync(file)) {
  console.error(`no log at ${file}: run it in the project folder, or give the plan's folder`);
  process.exit(1);
}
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
