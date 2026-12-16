#!/usr/bin/env node
// `herdr plugin action invoke jim-io.demo` — start a self-contained demo workspace.
// Uses its own config and state so it never touches your real jim-io work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const base = process.env.HERDR_PLUGIN_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'jim-io');
const stateDir = path.join(base, 'demo-state'), configDir = path.join(base, 'demo-config');
fs.rmSync(stateDir, { recursive: true, force: true });
fs.mkdirSync(configDir, { recursive: true });
const cwd = path.join(base, 'demo-workdir'); fs.mkdirSync(cwd, { recursive: true });
fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({
  demo: true, demo_speed: Number(process.env.JIMIO_DEMO_SPEED || 1), workspace_label: 'jim-io demo', cwd,
  jira_url: 'https://acme.atlassian.net', web: { port: Number(process.env.JIMIO_WEB_PORT || 7879) },
}, null, 2));
const bin = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'jimio');
const r = spawnSync(bin, ['bootstrap', '--focus'], { stdio: 'inherit', env: { ...process.env, JIMIO_STATE_DIR: stateDir, JIMIO_CONFIG_DIR: configDir, JIMIO_DEMO: '1' } });
process.exit(r.status ?? 1);
