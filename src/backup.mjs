// Backing up a private plan (docs/team-plans.md): opt-in, encrypted on this devpod for the
// team's database (teammates can make themselves admins there; only what they cannot read
// stays private).
//
// Keys: a random 256-bit data key encrypts everything. The person's passphrase locks it
// (scrypt with a random salt, then AES-256-GCM: a wrong passphrase fails at once); the
// target keeps the salt and the locked key, so a new devpod unlocks it with the passphrase
// alone, and a new passphrase locks the same key again (nothing re-encrypted). Here, the
// unlocked key in ~/.config/atf/backup.key (mode 600): backups run unattended.
//
// [backup] in your config: enabled, to ("postgres": the team's server, [team]'s connection;
// "dir:<path>": a folder, for the tests).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { userConfigDir } from './config.mjs';
import { readConfigFile, writeConfigFile } from './toml.mjs';
import { dirRemote } from './remotes/dir.mjs';
import { fold } from './core.mjs';
import { docsDir, eventsPath, initRoot, planDir, registerRoot, resolveActor, scratchDir, setCurrentPlan, ROOT_NAME } from './store.mjs';
import { syncShared } from './docsync.mjs';
import { currentPerson } from './person.mjs';
import { projectsDir, slug } from './share.mjs';
import { pendingOf, syncState } from './sync.mjs';

// scrypt: memory-hard, so guessing a passphrase from the database's copy is slow
export const KDF = { name: 'scrypt', N: 1 << 15, r: 8, p: 1 };
const MAXMEM = 128 * 1024 * 1024;
export const MIN_PASSPHRASE = 12;

const derive = (passphrase, salt, kdf) => crypto.scryptSync(String(passphrase).normalize('NFC'), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: MAXMEM });

/** `buf` encrypted with `key` (AES-256-GCM): a version byte, the nonce, the tag, the text. */
export function seal(key, buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const text = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), text]);
}

/** What seal() made, back; throws when the key is not the one, or it was changed. */
export function unseal(key, buf) {
  if (buf[0] !== 1) throw new Error('not something ATF encrypted (or a newer ATF did)');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(1, 13));
  d.setAuthTag(buf.subarray(13, 29));
  return Buffer.concat([d.update(buf.subarray(29)), d.final()]);
}

/** A name for `what` under the key (a plan's id, a document's content): the same here and on a new devpod, telling nothing. */
export const nameOf = (key, what) => crypto.createHmac('sha256', key).update(what).digest('hex');

/** A new data key, locked by `passphrase`: {key, rec} (rec goes to the target). */
export function newKey(passphrase) {
  const key = crypto.randomBytes(32);
  return { key, rec: lockKey(passphrase, key) };
}

/** Which data key it is, telling nothing of it: a devpod's checked without the passphrase. */
export const fingerprint = (key) => nameOf(key, 'atf backup key');

/** `key` locked by `passphrase`: {salt, locked, kdf, fingerprint}. */
export function lockKey(passphrase, key) {
  const salt = crypto.randomBytes(16);
  return { salt, locked: seal(derive(passphrase, salt, KDF), key), kdf: { ...KDF }, fingerprint: fingerprint(key) };
}

/** The data key out of `rec` (from the target); throws 'wrong passphrase'. */
export function unlockKey(passphrase, rec) {
  try {
    return unseal(derive(passphrase, rec.salt, rec.kdf ?? KDF), rec.locked);
  } catch {
    throw Object.assign(new Error('wrong passphrase'), { wrongPassphrase: true });
  }
}

export function checkPassphrase(p) {
  if (String(p).length < MIN_PASSPHRASE) throw new Error(`a passphrase of at least ${MIN_PASSPHRASE} characters (a few words are easiest)`);
}

// ---------------------------------------------------------------- settings and the key here

/** [backup] in your config. */
export function backupSettings() {
  try {
    return readConfigFile(userConfigDir()).data?.backup ?? {};
  } catch {
    return {};
  }
}

