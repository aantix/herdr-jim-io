#!/usr/bin/env node
// jimio — the command line every jim-io session uses to report work, plus the plugin's entrypoints.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT, CONFIG_DIR, STATE_DIR, SOURCES, config, writeDefaultConfig } from './config.mjs';
import { readItem, listItems, readMeta } from './store.mjs';
import * as O from './orchestrator.mjs';

function parse(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s);
      const v = inline !== undefined ? inline : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
      if (k in opt) opt[k] = [].concat(opt[k], v); else opt[k] = v;
    } else pos.push(a);
  }
  return { pos, opt };
}
const list = v => (v === undefined ? [] : [].concat(v));
const die = m => { console.error(`jimio: ${m}`); process.exit(2); };
const itemId = opt => opt.item || process.env.JIMIO_ITEM || die('no work item: pass --item or run inside a jim-io work tab');
const subId = opt => opt.sub || process.env.JIMIO_SUB || die('no sub-input: pass --sub or run inside a jim-io sub-input tab');
const ok = (msg) => console.log(`jim-io ✓ ${msg}`);

const HELP = `jimio — report work to jim-io (a Herdr plugin)

Inputs (pollers):
  jimio input --source <slack|jira|sentry|github|snowflake> --ref URL --title T --text T
              [--where W] [--who @h] [--kind bug|epic|question|review] [--jira KEY] [--repo R]
  jimio seen [--source S | --item ID]       references already captured

Work sessions (inside a work tab, --item is implied):
  jimio ticket KEY [--created]             link or record the Jira ticket
  jimio step N "what you did"              finish step N (see the steps in your prompt)
  jimio note "text" [--url URL]            add a line to the timeline
  jimio kids KEY="title" ...               record an epic's child tickets; jimio kid KEY working|done
  jimio decision "question" --option A --option B [--context C]   then wait for DECISION:
  jimio output <pr|prreply|slack> --label L --url URL --body B
  jimio done "final status"

PR watchers and feedback sessions:
  jimio sub-input <comment|ci_fail|ci_pass> --who W --text T --url URL
  jimio sub-step "what you did"
  jimio sub-output <prreply|commit|note> --label L [--url URL]

Jim:
  jimio list | show ID | answer ID N | go ID | poll | board | web | config | state`;

const [cmd, ...rest] = process.argv.slice(2);
const { pos, opt } = parse(rest);

