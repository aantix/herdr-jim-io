// The orchestrator: turns inputs, outputs and sub-inputs into Herdr tabs, panes and agent sessions.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, CONFIG_DIR, STATE_DIR, SOURCES, config } from './config.mjs';
import { DIRS, readMeta, updateMeta, readItem, updateItem, createItem, listItems, log } from './store.mjs';
import * as H from './herdr.mjs';

export const STEPS = {
  bug: ['Gather context', 'Root cause', 'Write fix', 'Run tests', 'Open PR'],
  question: ['Research', 'Draft answer', 'Reply'],
  review: ['Check out', 'Review diff', 'Post review'],
  epic: ['Read PRD & Figma', 'Plan tickets', 'Implement', 'E2E proof', 'Open PR'],
};
export const OUT_NAMES = { pr: 'Pull request', prreply: 'PR reply', slack: 'Slack reply', commit: 'Commit', note: 'No action' };
export const SUB_NAMES = { comment: 'PR comment', ci_fail: 'CI failed', ci_pass: 'CI passed' };

const JIMIO = path.join(ROOT, 'bin', 'jimio');

// Environment every jim-io pane gets, so `jimio` works inside agent sessions.
function paneEnv(extra = {}) {
  return {
    PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}`,
    JIMIO_STATE_DIR: STATE_DIR, JIMIO_CONFIG_DIR: CONFIG_DIR,
    ...(config().demo ? { JIMIO_DEMO: '1', JIMIO_DEMO_SPEED: String(config().demo_speed) } : {}),
    ...(process.env.HERDR_BIN_PATH ? { HERDR_BIN_PATH: process.env.HERDR_BIN_PATH } : {}),
    ...extra,
  };
}

const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ---------------------------------------------------------------- prompts
function render(name, vars) {
  let t = fs.readFileSync(path.join(ROOT, 'prompts', `${name}.md`), 'utf8');
  return t.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
}
function writePrompt(agent, text) {
  const file = path.join(DIRS.prompts, `${agent}-${Date.now()}.md`);
  fs.writeFileSync(file, text);
  return file;
}

// Hand a prompt to an agent session. Long instructions go in a file; the agent is told to read it.
export function sendPrompt(agent, text, { file = false } = {}) {
  const body = file ? `Read ${writePrompt(agent, text)} and follow it.` : text;
  if (config().demo) { fs.appendFileSync(path.join(DIRS.inbox, `${agent}.txt`), JSON.stringify({ t: Date.now(), text: body }) + '\n'); return; }
  H.promptAgent(agent, body, readMeta().agents?.[agent]);
}

// Start the default LLM in a pane, then give it its instructions.
function launchAgent({ name, pane, role, promptText, item, sub }) {
  const cfg = config();
  const file = writePrompt(name, promptText);
  if (cfg.demo) {
    const args = [`node ${JSON.stringify(path.join(ROOT, 'demo', 'agent.mjs'))}`, `--role ${role}`, `--name ${name}`, `--prompt ${JSON.stringify(file)}`];
    if (item) args.push(`--item ${item}`); if (sub) args.push(`--sub ${sub}`);
    H.run(pane, args.join(' '));
    return;
  }
  updateMeta(m => { m.agents = { ...(m.agents || {}), [name]: pane }; });
  H.startAgent(name, cfg.agent.kind, pane, cfg.agent.args || []);
  H.promptAgent(name, `You are a jim-io session. Read ${file} and follow it.`, pane);
}

// ---------------------------------------------------------------- workspace + pollers
export function ensureWorkspace({ focus = false } = {}) {
  const cfg = config();
  let meta = readMeta();
  const live = H.workspaces().some(w => w.workspace_id === meta.workspace_id);
  if (live) { if (focus && meta.board_tab) H.focusTab(meta.board_tab); return meta; }

  const ws = H.createWorkspace({ label: cfg.workspace_label, cwd: cfg.cwd, env: paneEnv() });
  H.renameTab(ws.tab_id, '◆ Flow');
  H.run(ws.pane_id, `${JIMIO} board`);
  meta = updateMeta(m => { m.workspace_id = ws.workspace_id; m.board_tab = ws.tab_id; m.board_pane = ws.pane_id; m.pollers = {}; m.watchers = {}; });

  for (const [src, s] of Object.entries(cfg.sources)) {
    if (!s.enabled) continue;
    const name = `in-${src}`;
    const tab = H.createTab({ workspace: ws.workspace_id, label: `⇣ ${SOURCES[src].name}`, cwd: cfg.cwd, env: paneEnv({ JIMIO_ROLE: 'poller', JIMIO_SOURCE: src }) });
    const text = render('poller', { source: src, source_name: SOURCES[src].name, instructions: s.instructions, agent_kind: cfg.agent.kind });
    launchAgent({ name, pane: tab.pane_id, role: `poller:${src}`, promptText: text });
    H.paneMeta(tab.pane_id, { title: `${SOURCES[src].name} input poller`, tokens: { jimio: 'input', source: SOURCES[src].name } });
    updateMeta(m => { m.pollers[src] = { agent: name, tab_id: tab.tab_id, pane_id: tab.pane_id, last_poll: 0 }; });
  }
  if (focus) H.focusTab(ws.tab_id);
  return readMeta();
}

// Ask pollers and PR watchers to check again when their interval has passed and they are idle.
export function schedule(now = Date.now(), { force = false } = {}) {
  const cfg = config(), meta = readMeta(), due = [];
  for (const [src, p] of Object.entries(meta.pollers || {})) {
    const every = (cfg.sources[src]?.every_minutes ?? 10) * 60000 / (cfg.demo ? 60 * cfg.demo_speed : 1);
    if (force || now - (p.last_poll || 0) >= every) due.push(['poller', src, p]);
  }
  for (const [id, w] of Object.entries(meta.watchers || {})) {
    const every = cfg.watch_every_minutes * 60000 / (cfg.demo ? 60 * cfg.demo_speed : 1);
    if (force || now - (w.last_poll || 0) >= every) due.push(['watcher', id, w]);
  }
  for (const [kind, key, p] of due) {
    if (!cfg.demo) {
      const a = H.agentGet(p.agent);
      if (!a || !['idle', 'done'].includes(H.agentStatus(a))) continue;
    }
    sendPrompt(p.agent, kind === 'poller' ? 'Poll now.' : 'Check the pull request now.');
    updateMeta(m => { (kind === 'poller' ? m.pollers : m.watchers)[key].last_poll = now; });
  }
  return due.length;
}

// ---------------------------------------------------------------- inputs → work tabs
export function captureInput(o) {
  const cfg = config();
  const ref = o.ref || '';
  const dup = listItems().find(i => i.src === o.source && i.link === ref && ref);
  if (dup) return { item: dup, duplicate: true };

  const kind = STEPS[o.kind] ? o.kind : 'bug';
  const it = createItem({
    src: o.source, where: o.where || '', who: o.who || '', text: o.text || o.title, title: o.title || clip(o.text || '', 70),
    kind, link: ref, repo: o.repo || '', jira: o.jira || null, created: false, steps: STEPS[kind], demo_key: o.demoKey || null,
  });
  updateItem(it.id, x => log(x, { kind: 'input', text: x.who ? `${x.who}: ${x.text}` : x.text, link: { label: `Open in ${SOURCES[x.src].name}`, url: ref } }));

  const meta = ensureWorkspace();
  const label = `${it.jira || 'NEW'} · ${clip(it.title, 32)}`;
  const tab = H.createTab({ workspace: meta.workspace_id, label, cwd: cfg.cwd, env: paneEnv({ JIMIO_ITEM: it.id, JIMIO_ROLE: 'work' }) });
  const agent = `work-${it.id}`;
  updateItem(it.id, x => Object.assign(x, { tab_id: tab.tab_id, pane_id: tab.pane_id, agent, session: agent }));

  const text = render('work', {
    item: it.id, tab_label: label, source_name: SOURCES[it.src].name, where: it.where, who_line: it.who ? ` · ${it.who}` : '',
    ref, kind, text: it.text, slug: slug(`${it.id}-${it.title}`),
    repo_line: it.repo ? `Repository: **${it.repo}**${cfg.repos[it.repo] ? ` at \`${cfg.repos[it.repo]}\`` : ''}.` : 'Find the right repository from the input and the Jira project.',
    jira_instructions: it.jira
      ? `This input already has **${it.jira}**. Run \`jimio ticket ${it.jira}\`, read it with the Jira MCP, and assign it to Jim.`
      : 'Search Jira (Jira MCP) for an existing ticket about this. If there is one, run `jimio ticket <KEY>`. If not, create one (summary = the title; description = the request, with the link above) and run `jimio ticket <KEY> --created`.',
    steps_list: STEPS[kind].map((s, i) => `${i + 1} ${s}`).join(' · '),
    kind_instructions: {
      bug: 'Reproduce first. State the root cause in the step-2 line. Write a regression test with the fix.',
      epic: 'Read the epic, its PRD / RFC (Google Docs MCP) and designs (Figma MCP). Create one child ticket per repository change with the Jira MCP and record them: `jimio kids JIRA-1="title" JIRA-2="title"`. Implement each, marking progress with `jimio kid <KEY> working|done`. Prove the feature end to end with the iOS Simulator or Playwright MCP and attach screenshots to the PR.',
      question: 'Answer from the code and docs, with file references. Keep the answer short.',
      review: 'Check the pull request out in a worktree, run its tests, and review the diff for correctness, tests and risk.',
    }[kind],
    output_instructions: {
      bug: 'Open the pull request (GitHub MCP or `gh`), then run `jimio output pr --label "PR #<n>" --url <url> --body "<PR title>"`. jim-io starts a watcher for comments and CI on it.' +
        (it.src === 'slack' ? '\nThen reply in the original Slack thread with the root cause and the PR link (Slack MCP) and run `jimio note "Posted the RCA and PR in the Slack thread" --url <reply permalink>`.' : ''),
      epic: 'Open the pull request with the proofs, then `jimio output pr --label "PR #<n>" --url <url> --body "<PR title>"`.',
      question: 'Reply in the original thread (Slack MCP), then `jimio output slack --label "Thread reply" --url <reply permalink> --body "<the answer, one line>"`, then `jimio done "Answered"`.',
      review: 'Post the review on the PR (GitHub MCP), then `jimio output prreply --label "Review on #<n>" --url <review url> --body "<n> comments posted"`. jim-io watches the PR for the author\'s response.',
    }[kind],
  });
  launchAgent({ name: agent, pane: tab.pane_id, role: 'work', promptText: text, item: it.id });
  H.paneMeta(tab.pane_id, { title: it.title, tokens: { jimio: 'work', item: it.id } });
  return { item: readItem(it.id), duplicate: false };
}

