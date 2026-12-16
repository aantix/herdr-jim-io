#!/usr/bin/env node
// End-to-end test of the demo flow against the tmux-backed Herdr test double.
// node test/e2e.mjs   (needs tmux)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jimio-e2e-'));
const session = 'jimio-e2e-' + process.pid;
const env = { ...process.env, HERDR_BIN_PATH: path.join(root, 'test', 'fake-herdr.mjs'), FAKE_HERDR_STATE: path.join(tmp, 'herdr.json'), FAKE_HERDR_TMUX: session,
  HERDR_PLUGIN_STATE_DIR: path.join(tmp, 'state'), JIMIO_DEMO_SPEED: process.env.JIMIO_DEMO_SPEED || '3', JIMIO_WEB_PORT: '7899' };
fs.chmodSync(env.HERDR_BIN_PATH, 0o755);
execFileSync('tmux', ['new-session', '-d', '-s', session, '-x', '220', '-y', '60']);
// panes inherit the test double so jimio inside them talks to it too
for (const k of ['HERDR_BIN_PATH', 'FAKE_HERDR_STATE', 'FAKE_HERDR_TMUX']) execFileSync('tmux', ['set-environment', '-g', k, env[k]]);

const r = spawnSync('node', [path.join(root, 'demo', 'setup.mjs')], { env, encoding: 'utf8' });
console.log(r.stdout.trim(), r.stderr.trim());
const stateDir = path.join(env.HERDR_PLUGIN_STATE_DIR, 'demo-state');
const items = () => fs.existsSync(path.join(stateDir, 'items')) ? fs.readdirSync(path.join(stateDir, 'items')).map(f => JSON.parse(fs.readFileSync(path.join(stateDir, 'items', f), 'utf8'))) : [];
const wait = ms => new Promise(res => setTimeout(res, ms));

const deadline = Date.now() + Number(process.env.E2E_SECONDS || 150) * 1000;
let answered = false;
while (Date.now() < deadline) {
  await wait(2000);
  const its = items();
  const dec = its.find(i => i.decision);
  if (dec && !answered) { spawnSync(path.join(root, 'bin', 'jimio'), ['answer', dec.id, '0'], { env: { ...env, JIMIO_STATE_DIR: stateDir, JIMIO_CONFIG_DIR: path.join(env.HERDR_PLUGIN_STATE_DIR, 'demo-config') } }); answered = true; }
  const done = its.filter(i => i.done).length;
  process.stdout.write(`\r${its.length} items · ${done} done · ${its.reduce((n, i) => n + i.subs.length, 0)} sub-inputs   `);
  if (its.length >= 7 && done >= 3 && its.reduce((n, i) => n + i.subs.length, 0) >= 10) break;
}
console.log();
const its = items();
const fail = [];
if (its.length < 7) fail.push(`expected 7 items, got ${its.length}`);
if (!its.every(i => i.jira)) fail.push('every item should have a Jira ticket');
if (!its.some(i => i.subs.length >= 2)) fail.push('expected sub-inputs on PRs');
if (!answered) fail.push('expected a decision');
const herdrState = JSON.parse(fs.readFileSync(env.FAKE_HERDR_STATE, 'utf8'));
console.log(`tabs created: ${herdrState.tabs.length} · panes: ${herdrState.panes.length} · notifications: ${herdrState.notes.length}`);
for (const i of its) console.log(` ${i.jira} ${i.done ? 'done' : 'open'} · ${i.subs.length} subs · ${i.log.length} events · ${i.title}`);
if (process.env.KEEP) console.log(`kept tmux session ${session}, state in ${tmp}`); else execFileSync('tmux', ['kill-session', '-t', session]);
if (fail.length) { console.error('FAIL\n' + fail.join('\n')); process.exit(1); }
console.log('PASS');