/** Write [backup] (merged). */
export function setBackupSettings(patch) {
  const r = readConfigFile(userConfigDir());
  if (r.error) throw new Error(`${r.file}: ${r.error}`);
  const data = r.data ?? {};
  data.backup = { ...(data.backup ?? {}), ...patch };
  return writeConfigFile(userConfigDir(), data, 'config', r.file ? '' : '# Your settings (atf config shows the files in use)\n\n');
}

export const backupOn = () => backupSettings().enabled === true;

export const keyFile = () => path.join(userConfigDir(), 'backup.key');

/** The data key on this devpod, for `to`: a Buffer, or null. */
export function keyHere(to) {
  try {
    const k = JSON.parse(fs.readFileSync(keyFile(), 'utf8'));
    return k.to === to && k.key ? Buffer.from(k.key, 'base64') : null;
  } catch {
    return null;
  }
}

/** Whose the key here is (an email; a folder target is per person), or null. */
export function keyPerson(to) {
  try {
    const k = JSON.parse(fs.readFileSync(keyFile(), 'utf8'));
    return k.to === to ? k.person ?? null : null;
  } catch {
    return null;
  }
}

/** Keep the data key here: only you can read the file. */
export function keepKey(to, key, person = null) {
  const f = keyFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, to, person, key: key.toString('base64'), at: new Date().toISOString() }) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
  fs.chmodSync(f, 0o600);
}

// ---------------------------------------------------------------- targets

const b64 = (x) => (x == null ? null : Buffer.isBuffer(x) ? x : Buffer.from(x, 'base64'));
const fromRow = (r) => (r ? { salt: b64(r.salt), locked: b64(r.locked), kdf: r.kdf, fingerprint: r.fingerprint, at: r.at ?? null } : null);
const sameBuf = (a, b) => (a == null && b == null) || (a != null && b != null && Buffer.compare(a, b) === 0);

/** "dir:/x" → a folder target (the tests'): <dir>/own/<person>/key.json. */
function dirTarget(base, person) {
  if (!person) throw new Error('backing up needs to know who you are (git config user.email)');
  const dir = path.join(base, 'own', person);
  const file = path.join(dir, 'key.json');
  const events = () => dirRemote({ path: path.join(dir, 'plans') }); // numbered as a shared folder's
  const reachable = () => {
    if (!fs.existsSync(base)) throw new Error(`not reachable: ${base}`);
  };
  return {
    to: `dir:${base}`,
    where: base,
    person,
    encrypts: true,
    async getKey() {
      reachable();
      try {
        return fromRow(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    async setKey(rec, prev) {
      reachable();
      const now = await this.getKey();
      if (prev == null ? now : !now || !sameBuf(now.locked, prev) || now.fingerprint !== rec.fingerprint) return false;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ salt: rec.salt.toString('base64'), locked: rec.locked.toString('base64'), kdf: rec.kdf, fingerprint: rec.fingerprint, at: new Date().toISOString() }) + '\n');
      return true;
    },
    // a plan's events, as stored: [{seq, id, data}] (encrypted: backupRemote)
    async pullOwn(plan, after) {
      reachable();
      fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
      return events().pull(plan, after);
    },
    async pushOwn(plan, list, basedOn, strict) {
      reachable();
      fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
      return events().push(plan, list, basedOn, { strict });
    },
    async listOwn() {
      reachable();
      fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
      return events()
        .listPlans()
        .map((x) => ({ plan: x.plan, events: x.events, at: null }));
    },
    async putOwnBlob(id, buf) {
      reachable();
      const f = path.join(dir, 'blobs', id);
      if (fs.existsSync(f)) return;
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(`${f}.${process.pid}`, buf);
      fs.renameSync(`${f}.${process.pid}`, f);
    },
    async getOwnBlob(id) {
      reachable();
      try {
        return fs.readFileSync(path.join(dir, 'blobs', id));
      } catch {
        return null;
      }
    },
    close() {},
  };
}