// ---------------------------------------------------------------- progress reported by agents
export function setTicket(id, key, created) {
  const it = updateItem(id, x => {
    x.jira = key; x.created = !!created; if (x.si < 0) x.si = 0;
    log(x, { kind: 'ticket', text: created ? `Created ${key} — no ticket existed for this input` : `Picked up ${key}`, link: { label: key, url: jiraUrl(key) } });
  });
  if (it.tab_id) H.renameTab(it.tab_id, `${key} · ${clip(it.title, 32)}`);
  return it;
}
export const jiraUrl = key => (config().jira_url ? `${config().jira_url.replace(/\/$/, '')}/browse/${key}` : `jira:${key}`);

export function step(id, n, text) {
  return updateItem(id, x => {
    const i = Math.max(0, Math.min(x.steps.length - 1, (Number(n) || 1) - 1));
    x.si = i; x.detail = text; x.blocked = false;
    log(x, { kind: 'step', text: `${x.steps[i]} — ${text}` });
  });
}
export function note(id, text, url) { return updateItem(id, x => log(x, { kind: 'step', text, link: url ? { label: 'Open', url } : null })); }
export function kids(id, list) { return updateItem(id, x => { x.kids = list.map(([k, t]) => ({ k, t, state: 'pending' })); log(x, { kind: 'step', text: `Created child tickets ${list.map(l => l[0]).join(', ')}` }); }); }
export function kid(id, key, state) { return updateItem(id, x => { const k = x.kids?.find(k => k.k === key); if (k) { k.state = state; log(x, { kind: 'step', text: `${key} ${state === 'done' ? 'done' : 'started'} — ${k.t}` }); } }); }