switch (cmd) {
  case undefined: case 'help': case '--help': case '-h': console.log(HELP); break;

  // ------------------------------------------------ plugin entrypoints
  case 'bootstrap': {
    writeDefaultConfig();
    if (opt['if-autostart'] && !config().autostart) { ok('autostart is off; run the jim-io.open action to start'); break; }
    const m = O.ensureWorkspace({ focus: !!opt.focus }); ok(`workspace ${m.workspace_id} ready (${Object.keys(m.pollers).length} input pollers)`); break;
  }
  case 'board': await import('./board.mjs'); break;
  case 'poll': ok(`asked ${O.schedule(Date.now(), { force: true })} pollers and watchers to check now`); break;
  case 'on-agent-status': { try { O.onAgentStatus(JSON.parse(process.env.HERDR_PLUGIN_EVENT_JSON || '{}')); } catch {} break; }
  case 'config': console.log(writeDefaultConfig()); break;
  case 'demo': {
    spawnSync('node', [path.join(ROOT, 'demo', 'setup.mjs')], { stdio: 'inherit', env: process.env });
    break;
  }
  case 'web': {
    const url = `http://127.0.0.1:${config().web.port}/`;
    const ui = '/Applications/Herdr.app/Contents/MacOS/Herdr';
    const r = spawnSync(ui, ['browser', 'open', url], { stdio: 'ignore' });
    console.log(r.status === 0 ? `Opened ${url} in Herdr UI` : `Open ${url} (the Flow board serves it)`);
    break;
  }

  // ------------------------------------------------ inputs
  case 'input': {
    if (!opt.source || !SOURCES[opt.source]) die('--source must be one of ' + Object.keys(SOURCES).join(', '));
    if (!opt.title && !opt.text) die('--title or --text is required');
    const r = O.captureInput({ source: opt.source, ref: opt.ref, where: opt.where, who: opt.who, title: opt.title, text: opt.text, kind: opt.kind, jira: opt.jira, repo: opt.repo, demoKey: opt['demo-key'] });
    ok(r.duplicate ? `already captured as ${r.item.id}` : `captured ${r.item.id} → new tab "${r.item.title}"`);
    break;
  }
  case 'seen': {
    const items = listItems();
    if (opt.item) { const it = readItem(opt.item); for (const s of it?.subs || []) console.log(s.link || `${s.kind}: ${s.text}`); }
    else for (const it of items) if (!opt.source || it.src === opt.source) console.log(it.link);
    break;
  }

  // ------------------------------------------------ work sessions
  case 'ticket': { const it = O.setTicket(itemId(opt), pos[0] || die('ticket KEY'), !!opt.created); ok(`${it.id} → ${it.jira}`); break; }
  case 'step': { const it = O.step(itemId(opt), pos[0], pos.slice(1).join(' ') || opt.text || ''); ok(`${it.jira || it.id} step ${it.si + 1}/${it.steps.length} · ${it.steps[it.si]}`); break; }
  case 'note': { O.note(itemId(opt), pos.join(' '), opt.url); ok('noted'); break; }
  case 'kids': { const pairs = pos.map(p => p.split(/=(.*)/s)); O.kids(itemId(opt), pairs); ok(`${pairs.length} child tickets`); break; }
  case 'kid': { O.kid(itemId(opt), pos[0], pos[1] || 'working'); ok(`${pos[0]} ${pos[1] || 'working'}`); break; }
  case 'decision': {
    const id = itemId(opt), it = readItem(id), sub = process.env.JIMIO_SUB || opt.sub || null;
    const agent = sub ? it.subs.find(s => s.id === sub)?.agent : process.env.JIMIO_ROLE === 'watch' ? it.watch_agent : it.agent;
    const opts = list(opt.option); if (opts.length < 2) die('give at least two --option values');
    O.decision(id, sub, pos.join(' '), opt.context, opts, agent);
    ok('decision posted to the Flow board — stop here and wait for the DECISION: message');
    break;
  }
  case 'answer': { const it = O.answer(pos[0], pos[1] ?? 0); ok(`${it.jira || it.id}: ${it.detail}`); break; }
  case 'output': { const it = O.output(itemId(opt), pos[0] || die('output KIND'), opt.label || '', opt.url, opt.body); ok(`${it.jira || it.id} output: ${it.out.label}${pos[0] === 'pr' || pos[0] === 'prreply' ? ' (watcher started)' : ''}`); break; }
  case 'done': { const it = O.done(itemId(opt), pos.join(' ') || 'Done'); ok(`${it.jira || it.id} done`); break; }

  case 'sub-input': {
    const r = O.subInput(itemId(opt), pos[0] || die('sub-input KIND'), opt.who, opt.text || '', opt.url, opt['demo-key']);
    ok(r.duplicate ? 'already captured' : `sub-input ${r.sub.id} → new tab`);
    break;
  }
  case 'sub-step': { O.subStep(itemId(opt), subId(opt), pos.join(' ')); ok('sub-step recorded'); break; }
  case 'sub-output': { O.subOutput(itemId(opt), subId(opt), pos[0] || die('sub-output KIND'), opt.label || '', opt.url); ok('sub-output recorded'); break; }

  // ------------------------------------------------ inspection
  case 'list': {
    const items = listItems();
    if (opt.json) { console.log(JSON.stringify(items, null, 2)); break; }
    for (const it of items) console.log(`${it.id.padEnd(6)} ${(it.jira || '—').padEnd(10)} ${(it.done ? 'done' : it.decision ? 'NEEDS YOU' : it.out ? 'watching' : 'working').padEnd(10)} ${it.title}`);
    break;
  }
  case 'show': { const it = readItem(pos[0] || itemId(opt)); if (!it) die('no such item'); console.log(`${it.jira || it.id} · ${it.title}\n${O.timelineText(it)}`); break; }
  case 'go': O.focusItem(pos[0], pos[1]); break;
  case 'state': console.log(JSON.stringify({ meta: readMeta(), items: listItems(), state_dir: STATE_DIR, config_dir: CONFIG_DIR }, null, 2)); break;
  default: die(`unknown command "${cmd}". Run jimio help.`);
}
