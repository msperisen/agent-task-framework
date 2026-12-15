#!/usr/bin/env node
// A demo for the Plans workspace (docs/plans-workspace-design.md): a project with plans at
// every stage, written as their coordinators and agents would have: one finished and closed,
// one at work (tasks done with their summaries, decisions, a question for you, a review for
// you, a task waiting on another, a checkpoint, a design document), one paused, one cancelled,
// and a handful of small ones so the index has rows to sort and filter. Nothing runs: the
// plans only read as if work had happened.
//
//   node examples/plans-demo.mjs [dir]      (default: ~/Dev/atf-plans-demo; --fresh: start over)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { resolveActor, transact } from '../src/store.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ATF = path.join(REPO, 'bin', 'atf.mjs');
const args = process.argv.slice(2);
const dir = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(os.homedir(), 'Dev', 'atf-plans-demo'));
if (args.includes('--fresh') && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });

// not as whoever runs this (a herdr pane, an agent): the plans' actors belong to no terminal
const base = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_'))), ATF_DIR: '', ATF_PLAN: '', ATF_BACKEND: '' };
let plan = '';
const run = (who, role, a) => JSON.parse(execFileSync(process.execPath, [ATF, ...a, '--json'], { cwd: dir, env: { ...base, ATF_PLAN: plan, ATF_ACTOR: who, ATF_ROLE: role }, maxBuffer: 64 << 20 }).toString());
const lead = (...a) => run('lead', 'coordinator', a);
const agent = (who) => (...a) => run(who, 'agent', a);

fs.mkdirSync(dir, { recursive: true });
if (!fs.existsSync(path.join(dir, '.git'))) {
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.atf/\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# ATF plans demo\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', 'commit', '-qm', 'plans demo'], { cwd: dir });
}
if (!fs.existsSync(path.join(dir, '.atf', 'plans'))) {
  lead('init');
  lead('projects', 'add', dir);
}
const have = new Set(lead('plan', 'list').map((p) => p.title));

/** A task worked through by `who`: started, its steps, notes, then ended as `end` says. */
function work(id, who, { steps = [], stepsDone = steps.length, notes = [], artifacts = [], end = null } = {}) {
  const a = agent(who);
  a('start', id);
  if (steps.length) a('steps', id, ...steps);
  for (let i = 1; i <= stepsDone; i++) a('step', id, String(i), 'done');
  for (const [kind, text] of notes) a('note', id, text, '--kind', kind);
  for (const [kind, ref, desc] of artifacts) a('artifact', id, ref, '--kind', kind, '--desc', desc);
  if (!end) return;
  const [how, msg, ...rest] = end;
  a(how, id, '-m', msg, ...rest);
}