export function decision(id, sub, q, ctx, options, agent) {
  const it = updateItem(id, x => { x.decision = { q, ctx: ctx || '', opts: options, sub: sub || null, agent }; log(x, { kind: 'decision', text: q, sub: sub || undefined }); });
  H.notify(`${it.jira || it.id} needs your decision`, q, 'request');
  return it;
}
export function answer(id, choice) {
  const it = readItem(id); if (!it?.decision) throw new Error(`jim-io: ${id} has no open decision`);
  const opt = it.decision.opts[Number(choice)] ?? String(choice);
  const agent = it.decision.agent || it.agent;
  updateItem(id, x => { log(x, { kind: 'you', text: `Chose: ${opt}`, sub: x.decision.sub || undefined }); x.decision = null; x.detail = `Going with: ${opt}`; });
  sendPrompt(agent, `DECISION: ${opt}. Continue with this choice.`);
  return readItem(id);
}

export function output(id, kind, label, url, body) {
  const it = updateItem(id, x => {
    x.out = { kind, label, link: url || '', body: body || '', status: kind === 'pr' ? 'Open · watching comments & CI' : kind === 'slack' ? 'Sent in thread' : 'Posted', t: Date.now() };
    x.si = x.steps.length; x.detail = '';
    log(x, { kind: 'output', okind: kind, text: kind === 'pr' ? `Opened ${label} · ${body}` : kind === 'slack' ? `Replied in thread: “${body}”` : `${label} · ${body}`, link: url ? { label, url } : null });
  });
  if (kind === 'pr' || kind === 'prreply') startWatcher(it);
  return readItem(id);
}