/** "postgres": the team's server ([team]'s connection), its private tables through atf_own_*. */
async function postgresTarget(cfg = {}) {
  const pg = await import('./remotes/postgres.mjs');
  const s = pg.pgSettings(cfg);
  let c = null;
  let opening = null;
  // one connection, opened again when it drops (the sync process keeps the target)
  const conn = async () => c ?? (opening ??= pg.pgConnect(s, { onClose: () => (c = null) }).then((x) => (c = x)).finally(() => (opening = null)));
  const missing = (e) => {
    if (e.code === '42883') throw new Error('the team\'s server has no backup functions yet: run atf team setup\'s output again on it (once per team)');
    throw e;
  };
  return {
    to: 'postgres',
    where: `${s.user}@${s.host}/${s.database ?? 'postgres'}`,
    encrypts: true,
    async getKey() {
      const k = await (await conn()).query('select atf_own_key() as k').catch(missing);
      return fromRow(k.rows[0]?.k);
    },
    async setKey(rec, prev) {
      const r = await (await conn()).query('select atf_own_set_key($1::bytea, $2::bytea, $3::jsonb, $4, $5::bytea) as ok', [rec.salt, rec.locked, JSON.stringify(rec.kdf), rec.fingerprint, prev ?? null]).catch(missing);
      return r.rows[0]?.ok === true;
    },
    async pullOwn(plan, after) {
      const r = await (await conn()).query('select seq, data from atf_own_pull($1, $2)', [plan, after]).catch(missing);
      return r.rows.map((x) => ({ seq: Number(x.seq), data: x.data }));
    },
    async pushOwn(plan, list, basedOn, strict) {
      const r = await (await conn()).query('select atf_own_push($1, $2, $3::jsonb, $4) as stored', [plan, basedOn, JSON.stringify(list), !!strict]).catch(missing);
      return r.rows[0]?.stored ?? null;
    },
    async listOwn() {
      const r = await (await conn()).query('select plan, events, at::text as at from atf_own_plans()').catch(missing);
      return r.rows.map((x) => ({ plan: x.plan, events: Number(x.events), at: x.at }));
    },
    async putOwnBlob(id, buf) {
      await (await conn()).query('select atf_own_put_blob($1, $2::bytea)', [id, buf]).catch(missing);
    },
    async getOwnBlob(id) {
      const r = await (await conn()).query('select atf_own_get_blob($1) as data', [id]).catch(missing);
      return r.rows[0]?.data ?? null;
    },
    close: () => c?.close(),
  };
}

/**
 * The target `to` names (default: [backup] to, else "postgres"); `person` for a folder's;
 * `pg`: connection settings over [team]'s (the tests).
 */
export async function backupTarget(to = backupSettings().to || 'postgres', { person = null, pg = {} } = {}) {
  if (to === 'postgres') return postgresTarget(pg);
  if (String(to).startsWith('dir:')) return dirTarget(path.resolve(String(to).slice(4)), person);
  throw new Error(`backup: no such target: ${to} (postgres, or dir:<path>)`);
}

// ---------------------------------------------------------------- turning it on, a new passphrase

/**
 * Turn backing up on, for `target`: the first time a new data key locked by the passphrase
 * (`ask(question)` asks it, twice); set up before (another devpod) the passphrase unlocks
 * it. The key kept here, [backup] on. Returns {first, to, where}.
 */
export async function turnOn(target, ask) {
  let key = keyHere(target.to);
  const rec = await target.getKey();
  let first = false;
  if (rec) {
    // set up before: this devpod's key must be that one (else the passphrase unlocks it)
    if (key && fingerprint(key) !== rec.fingerprint) key = null;
    if (!key) key = unlockKey(await ask('your backup passphrase (set up before, on another devpod): '), rec);
  } else {
    const p = await ask(`a passphrase for your backups (at least ${MIN_PASSPHRASE} characters; there is no reset: keep it in a password manager): `);
    checkPassphrase(p);
    if ((await ask('the same again: ')) !== p) throw new Error('the two were not the same: nothing changed');
    const made = newKey(p);
    if (!(await target.setKey(made.rec, null))) throw new Error('backing up was set up meanwhile (another devpod): atf backup on again, with that passphrase');
    key = made.key;
    first = true;
  }
  keepKey(target.to, key, target.person ?? null);
  setBackupSettings({ enabled: true, to: target.to });
  return { first, to: target.to, where: target.where };
}