// ---------------------------------------------------------------- at work: Checkout v2
if (!have.has('Checkout v2')) {
  plan = lead('plan', 'new', 'Checkout v2', '--coordinator', 'lead', '--goal', 'A one-page checkout: address, delivery and payment on one screen, guest checkout, and saved cards', '--desc', 'The old checkout has four pages and loses a third of the carts between the second and the third. **One page**, filled top to bottom, with what is known already filled in.\n\nOut of scope: a new payment provider.').plan;
  const docs = path.join(dir, '.atf', 'plans', plan, 'docs');
  fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(docs, 'design.md'), '# Checkout v2: design\n\n## The page\n\nThree sections, each folded once filled: **Address**, **Delivery**, **Payment**. The order summary stays on the right.\n\n## Guest checkout\n\nAn e-mail address only; an account is offered after the order, with what was typed already in it.\n\n## Saved cards\n\nThe provider keeps the cards (tokens only here). A card is offered when the address matches its billing address.\n');
  lead('plan', 'update', '--doc', `.atf/plans/${plan}/docs/design.md`);
  lead('plan', 'note', 'One page, sections folded once filled: tested with five people, all finished without help; the stepper version lost two of them at delivery.', '--kind', 'decision');
  lead('plan', 'note', 'Guest checkout keeps no account: the e-mail goes on the order only, until they ask for an account.', '--kind', 'decision');

  const t = (title, who, o = {}) => lead('add', title, ...(who ? ['--assign', who] : []), ...(o.desc ? ['--desc', o.desc] : []), ...(o.accept || []).flatMap((x) => ['--accept', x]), ...(o.dep || []).flatMap((x) => ['--dep', x]), ...(o.parent ? ['--parent', o.parent] : [])).task.id;
  const api = t('Checkout API', null, { desc: 'One endpoint for the whole page: what is known about the shopper, the delivery options for an address, the order placed.' });
  const a1 = t('Cart and address endpoint', 'backend', { parent: api, accept: ['GET /checkout returns the cart, saved addresses and cards', 'answers in under 150 ms at p95'] });
  const a2 = t('Delivery options by address', 'backend', { parent: api, dep: [a1], accept: ['options for a postcode, with prices and dates'] });
  const a3 = t('Place the order', 'payments', { parent: api, dep: [a1], accept: ['idempotent: the same key places one order', 'a declined card says why'] });
  const ui = t('The checkout page', null, { desc: 'The page itself, section by section.' });
  const u1 = t('Address section', 'frontend', { parent: ui, dep: [a1], accept: ['autocomplete from the postcode', 'a saved address in one click'] });
  const u2 = t('Delivery section', 'frontend', { parent: ui, dep: [a2] });
  const u3 = t('Payment section', 'frontend', { parent: ui, dep: [a3], accept: ['saved cards offered when the billing address matches'] });
  const guest = t('Guest checkout', 'backend', { desc: 'An order without an account; the account offered afterwards.', accept: ['an order with an e-mail only', 'the account offer prefilled'] });
  const copy = t('Wording of the page', 'human', { desc: 'The labels and the error messages, in the shop’s tone.' });
  const load = t('Load test the checkout', 'qa', { dep: [a3], accept: ['200 orders a minute without errors'] });

  work(a1, 'backend', {
    steps: ['Read the cart service', 'The endpoint', 'Caching per session', 'Tests'],
    notes: [['decision', 'Saved cards come from the provider on each call, not cached: they change outside the shop (expiry, removal).'], ['info', 'p95 is 92 ms with the session cache; 210 ms without it.']],
    artifacts: [['branch', 'checkout/cart-endpoint', 'the work'], ['commit', 'a41c9e2', 'GET /checkout with caching'], ['pr', 'https://git.example.com/shop/-/merge_requests/311', 'Merge request !311']],
    end: ['done', 'GET /checkout returns the cart, the saved addresses and cards; p95 92 ms (session cache). Verified: the contract tests and a run against staging data.'],
  });
  work(a2, 'backend', {
    steps: ['Carriers’ rates', 'Dates by postcode', 'Tests'],
    notes: [['warning', 'One carrier answers in 2–3 s for remote postcodes: its options come later on the page (streamed).']],
    artifacts: [['commit', '9be03d1', 'delivery options, streamed']],
    end: ['done', 'Options with prices and dates per postcode; the slow carrier’s are streamed in when they come. Verified with 40 postcodes, remote ones included.'],
  });
  work(a3, 'payments', {
    steps: ['Idempotency keys', 'Declines with reasons', 'Saved cards', 'Tests'],
    stepsDone: 2,
    notes: [['decision', 'The idempotency key is the cart’s id plus its version: a changed cart is a new order, a double click is not.'], ['checkpoint', 'Keys and declines done and tested. Left: saved cards (the provider’s tokens), then the tests for both.']],
    artifacts: [['branch', 'checkout/place-order', 'the work']],
  });
  work(u1, 'frontend', {
    steps: ['Layout', 'Postcode autocomplete', 'Saved addresses'],
    artifacts: [['commit', '17ad5f0', 'the address section']],
    end: ['review', 'The address section, with autocomplete and saved addresses. Please look at how a saved address is chosen: one click, or the list?', '--by', 'human'],
  });
  work(guest, 'backend', {
    steps: ['Orders without an account', 'The account offer'],
    stepsDone: 1,
  });
  // only the coordinator asks the human
  lead('block', guest, '-m', 'Should a guest who later makes an account see the orders made as a guest with the same e-mail? That needs the e-mail verified first.', '--for', 'human', '--recommend', 'Yes, after the e-mail is verified: they expect to see them.');
  void u2, u3, copy, load;
  lead('plan', 'checkpoint', 'The API is nearly there: cart and delivery done, placing the order half-way (saved cards left). The address section waits for your review; guest checkout for your answer on earlier orders. Next: the delivery section, then payment once the order endpoint is done.');
}

