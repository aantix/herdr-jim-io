// Thin wrapper over the Herdr CLI — the entire CLI is the plugin API.
import { spawnSync } from 'node:child_process';

export const HERDR = process.env.HERDR_BIN_PATH || 'herdr';

export function herdr(args, { allowFail = false } = {}) {
  const r = spawnSync(HERDR, args, { encoding: 'utf8', timeout: 120000 });
  if (r.error || r.status !== 0) {
    if (allowFail) return null;
    throw new Error(`herdr ${args.join(' ')} → ${(r.stderr || r.stdout || r.error?.message || '').trim()}`);
  }
  const out = r.stdout.trim();
  if (!out) return {};
  try { const j = JSON.parse(out); return j.result ?? j; } catch { return out; }
}

const arr = (r, k) => Array.isArray(r) ? r : (r?.[k] || []);
export const workspaces = () => arr(herdr(['workspace', 'list'], { allowFail: true }), 'workspaces');
export const tabs = ws => arr(herdr(['tab', 'list', '--workspace', ws], { allowFail: true }), 'tabs');
export const agentGet = name => herdr(['agent', 'get', name], { allowFail: true });

export function envArgs(env) { return Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]); }

export function createWorkspace({ label, cwd, env }) {
  const r = herdr(['workspace', 'create', '--label', label, '--cwd', cwd, '--no-focus', ...envArgs(env)]);
  return { workspace_id: r.workspace.workspace_id, tab_id: r.tab.tab_id, pane_id: r.root_pane.pane_id };
}
export function createTab({ workspace, label, cwd, env, focus }) {
  const r = herdr(['tab', 'create', '--workspace', workspace, '--label', label, '--cwd', cwd, focus ? '--focus' : '--no-focus', ...envArgs(env)]);
  return { tab_id: r.tab.tab_id, pane_id: r.root_pane.pane_id };
}
export function splitPane({ pane, cwd, env, ratio = 0.62 }) {
  const r = herdr(['pane', 'split', pane, '--direction', 'right', '--ratio', String(ratio), '--cwd', cwd, '--no-focus', ...envArgs(env)]);
  return { pane_id: r.pane.pane_id };
}
export const run = (pane, cmd) => herdr(['pane', 'run', pane, cmd]);
export const renameTab = (tab, label) => herdr(['tab', 'rename', tab, label], { allowFail: true });
export const focusTab = tab => herdr(['tab', 'focus', tab], { allowFail: true });
export const closeTab = tab => herdr(['tab', 'close', tab], { allowFail: true });
export const notify = (title, body, sound = 'request') => herdr(['notification', 'show', title, '--body', body, '--sound', sound], { allowFail: true });
export function paneMeta(pane, { title, tokens = {} }) {
  const args = ['pane', 'report-metadata', pane, '--source', 'jim-io'];
  if (title) args.push('--title', title.slice(0, 80));
  for (const [k, v] of Object.entries(tokens)) args.push('--token', `${k}=${String(v).slice(0, 80)}`);
  return herdr(args, { allowFail: true });
}
export const startAgent = (name, kind, pane, args = []) =>
  herdr(['agent', 'start', name, '--kind', kind, '--pane', pane, '--timeout', '60000', ...(args.length ? ['--', ...args] : [])]);
export const promptAgent = (name, text) => herdr(['agent', 'prompt', name, text]);
