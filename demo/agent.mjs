#!/usr/bin/env node
// Demo stand-in for the LLM. It replays demo/scenario.mjs: prints the MCP calls a real session
// would make, then runs the real `jimio` commands, so tabs, the board and the timeline are genuine.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { INPUTS, WORK, WATCH } from './scenario.mjs';
import { DIRS, readItem, readMeta } from '../src/store.mjs';

const argv = process.argv.slice(2), arg = k => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : null; };
const role = arg('role'), name = arg('name'), promptFile = arg('prompt'), itemId = arg('item'), subId = arg('sub');
const speed = Number(process.env.JIMIO_DEMO_SPEED || 1);
const sleep = s => new Promise(r => setTimeout(r, (s * 1000) / speed));
const JIMIO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'jimio');

const E = '\x1b[', R = `${E}0m`, B = `${E}1m`, D = `${E}2m`;
const c = h => `${E}38;2;${[1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(';')}m`;
const W = Math.min(process.stdout.columns || 100, 100);
const say = s => process.stdout.write(s + '\n');

function header() {
  say(c('#e8845a') + '╭' + '─'.repeat(W - 2) + '╮' + R);
  const t = `✻ jim-io demo agent · ${name}`;
  say(c('#e8845a') + '│ ' + R + B + t + R + ' '.repeat(Math.max(0, W - 4 - [...t].length)) + c('#e8845a') + ' │' + R);
  const s = 'Scripted stand-in for the default LLM, replaying mock MCP data.';
  say(c('#e8845a') + '│ ' + R + D + s + R + ' '.repeat(Math.max(0, W - 4 - s.length)) + c('#e8845a') + ' │' + R);
  say(c('#e8845a') + '╰' + '─'.repeat(W - 2) + '╯' + R);
}
function user(text) { say(''); say(c('#9aa3b2') + '> ' + R + text); say(''); }
async function think(text) { say(c('#e8845a') + '✻ ' + R + c('#9aa3b2') + text + R); await sleep(1.2); }
async function tool(nm, args, result) {
  const mcp = nm.includes('.');
  const label = mcp ? `${nm.split('.')[0]} - ${nm.split('.')[1]} (MCP)` : nm[0].toUpperCase() + nm.slice(1);
  say(c('#3fc77a') + '● ' + R + B + label + R + c('#9aa3b2') + `(${args})` + R);
  await sleep(0.9);
  say(c('#5d6574') + '  ⎿  ' + R + result);
  await sleep(0.5);
}
async function jimio(...args) {
  const shown = args.map(a => (/\s|"/.test(a) ? JSON.stringify(a) : a)).join(' ');
  say(c('#3fc77a') + '● ' + R + B + 'Bash' + R + c('#9aa3b2') + `(jimio ${shown.length > W - 20 ? shown.slice(0, W - 21) + '…' : shown})` + R);
  const r = spawnSync(JIMIO, args, { encoding: 'utf8', env: process.env });
  say(c('#5d6574') + '  ⎿  ' + R + (r.stdout || r.stderr || '').trim().split('\n')[0]);
  await sleep(0.6);
  return r;
}

// Inbox: what jim-io "types" into this session (poll requests, DECISION: answers).
const inbox = path.join(DIRS.inbox, `${name}.txt`);
let offset = 0;
function readInbox() {
  if (!fs.existsSync(inbox)) return [];
  const buf = fs.readFileSync(inbox, 'utf8'); const fresh = buf.slice(offset); offset = buf.length;
  return fresh.split('\n').filter(Boolean).map(l => JSON.parse(l).text);
}
async function nextMessage() { for (;;) { const m = readInbox(); if (m.length) return m[m.length - 1]; await sleep(0.4); } }
function idle() { say(''); say(c('#5d6574') + '  ─ idle · waiting for jim-io ─' + R); }

const t0 = Date.now();
header();
user(`Read ${promptFile} and follow it.`);
await think('Reading the jim-io instructions');

if (role.startsWith('poller:')) {
  const src = role.split(':')[1];
  const queue = [...(INPUTS[src] || [])];
  say(c('#9aa3b2') + `I'm the ${src} input poller. I'll check when jim-io asks me to poll.` + R);
  for (;;) {
    idle();
    const msg = await nextMessage();
    user(msg);
    const elapsed = (Date.now() - t0) / 1000 * speed;
    const due = queue.filter(q => q.at <= elapsed);
    for (const q of due) for (const t of q.tools) await tool(...t);
    if (!due.length) await tool(...({ slack: ['slack.search_messages', 'query: "to:@jim after:last_poll"', 'nothing new'], jira: ['jira.search_issues', 'jql: "assignee = currentUser() AND updated > -10m"', 'nothing new'], sentry: ['sentry.list_issues', 'query: "is:unresolved firstSeen:-10m"', 'nothing new'], github: ['github.search_pull_requests', 'query: "review-requested:@me is:open"', 'nothing new'], snowflake: ['snowflake.run_query', 'SELECT symptom, count(*) FROM cx.tickets …', 'no new clusters'] }[src]));
    await jimio('seen', '--source', src);
    for (const q of due) {
      queue.splice(queue.indexOf(q), 1);
      const a = ['input', '--source', src, '--ref', q.ref, '--where', q.where, '--title', q.title, '--text', q.text, '--kind', q.kind, '--repo', q.repo, '--demo-key', q.key];
      if (q.who) a.push('--who', q.who); if (q.jira) a.push('--jira', q.jira);
      await jimio(...a);
    }
    say(`Captured ${due.length} new input${due.length === 1 ? '' : 's'}.`);
  }
}

if (role === 'work') {
  const it = readItem(itemId), w = WORK[it.demo_key];
  await think(`Work item ${it.id}: ${it.title}`);
  for (const t of w.ticket.tools) await tool(...t);
  await jimio('ticket', w.ticket.key, ...(w.ticket.created ? ['--created'] : []));
  const doSteps = async (steps, from) => { for (let i = 0; i < steps.length; i++) { const [tools, text] = steps[i]; await think(it.steps[from + i]); for (const t of tools) await tool(...t); await jimio('step', String(from + i + 1), text); await sleep(1.5); } };
  await doSteps(w.steps, 0);
  if (w.decision) {
    await jimio('decision', w.decision.q, '--context', w.decision.context, '--option', w.decision.options[0], '--option', w.decision.options[1]);
    say(c('#f2b13c') + 'Waiting for Jim to decide on the Flow board.' + R);
    idle();
    const msg = await nextMessage(); user(msg);
    await doSteps(w.after, w.steps.length);
  }
  for (const t of w.output.tools) await tool(...t);
  await jimio('output', w.output.kind, '--label', w.output.label, '--url', w.output.url, '--body', w.output.body);
  if (w.note) { for (const t of w.note.tools) await tool(...t); await jimio('note', w.note.text, '--url', w.note.url); }
  if (w.done) { await sleep(2); await jimio('done', w.done); }
  idle(); for (;;) { const m = await nextMessage(); user(m); say('Noted.'); idle(); }
}

if (role === 'watch') {
  const it = readItem(itemId), queue = [...(WATCH[it.demo_key] || [])];
  await think(`Watching ${it.out?.label} for comments and CI`);
  let i = 0;
  for (;;) {
    idle();
    const msg = await nextMessage(); user(msg);
    const fresh = readItem(itemId);
    if (fresh.subs.some(s => s.state === 'working')) { await tool('github.list_review_comments', `${it.out.label}`, 'nothing new while feedback is in progress'); continue; }
    const next = queue.shift();
    if (!next) { await tool('github.get_pull_request', it.out.label, 'open · no new activity'); continue; }
    if (next.merge) { await tool('github.get_pull_request', it.out.label, 'merged by @dana'); await jimio('done', next.merge); idle(); for (;;) await sleep(60); }
    await tool(next.kind === 'comment' ? 'github.list_review_comments' : 'github.list_check_runs', it.out.label, next.kind === 'comment' ? `1 new comment from ${next.who}` : next.kind === 'ci_fail' ? '1 failed check' : 'all checks passed');
    await jimio('seen', '--item', itemId);
    await jimio('sub-input', next.kind, '--who', next.who, '--text', next.text, '--url', next.url, '--demo-key', `${it.demo_key}:${i++}`);
  }
}

if (role === 'sub') {
  const it = readItem(itemId), s = it.subs.find(x => x.id === subId);
  const [key, idx] = (s.demo_key || ':0').split(':');
  const fix = WATCH[key]?.filter(x => !x.merge)[Number(idx)]?.fix;
  await think(`Feedback on ${it.out?.label} from ${s.who}: ${s.text}`);
  for (const t of fix?.steps || []) await tool(...t);
  await jimio('sub-step', fix?.text || 'Handled');
  await sleep(1);
  if (fix?.out) await jimio('sub-output', fix.out[0], '--label', fix.out[1], ...(fix.out[2] ? ['--url', fix.out[2]] : []));
  // The item's watcher moves on to the next check once this sub-input is done.
  idle(); for (;;) { const m = await nextMessage(); user(m); idle(); }
}