// ---------------------------------------------------------------- finished: Search relevance
if (!have.has('Search relevance')) {
  plan = lead('plan', 'new', 'Search relevance', '--coordinator', 'lead', '--goal', 'Shoppers find what they type: typos, synonyms, and the best sellers first').plan;
  lead('plan', 'note', 'Synonyms from the support team’s list, not generated: generated ones matched “jumper” with “jump rope”.', '--kind', 'decision');
  const ids = ['Typo tolerance', 'Synonyms', 'Rank by sales', 'Measure: searches without a click'].map((title) => lead('add', title, '--assign', 'search').task.id);
  const ends = [
    'Edit distance 1 for words of 4–7 letters, 2 above: “shooes” finds shoes. Verified on last month’s 500 most frequent misspellings: 94% now match.',
    '312 synonyms from support’s list, loaded at index time. Verified: “trainers” and “sneakers” return the same first page.',
    'Sales of the last 30 days weigh 30% of the score. Verified with an A/B test over a week: +4.1% add-to-cart from search.',
    'A dashboard of searches without a click, per day and per term; down from 18% to 11% since the start.',
  ];
  ids.forEach((id, i) => work(id, 'search', { steps: ['Build', 'Verify'], artifacts: [['commit', ['c0ffee1', 'b1a2c3d', '5e6f7a8', '9d8c7b6'][i], 'the change']], end: ['done', ends[i]] }));
  lead('plan', 'checkpoint', 'All done: searches without a click down from 18% to 11%.');
  lead('plan', 'status', 'completed', '-m', 'Shipped; searches without a click down from 18% to 11%.', '--relay', 'yes, do that'); // the human's decision, relayed
}

// ---------------------------------------------------------------- paused and cancelled
if (!have.has('Gift cards')) {
  plan = lead('plan', 'new', 'Gift cards', '--coordinator', 'lead', '--goal', 'Sell and redeem gift cards online').plan;
  const a = lead('add', 'Gift card balance service', '--assign', 'payments').task.id;
  lead('add', 'Redeem at checkout', '--assign', 'frontend', '--dep', a);
  work(a, 'payments', { steps: ['Balances', 'Ledger'], stepsDone: 1, notes: [['checkpoint', 'Balances stored; the ledger not begun.']] });
  lead('plan', 'checkpoint', 'Paused until Checkout v2 is out: redeeming needs its payment section.');
  lead('plan', 'status', 'paused', '-m', 'Waits for Checkout v2.', '--relay', 'yes, do that'); // the human's decision, relayed
}
if (!have.has('Old mobile site')) {
  plan = lead('plan', 'new', 'Old mobile site', '--coordinator', 'lead', '--goal', 'Keep m.shop running on the new API').plan;
  lead('add', 'Port the product pages', '--assign', 'frontend');
  lead('plan', 'status', 'cancelled', '-m', 'The responsive site replaces it; m.shop redirects from March.', '--relay', 'yes, do that'); // the human's decision, relayed
}