/** A new passphrase: the current one unlocks, the new one (twice) locks the same key again. */
export async function newPassphrase(target, ask) {
  const rec = await target.getKey();
  if (!rec) throw new Error('backing up was never turned on: atf backup on');
  const key = unlockKey(await ask('your current passphrase: '), rec);
  const p = await ask(`the new passphrase (at least ${MIN_PASSPHRASE} characters): `);
  checkPassphrase(p);
  if ((await ask('the same again: ')) !== p) throw new Error('the two were not the same: nothing changed');
  if (!(await target.setKey(lockKey(p, key), rec.locked))) throw new Error('it was changed meanwhile (another devpod): try again');
  keepKey(target.to, key, target.person ?? null);
  return { to: target.to, where: target.where };
}

// ---------------------------------------------------------------- the encrypting remote

/**
 * A remote for src/sync.mjs (pull, push) over `target`'s private events: the plan and each
 * event named by an HMAC under `key`, each event encrypted (its seq is the target's). A
 * backed-up plan syncs through it as a shared plan does through its remote.
 */
export function backupRemote(target, key) {
  const planName = (plan) => nameOf(key, `plan:${plan}`);
  const blobName = (sha) => nameOf(key, `blob:${sha}`); // not the sha: nobody tests for a known file
  return {
    kind: 'backup',
    to: target.to,
    where: target.where,
    // only its person reads it: what a shared plan holds back as a possible secret goes
    // (src/docsync.mjs)
    ownOnly: true,
    /** A document's or recorded file's content, by its sha256: encrypted, under its HMAC. */
    async putBlob(sha, buf) {
      await target.putOwnBlob(blobName(sha), seal(key, buf));
    },
    async getBlob(sha) {
      const box = await target.getOwnBlob(blobName(sha));
      return box ? unseal(key, b64(box)) : null;
    },
    async pull(plan, after = 0) {
      const rows = await target.pullOwn(planName(plan), after);
      return rows.map((r) => ({ ...JSON.parse(unseal(key, b64(r.data)).toString('utf8')), seq: Number(r.seq) }));
    },
    async push(plan, events, basedOn, { strict = false } = {}) {
      const list = events.map(({ seq, ...e }) => ({ id: nameOf(key, `event:${e.id}`), data: seal(key, Buffer.from(JSON.stringify(e))).toString('base64') }));
      return target.pushOwn(planName(plan), list, basedOn, strict);
    },
  };
}

// ---------------------------------------------------------------- which plans

const backupFile = (root, plan) => path.join(root, 'plans', plan, 'backup.json');

/** A plan left out of backing up (atf backup off <plan>)? */
export function leftOut(root, plan) {
  try {
    return JSON.parse(fs.readFileSync(backupFile(root, plan), 'utf8')).off === true;
  } catch {
    return false;
  }
}

/** Leave plan `plan` out of backing up, or take it in again. */
export function setLeftOut(root, plan, off) {
  const f = backupFile(root, plan);
  if (!off) return fs.rmSync(f, { force: true });
  fs.writeFileSync(f, JSON.stringify({ off: true, at: new Date().toISOString() }) + '\n');
}

/** Is plan `plan` backed up: on, private (not shared), not left out, not put away. */
export function backedUp(root, plan) {
  const dir = path.join(root, 'plans', plan);
  return backupOn() && !fs.existsSync(path.join(dir, 'remote.json')) && !fs.existsSync(path.join(dir, 'away.json')) && !leftOut(root, plan);
}

// ---------------------------------------------------------------- restoring

/**
 * Your backed-up plans, read with the key: [{id, title, status, events, at, name}] (`name`:
 * its HMAC name there). Each log is fetched and folded: the title it has now.
 */
