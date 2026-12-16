// Configuration: defaults merged with <plugin config dir>/config.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

export const CONFIG_DIR =
  process.env.JIMIO_CONFIG_DIR || process.env.HERDR_PLUGIN_CONFIG_DIR ||
  path.join(os.homedir(), '.config', 'jim-io');

export const STATE_DIR =
  process.env.JIMIO_STATE_DIR || process.env.HERDR_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), '.local', 'state', 'jim-io');

export const SOURCES = {
  slack:     { name: 'Slack',        every_minutes: 5,  instructions: 'Messages in #incidents, direct messages, and @-mentions of me that ask me to fix, investigate, answer, or review something.' },
  jira:      { name: 'Jira',         every_minutes: 10, instructions: 'Bugs and epics assigned to me (or unassigned in my team\'s board) in status "To Do" or "Selected for Development".' },
  sentry:    { name: 'Sentry',       every_minutes: 10, instructions: 'New or regressed unresolved issues in my projects with at least 50 events in the last 24 hours.' },
  github:    { name: 'GitHub',       every_minutes: 5,  instructions: 'Pull requests where my review (or my team\'s review) is requested and not yet given.' },
  snowflake: { name: 'Snowflake CX', every_minutes: 30, instructions: 'Customer support tickets from the last 24 hours (table CX.TICKETS). Cluster them by symptom; a cluster of 3 or more tickets with the same symptom is one piece of work.' },
};

const DEFAULTS = {
  // The default LLM: any agent kind Herdr can start (`herdr agent start --kind`).
  agent: { kind: 'claude', args: [] },
  // Demo mode replaces the LLM with a scripted stand-in and the MCP servers with fixtures.
  demo: false,
  autostart: false,                  // create the workspace and pollers whenever Herdr starts
  jira_url: '',                      // e.g. https://acme.atlassian.net, for ticket links
  demo_speed: 1,
  workspace_label: 'jim-io',
  cwd: os.homedir(),                 // where work tabs open; agents create git worktrees from here
  repos: {},                         // optional { "api-service": "~/dev/api-service" }
  close_done_tabs: false,
  web: { port: 7878 },
  watch_every_minutes: 3,            // how often PR watchers check comments and CI
  sources: Object.fromEntries(Object.entries(SOURCES).map(([k, v]) => [k, { enabled: true, every_minutes: v.every_minutes, instructions: v.instructions }])),
};

function merge(a, b) {
  if (Array.isArray(a) || Array.isArray(b) || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return b ?? a;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
  return out;
}

export function expand(p) { return p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p; }

let cached;
export function config() {
  if (cached) return cached;
  let user = {};
  const file = path.join(CONFIG_DIR, 'config.json');
  try { user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') console.error(`jim-io: ignoring ${file}: ${e.message}`); }
  cached = merge(DEFAULTS, user);
  if (process.env.JIMIO_DEMO === '1') cached.demo = true;
  if (process.env.JIMIO_DEMO_SPEED) cached.demo_speed = Number(process.env.JIMIO_DEMO_SPEED) || 1;
  cached.cwd = expand(cached.cwd);
  return cached;
}

export function writeDefaultConfig() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const file = path.join(CONFIG_DIR, 'config.json');
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(DEFAULTS, null, 2) + '\n');
  return file;
}