// ---------------------------------------------------------------- small ones, for the index
const SMALL = [
  ['Newsletter sign-up', 'A sign-up box in the footer, double opt-in', 3, 3],
  ['Product reviews moderation', 'Reviews held for a look when they contain links', 4, 1],
  ['Faster product images', 'AVIF with a JPEG fallback, sized per screen', 5, 4],
  ['Stock alerts', 'Tell shoppers when a size is back', 3, 0],
  ['Accessibility pass', 'The checkout and the product page to WCAG AA', 6, 2],
];
for (const [title, goal, n, done] of SMALL) {
  if (have.has(title)) continue;
  plan = lead('plan', 'new', title, '--coordinator', 'lead', '--goal', goal).plan;
  for (let i = 1; i <= n; i++) {
    const id = lead('add', `${title}: part ${i}`, '--assign', 'dev').task.id;
    if (i <= done) work(id, 'dev', { end: ['done', `Part ${i} done and checked.`] });
    else if (i === done + 1 && done) work(id, 'dev', { steps: ['Build', 'Verify'], stepsDone: 1 });
  }
}
// ---------------------------------------------------------------- a big one: Platform migration
// 8 parts, 50 tasks, three weeks of work: what the Plans workspace's overview, timeline and
// search are for (when was the session store moved? what was decided about Kafka?)
const MIGRATION = [
  ['Inventory', 'backend', [
    ['List every service and its owner', 'done', '41 services, 9 without an owner: listed in the inventory sheet for the leads to claim.'],
    ['Map the databases and who reads them', 'done', '12 PostgreSQL databases, 3 MySQL; orders and payments are read by 7 services each.'],
    ['Find the cron jobs', 'done', '23 cron jobs on 4 hosts; 6 are dead (their scripts fail since March) and were left out.'],
    ['Measure the traffic per service', 'done', 'Peak 2,400 req/s on the catalogue; everything else under 300.'],
  ]],
  ['Network', 'ops', [
    ['VPC and subnets in the new region', 'done', 'Three private subnets per zone; peering to the old network for the move.'],
    ['VPN for the office', 'done', 'Site-to-site VPN up; the office reaches both networks.'],
    ['DNS: split horizon for the move', 'done', 'internal.shop resolves to the new region per service, switched by a weight.'],
    ['Firewall rules from the old setup', 'done', '212 rules carried over as security groups; 40 unused ones dropped after a week of flow logs.'],
  ]],
  ['Data stores', 'dba', [
    ['PostgreSQL 16 cluster', 'done', 'Three nodes, Patroni; failover tested twice (19 s and 22 s).'],
    ['Replicate orders and payments', 'done', 'Logical replication from the old cluster; lag under a second at peak.'],
    ['Move the session store to Redis', 'done', 'Sessions in Redis 7 (cluster mode); the old Memcached kept read-only for a day, then off. Logged-in shoppers kept their sessions.'],
    ['Search index on OpenSearch', 'done', 'Reindexed in 40 min; relevance checked against 200 saved queries: same first page for 196.'],
    ['Backups and restore drill', 'review', 'Nightly snapshots and WAL archiving; a full restore took 47 min. Please check the runbook.'],
    ['MySQL leftovers to PostgreSQL', 'todo', null],
  ]],
  ['Messaging', 'backend', [
    ['Kafka cluster', 'done', 'Three brokers, KRaft; topics created from the inventory.'],
    ['Move the order events to Kafka', 'done', 'Order events go to Kafka; RabbitMQ only for the legacy mailer until it moves.'],
    ['Consumers: idempotent handlers', 'in_progress', null],
    ['Dead letter handling', 'todo', null],
  ]],
  ['Services', 'backend', [
    ['Catalogue', 'done', 'Catalogue runs in the new region, 6 pods; p95 41 ms.'],
    ['Cart', 'done', 'Cart moved; it reads sessions from Redis.'],
    ['Checkout', 'done', 'Checkout moved behind a flag; 5% of traffic for two days, then all.'],
    ['Payments', 'blocked', 'The provider whitelists our outgoing IPs: should I ask them for the new NAT addresses now, or after the payments test window?'],
    ['Accounts', 'in_progress', null],
    ['Mailer', 'todo', null],
    ['Recommendations', 'todo', null],
    ['Admin back office', 'todo', null],
  ]],
  ['Observability', 'ops', [
    ['Metrics: Prometheus and Grafana', 'done', 'Dashboards for every moved service; the old ones linked from them.'],
    ['Logs to Loki', 'done', 'All pods log to Loki; 14 days kept.'],
    ['Alerts carried over', 'done', '58 alerts carried over, 11 rewritten (they paged on things that do not matter).'],
    ['Tracing', 'in_progress', null],
  ]],
  ['Cut-over', 'ops', [
    ['Runbook', 'review', 'The cut-over runbook, step by step with rollbacks. Please read it before we pick a date.'],
    ['Rehearsal on staging', 'todo', null],
    ['Pick the date with the business', 'todo', null],
    ['The cut-over', 'todo', null],
  ]],
  ['Decommission', 'ops', [
    ['Turn off the old hosts', 'todo', null],
    ['Cancel the old contracts', 'todo', null],
  ]],
];
const DECISIONS = [
  [null, 'Kafka for events, not RabbitMQ: we need replay for the new consumers; RabbitMQ stays only for the legacy mailer until it moves.'],
  [null, 'One region first (Frankfurt); a second region is a later plan.'],
  ['Move the session store to Redis', 'Redis cluster mode, not Sentinel: the session store must grow past one node at Black Friday.'],
  ['Checkout', 'Checkout moves behind a flag (5% first): its rollback is the flag, not DNS.'],
  ['Firewall rules from the old setup', 'Rules unused for a week of flow logs are dropped rather than carried over.'],
];
const COMMITS = { 'Move the session store to Redis': ['redis/session-store', 'c4e19a0', 'sessions to Redis 7'], 'Kafka cluster': ['infra/kafka', '7f2d913', 'three brokers, KRaft'], Checkout: ['svc/checkout-move', '0b8e6c2', 'checkout behind the region flag'], 'Search index on OpenSearch': ['search/opensearch', 'e51aa07', 'reindex job'] };
if (!have.has('Platform migration')) {
  plan = lead('plan', 'new', 'Platform migration', '--coordinator', 'lead', '--goal', 'Every service, database and job moved from the old hosting to the new cloud region, without downtime for shoppers').plan;
  const ids = {};
  for (const [part, who, tasks] of MIGRATION) {
    const pid = lead('add', part).task.id;
    for (const [title] of tasks) ids[title] = lead('add', title, '--assign', who, '--parent', pid).task.id;
  }
  for (const [, who, tasks] of MIGRATION)
    for (const [title, end, words] of tasks) {
      const id = ids[title];
      const c = COMMITS[title];
      const artifacts = c ? [['branch', c[0], 'the work'], ['commit', c[1], c[2]]] : [];
      if (end === 'done') work(id, who, { steps: ['Prepare', 'Do it', 'Verify'], artifacts, end: ['done', words] });
      else if (end === 'review') work(id, who, { steps: ['Write it', 'Try it'], end: ['review', words, '--by', 'human'] });
      else if (end === 'in_progress') work(id, who, { steps: ['Prepare', 'Do it', 'Verify'], stepsDone: 1, notes: [['checkpoint', `${title}: prepared, now on the main part.`]] });
      else if (end === 'blocked') {
        work(id, who, { steps: ['Prepare', 'Move'], stepsDone: 1 });
        lead('block', id, '-m', words, '--for', 'human', '--recommend', 'Now: their change takes a week, and the old addresses keep working meanwhile.');
      }
    }
  for (const [title, text] of DECISIONS) lead(...(title ? ['note', ids[title], text, '--kind', 'decision'] : ['plan', 'note', text, '--kind', 'decision']));
  lead('plan', 'checkpoint', 'Data stores, network and most services are moved; payments waits for your answer on the provider’s IP list; the cut-over runbook waits for your review. Next: idempotent consumers, accounts, tracing.');
  // three weeks of work, not the seconds this script took: its events spread back over 21 days (a demo only)
  const f = path.join(dir, '.atf', 'plans', plan, 'events.jsonl');
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  const start = Date.now() - 21 * 86400000;
  const step = (21 * 86400000 - 3600000) / lines.length;
  fs.writeFileSync(f, lines.map((l, i) => JSON.stringify({ ...JSON.parse(l), ts: new Date(start + i * step).toISOString() })).join('\n') + '\n');
  fs.rmSync(path.join(dir, '.atf', 'plans', plan, 'state.json'), { force: true });
}
// its documents (for the plan's search): two in its documents folder, one in the repo it lists
{
  plan = lead('plan', 'list').find((p) => p.title === 'Platform migration')?.id ?? '';
  const docs = path.join(dir, '.atf', 'plans', plan, 'docs');
  if (plan && !fs.existsSync(path.join(docs, 'runbook.md'))) {
    fs.mkdirSync(docs, { recursive: true });
    fs.writeFileSync(path.join(docs, 'runbook.md'), `# Cut-over runbook

## Before

- Freeze deploys from 18:00 the day before.
- Lower the DNS TTL of shop.example to 60 seconds, two days ahead.
- Check that the session store in the new region has every key (redis-cli --scan, counted on both sides).

## The cut-over

1. Put the old checkout in read-only mode: orders are queued, not lost.
2. Drain the Kafka consumers on the old side; wait until their lag is 0.
3. Switch DNS to the new load balancer.
4. Start the consumers in the new region. They are idempotent, so a message seen twice is harmless.

## Rolling back

If errors stay above 1% for five minutes: DNS back to the old load balancer, the old consumers started again.
The session store keeps replicating both ways until the old hosting is shut down, so nobody is logged out.
`);
    fs.writeFileSync(path.join(docs, 'decisions.md'), `# Decisions

## Kafka over RabbitMQ

Order events go through Kafka: we need to replay them for the new consumers, and RabbitMQ has no replay.
The legacy mailer stays on RabbitMQ until it is rewritten.

## Session store

Redis in the new region, replicated from the old one during the move; Memcached was dropped (no replication).

## Payments provider

The provider allows calls from listed IP addresses only. Their change takes a week; the new NAT addresses were sent on day 12.
`);
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs', 'architecture.md'), `# Architecture

The shop runs as services behind one load balancer: catalogue, search, cart, checkout, payments, accounts.
Checkout writes orders to Postgres and publishes an order event to Kafka; mailer, invoicing and stock consume it.

## Sessions

Sessions live in Redis, keyed by a cookie; every service reads them, only accounts writes them.
`);
    lead('plan', 'update', '--doc', 'docs/architecture.md');
  }
}
// what else a plan holds (for its Search): a file an agent wrote outside the code (recorded
// with its content, as the harnesses report it: src/writes.mjs), its scratch folder, a run's output
if (plan && !fs.existsSync(path.join(dir, '.atf', 'plans', plan, 'scratch', 'redis-keys.txt'))) {
  const pdir = path.join(dir, '.atf', 'plans', plan);
  const text = '# Database sizes before the move\n\n| database | size | readers |\n|---|---|---|\n| orders | 412 GB | checkout, invoicing, reporting |\n| catalogue | 38 GB | catalogue, search indexer |\n| accounts | 9 GB | accounts |\n\nThe orders database needs the logical replication slot sized for two days of WAL.\n';
  const sha = crypto.createHash('sha256').update(text).digest('hex');
  fs.mkdirSync(path.join(pdir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'files', sha), text);
  const written = path.join(os.homedir(), 'notes', 'db-sizes.md');
  transact(path.join(dir, '.atf'), plan, resolveActor({ id: 'dba', role: 'agent' }), () => [{ type: 'plan.file', data: { path: written, sha, size: text.length, stored: true, tool: 'write' } }]);
  fs.mkdirSync(path.join(pdir, 'scratch'), { recursive: true });
  fs.writeFileSync(path.join(pdir, 'scratch', 'redis-keys.txt'), 'keys counted on both sides (redis-cli --scan | wc -l)\nold:  1 284 377\nnew:  1 284 377\nsession:* keys match; cart:* keys match\n');
  fs.mkdirSync(path.join(pdir, 'live', 'runs'), { recursive: true });
  const t = Date.now() - 9 * 86400000;
  fs.writeFileSync(path.join(pdir, 'live', 'runs', `T4.3-${t}-tests.log`), ['> npm test -- consumers', '', '  order consumer', '    ✓ handles an order event once', '    ✓ ignores an order event seen twice (idempotent)', '    ✗ replays from offset 0 without duplicate invoices', '      Error: expected 1 invoice, got 2 (order 88121)', '', '  2 passing, 1 failing', ''].join('\n'));
}
console.log(`plans demo in ${dir}`);