// Each PR output gets its own watcher session, in a pane beside the work session.
function startWatcher(it) {
  const name = `watch-${it.id}`;
  if (readMeta().watchers?.[it.id]) return;
  const p = H.splitPane({ pane: it.pane_id, cwd: config().cwd, env: paneEnv({ JIMIO_ITEM: it.id, JIMIO_ROLE: 'watch' }) });
  updateItem(it.id, x => { x.watch_pane = p.pane_id; x.watch_agent = name; });
  const text = render('watch', { item: it.id, pr_label: it.out.label, pr_url: it.out.link, jira: it.jira || '', title: it.title });
  launchAgent({ name, pane: p.pane_id, role: 'watch', promptText: text, item: it.id });
  H.paneMeta(p.pane_id, { title: `Watching ${it.out.label}`, tokens: { jimio: 'watch', item: it.id } });
  updateMeta(m => { m.watchers[it.id] = { agent: name, pane_id: p.pane_id, last_poll: Date.now() }; });
}

export function subInput(id, kind, who, text, url, demoKey) {
  let sub;
  const it = updateItem(id, x => {
    if (url && x.subs.some(s => s.link === url)) return;
    sub = { id: `${x.id}s${x.subs.length + 1}`, kind, who: who || '', text, link: url || '', t: Date.now(), proc: 'Reading it…', state: 'working', out: null, demo_key: demoKey || null };
    x.subs.push(sub);
    log(x, { kind: 'sub_in', sub: sub.id, skind: kind, text: who ? `${who}: ${text}` : text, link: url ? { label: `Open ${SUB_NAMES[kind].toLowerCase()}`, url } : null });
  });
  if (!sub) return { item: it, duplicate: true };
  const meta = readMeta();
  const label = `↳ ${it.out?.label || it.jira} · ${kind === 'comment' ? who : SUB_NAMES[kind]}`;
  const tab = H.createTab({ workspace: meta.workspace_id, label: clip(label, 40), cwd: config().cwd, env: paneEnv({ JIMIO_ITEM: id, JIMIO_SUB: sub.id, JIMIO_ROLE: 'sub' }) });
  const agent = `sub-${sub.id}`;
  updateItem(id, x => { const s = x.subs.find(s => s.id === sub.id); Object.assign(s, { tab_id: tab.tab_id, pane_id: tab.pane_id, agent }); });
  const fresh = readItem(id);
  const textP = render('sub', {
    item: id, jira: fresh.jira || '', title: fresh.title, tab_label: label, pr_label: fresh.out?.label || '', sub_kind_name: SUB_NAMES[kind], who: who || 'CI', text, url,
    branch_hint: `the branch of ${fresh.out?.label} — check it out in a worktree if you are not on it`,
    timeline: timelineText(fresh, { max: 14 }),
  });
  launchAgent({ name: agent, pane: tab.pane_id, role: 'sub', promptText: textP, item: id, sub: sub.id });
  H.paneMeta(tab.pane_id, { title: `${SUB_NAMES[kind]} on ${fresh.out?.label}`, tokens: { jimio: 'sub', item: id } });
  return { item: readItem(id), sub, duplicate: false };
}
export function subStep(id, sid, text) {
  return updateItem(id, x => { const s = x.subs.find(s => s.id === sid); if (!s) throw new Error(`no sub-input ${sid}`); s.proc = text; log(x, { kind: 'step', sub: sid, text }); });
}
export function subOutput(id, sid, kind, label, url) {
  const it = updateItem(id, x => {
    const s = x.subs.find(s => s.id === sid); if (!s) throw new Error(`no sub-input ${sid}`);
    s.state = 'done'; s.out = { kind, label, link: url || '', t: Date.now() };
    log(x, { kind: 'sub_out', sub: sid, okind: kind, text: kind === 'note' ? `✓ ${label}` : label, link: url ? { label: OUT_NAMES[kind], url } : null });
  });
  const s = it.subs.find(s => s.id === sid);
  if (config().close_done_tabs && s?.tab_id) H.closeTab(s.tab_id);
  return it;
}

