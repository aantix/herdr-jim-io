// State store: one JSON file per work item plus meta.json, written atomically under small directory locks.
// Many agents call `jimio` at once, so every read-modify-write goes through withLock().
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './config.mjs';

export const DIRS = {
  items: path.join(STATE_DIR, 'items'),
  prompts: path.join(STATE_DIR, 'prompts'),
  inbox: path.join(STATE_DIR, 'inbox'),
  locks: path.join(STATE_DIR, 'locks'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withLock(name, fn) {
  const dir = path.join(DIRS.locks, name + '.lock');
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(dir); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(dir).mtimeMs > 10000) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      if (i > 400) throw new Error(`jim-io: lock ${name} is busy`);
      sleep(25);
    }
  }
  try { return fn(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function readJSON(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJSON(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const META = path.join(STATE_DIR, 'meta.json');
export const readMeta = () => readJSON(META, { seq: 0, jira_seq: 0, workspace_id: null, pollers: {}, watchers: {} });
export function updateMeta(fn) { return withLock('meta', () => { const m = readMeta(); const r = fn(m); writeJSON(META, m); return r ?? m; }); }

const itemFile = id => path.join(DIRS.items, `${id}.json`);
export const readItem = id => readJSON(itemFile(id), null);
export function listItems() {
  return fs.readdirSync(DIRS.items).filter(f => f.endsWith('.json'))
    .map(f => readJSON(path.join(DIRS.items, f), null)).filter(Boolean)
    .sort((a, b) => b.t - a.t);
}
export function updateItem(id, fn) {
  return withLock('item-' + id, () => {
    const it = readItem(id); if (!it) throw new Error(`jim-io: no work item ${id}`);
    const r = fn(it); it.updated = Date.now(); writeJSON(itemFile(id), it); return r ?? it;
  });
}
export function createItem(fields) {
  const id = updateMeta(m => { m.seq = (m.seq || 0) + 1; return `wi${m.seq}`; });
  const it = { id, t: Date.now(), updated: Date.now(), si: -1, detail: '', decision: null, out: null, subs: [], kids: null, done: false, log: [], blocked: false, ...fields };
  withLock('item-' + id, () => writeJSON(itemFile(id), it));
  return it;
}

// Timeline events. kinds: input ticket step decision you output sub_in sub_out done
export function log(it, e) {
  const n = it.log.length ? it.log[it.log.length - 1].n + 1 : 1;
  const ev = { n, id: `${it.id}.${n}`, t: Date.now(), ...e };
  it.log.push(ev);
  return ev;
}