export async function backedUpPlans(target, key) {
  const out = [];
  for (const x of await target.listOwn()) {
    const box = await target.pullOwn(x.plan, 0);
    let evs;
    try {
      evs = box.map((r) => ({ ...JSON.parse(unseal(key, b64(r.data)).toString('utf8')), seq: Number(r.seq) }));
    } catch {
      continue; // not under this key (cannot happen with one key per person): not listed
    }
    const id = evs.find((e) => e.plan)?.plan;
    if (!id || nameOf(key, `plan:${id}`) !== x.plan) continue;
    const st = fold(evs);
    out.push({ id, title: st.title ?? id, status: st.status ?? null, events: evs.length, at: x.at ?? evs.at(-1)?.ts ?? null, name: x.plan });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/**
 * Bring backed-up plan `id` back on this devpod, as a private plan: into `dir` (a project:
 * made one if it is not), else a new project named after it in your projects folder. Its
 * log and documents, as joining a shared plan fetches them; backing it up goes on from
 * there. Returns {root, dir, id, title, events}.
 */
export async function restorePlan(target, key, { id, title = null, dir = null, current = true }) {
  const folder = path.resolve(dir ?? path.join(projectsDir(), slug(title ?? id) || id));
  fs.mkdirSync(folder, { recursive: true });
  const root = fs.existsSync(path.join(folder, ROOT_NAME)) ? path.join(folder, ROOT_NAME) : initRoot(folder);
  if (fs.existsSync(eventsPath(root, id))) throw new Error(`${id} is here already: ${planDir(root, id)}`);
  fs.mkdirSync(docsDir(root, id), { recursive: true });
  const r = await syncShared(root, id, backupRemote(target, key), resolveActor({ id: 'human', role: 'human' }), currentPerson(root));
  if (!r.ok) throw new Error(r.error);
  if (!fs.existsSync(eventsPath(root, id))) throw new Error(`nothing of ${id} is backed up`);
  fs.mkdirSync(scratchDir(root, id), { recursive: true });
  registerRoot(root);
  if (current) setCurrentPlan(root, id);
  return { root, dir: folder, id, title: title ?? id, events: r.fetched ?? null };
}

/**
 * Plan `id`'s backup to sync with now ({remote, close}), or null: backing up is on, the key
 * here, the plan private and not left out (put away or not: Put away and Continue use it,
 * src/away.mjs).
 */
export async function openBackup(root, id) {
  if (!backupOn() || leftOut(root, id) || fs.existsSync(path.join(root, 'plans', id, 'remote.json'))) return null;
  const to = backupSettings().to || 'postgres';
  const key = keyHere(to);
  if (!key) return null;
  const target = await backupTarget(to, { person: keyPerson(to) });
  return { remote: backupRemote(target, key), close: () => target.close() };
}

// ---------------------------------------------------------------- what is said about it

/** `ask` for turnOn / newPassphrase from what was given (atf-web's form): each in turn. */
export const answersOf = (...given) => {
  const left = given.map((x) => (x == null ? '' : String(x)));
  return async () => {
    if (!left.length) throw new Error('a passphrase is missing');
    return left.shift();
  };
};

/** Private plan `id`'s backup: {backedUp, leftOut, at, pending, error, since}; null when shared. */
export function planBackupState(root, id) {
  if (fs.existsSync(path.join(root, 'plans', id, 'remote.json'))) return null;
  const on = backedUp(root, id);
  const st = syncState(root, id);
  return { backedUp: on, leftOut: leftOut(root, id), at: st.at, pending: on ? pendingOf(root, id).length : null, error: st.error, since: st.since };
}

/** Backing up, as it is here and there: {enabled, to, keyHere, keyThere, matches, where, error}. */
export async function backupStatus({ to = backupSettings().to || 'postgres', person = null } = {}) {
  const r = { enabled: backupOn(), to, keyHere: !!keyHere(to), keyThere: null, matches: null, where: null, error: null };
  let target = null;
  try {
    target = await backupTarget(to, { person: keyPerson(to) ?? person });
    r.where = target.where;
    const rec = await target.getKey();
    r.keyThere = !!rec;
    if (rec && r.keyHere) r.matches = fingerprint(keyHere(to)) === rec.fingerprint;
  } catch (e) {
    r.error = e.message;
  } finally {
    await target?.close();
  }
  return r;
}
