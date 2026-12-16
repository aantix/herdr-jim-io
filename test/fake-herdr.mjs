#!/usr/bin/env node
// Test double for the subset of the Herdr CLI jim-io calls, backed by tmux windows and panes.
// Used only by test/e2e.mjs to exercise the plugin where Herdr is not installed.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const FILE = process.env.FAKE_HERDR_STATE || '/tmp/fake-herdr.json';
const SESSION = process.env.FAKE_HERDR_TMUX || 'herdr';
const LOCK = FILE + '.lock';
for (let i = 0; ; i++) { try { fs.mkdirSync(LOCK); break; } catch { if (i > 400) { fs.rmSync(LOCK, { recursive: true, force: true }); } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); } }
process.on('exit', () => fs.rmSync(LOCK, { recursive: true, force: true }));
const st = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { n: 0, workspaces: [], tabs: [], panes: [], notes: [], meta: [] };
const save = () => fs.writeFileSync(FILE, JSON.stringify(st, null, 2));
const tmux = (...a) => execFileSync('tmux', a, { encoding: 'utf8' }).trim();
const out = r => { process.stdout.write(JSON.stringify({ result: r }) + '\n'); save(); process.exit(0); };
const fail = m => { process.stderr.write(JSON.stringify({ error: { message: m } }) + '\n'); process.exit(1); };

const argv = process.argv.slice(2);
const opts = (from) => { const o = { env: [] }; for (let i = from; i < argv.length; i++) { const a = argv[i]; if (!a.startsWith('--')) continue; const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; if (k === 'env') o.env.push(v); else o[k] = v; } return o; };
const envFlags = env => env.flatMap(e => ['-e', e]);
function newWindow(label, cwd, env, focus) {
  const id = tmux('new-window', '-d', '-P', '-F', '#{window_id} #{pane_id}', '-t', SESSION, '-n', label, '-c', cwd || process.cwd(), ...envFlags(env));
  const [win, pane] = id.split(' ');
  if (focus) tmux('select-window', '-t', win);
  return { win, pane };
}
if (argv[0] === '--version') { process.stdout.write(`herdr ${process.env.FAKE_HERDR_VERSION || '0.9.5'}\n`); process.exit(0); }
const [a, b] = argv;
const key = `${a} ${b}`;
switch (key) {
  case 'workspace list': out({ workspaces: st.workspaces });
  case 'workspace create': {
    const o = opts(2); const n = ++st.n; const ws = { workspace_id: `w${n}`, label: o.label, number: n };
    const { win, pane } = newWindow('Flow', o.cwd, o.env, false);
    const tab = { tab_id: `w${n}:t1`, workspace_id: ws.workspace_id, label: 'Flow', win };
    const p = { pane_id: `w${n}:p1`, tab_id: tab.tab_id, tmux: pane };
    st.workspaces.push(ws); st.tabs.push(tab); st.panes.push(p);
    out({ workspace: ws, tab, root_pane: p });
  }
  case 'tab list': out({ tabs: st.tabs.filter(t => t.workspace_id === opts(2).workspace) });
  case 'tab create': {
    const o = opts(2); const ws = o.workspace; const tn = st.tabs.filter(t => t.workspace_id === ws).length + 1;
    const { win, pane } = newWindow(o.label, o.cwd, o.env, o.focus === true);
    const tab = { tab_id: `${ws}:t${tn}`, workspace_id: ws, label: o.label, win };
    const p = { pane_id: `${ws}:p${st.panes.filter(x => x.pane_id.startsWith(ws + ':')).length + 1}`, tab_id: tab.tab_id, tmux: pane };
    st.tabs.push(tab); st.panes.push(p); out({ tab, root_pane: p });
  }
  case 'tab rename': { const t = st.tabs.find(t => t.tab_id === argv[2]) || fail('no tab'); t.label = argv[3]; tmux('rename-window', '-t', t.win, argv[3]); out({ tab: t }); }
  case 'tab focus': { const t = st.tabs.find(t => t.tab_id === argv[2]) || fail('no tab'); tmux('select-window', '-t', t.win); out({ tab: t }); }
  case 'tab close': { const t = st.tabs.find(t => t.tab_id === argv[2]); if (t) tmux('kill-window', '-t', t.win); out({}); }
  case 'pane run': { const p = st.panes.find(p => p.pane_id === argv[2]) || fail('no pane'); tmux('send-keys', '-t', p.tmux, '-l', argv[3]); tmux('send-keys', '-t', p.tmux, 'Enter'); out({}); }
  case 'pane split': {
    const p = st.panes.find(p => p.pane_id === argv[2]) || fail('no pane'); const o = opts(3);
    const id = tmux('split-window', '-d', '-h', '-l', `${Math.round((1 - Number(o.ratio || 0.5)) * 100)}%`, '-P', '-F', '#{pane_id}', '-t', p.tmux, '-c', o.cwd || process.cwd(), ...envFlags(o.env));
    const ws = p.pane_id.split(':')[0];
    const np = { pane_id: `${ws}:p${st.panes.filter(x => x.pane_id.startsWith(ws + ':')).length + 1}`, tab_id: p.tab_id, tmux: id };
    st.panes.push(np); out({ pane: np });
  }
  case 'agent rename': { const p = st.panes.find(p => p.pane_id === argv[2]) || fail('no pane'); p.agent = argv[3]; out({ agent: { name: argv[3], pane_id: p.pane_id } }); }
  case 'pane report-metadata': st.meta.push(argv.slice(2)); out({});
  case 'notification show': st.notes.push(argv.slice(2)); out({});
  default: fail(`fake herdr: unsupported "${argv.join(' ')}"`);
}