export function done(id, status) {
  const it = updateItem(id, x => {
    x.done = true; x.decision = null; x.blocked = false;
    if (x.out) x.out.status = status; else x.out = { kind: 'note', label: status, link: '', body: '', status, t: Date.now() };
    log(x, { kind: 'done', text: status });
  });
  updateMeta(m => { delete m.watchers[id]; });
  H.notify(`${it.jira || it.id} done`, status, 'done');
  if (config().close_done_tabs && it.tab_id) H.closeTab(it.tab_id);
  return it;
}

// Herdr event hook: a jim-io agent waiting on a permission prompt shows as blocked on the board.
export function onAgentStatus(ev) {
  const pane = ev?.pane_id || ev?.pane?.pane_id; const status = ev?.agent_status || ev?.pane?.agent_status;
  if (!pane) return;
  for (const it of listItems()) {
    if (it.pane_id === pane || it.watch_pane === pane || it.subs.some(s => s.pane_id === pane)) {
      updateItem(it.id, x => { x.blocked = status === 'blocked'; });
      if (status === 'blocked') H.notify(`${it.jira || it.id}: session needs approval`, 'An agent is waiting on a permission prompt in its tab.', 'request');
    }
  }
}

export function timelineText(it, { max = 100 } = {}) {
  const ev = it.log.slice(-max);
  const hh = t => new Date(t).toTimeString().slice(0, 5);
  return ev.map(e => `- ${hh(e.t)} ${e.kind.replace('_', '-')}${e.sub ? ` (${e.sub})` : ''}: ${e.text}${e.link?.url ? ` <${e.link.url}>` : ''}`).join('\n');
}

export function focusItem(id, sid) {
  const it = readItem(id); if (!it) return;
  const tab = sid ? it.subs.find(s => s.id === sid)?.tab_id : it.tab_id;
  if (tab) H.focusTab(tab);
}
