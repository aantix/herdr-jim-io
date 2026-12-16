// The jim-io Flow board: a terminal UI that runs in the workspace's first tab.
// It draws the input → processing → output funnel from the state store, schedules polls,
// answers decisions, and serves the web view of the same data.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT, SOURCES, config } from './config.mjs';
import { listItems, readMeta } from './store.mjs';
import * as O from './orchestrator.mjs';

// ---------------------------------------------------------------- terminal helpers
const ESC = '\x1b[';
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const fg = h => `${ESC}38;2;${hex(h).join(';')}m`;
const bg = h => `${ESC}48;2;${hex(h).join(';')}m`;
const R = `${ESC}0m`, B = `${ESC}1m`;
const C = {
  slack: '#e0609b', jira: '#5b8def', sentry: '#a083f0', github: '#c9d1d9', snowflake: '#29b5e8', feedback: '#2fbf86',
  claude: '#e8845a', amber: '#f2b13c', green: '#3fc77a', red: '#f06262', text: '#e6e8ec', muted: '#9aa3b2', dim: '#5d6574', line: '#3a404b', sel: '#1d2533', blue: '#6aa1ff',
};
const OUTC = { pr: C.green, commit: C.green, prreply: C.github, slack: C.slack, note: C.green };
const SUBC = { comment: C.github, ci_fail: C.red, ci_pass: C.green };
const width = s => [...s].length;
function fit(text, w) { const a = [...(text ?? '')]; return a.length > w ? a.slice(0, Math.max(0, w - 1)).join('') + (w > 0 ? '…' : '') : text + ' '.repeat(w - a.length); }
// A cell is a list of [text, style] parts, cut and padded to an exact width.
function cell(parts, w) {
  let out = '', used = 0;
  for (const [t, st = ''] of parts) {
    if (used >= w) break;
    const room = w - used, txt = width(t) > room ? fit(t, room) : t;
    out += st + txt + R; used += width(txt);
  }
  return out + ' '.repeat(Math.max(0, w - used));
}
const hhmm = t => new Date(t).toTimeString().slice(0, 5);
function wrap(text, w) {
  const words = String(text).split(/\s+/), lines = []; let cur = '';
  for (const wd of words) { if (width(cur) + width(wd) + 1 > w && cur) { lines.push(cur); cur = wd; } else cur = cur ? cur + ' ' + wd : wd; }
  if (cur) lines.push(cur); return lines.length ? lines : [''];
}

// ---------------------------------------------------------------- state
const S = { items: [], sel: 0, panel: false, scroll: 0, toast: null, frame: 0 };
const rows = () => S.items.flatMap(it => [{ it }, ...(it.done ? [] : it.subs.map(s => ({ it, s })))]);
function load() { S.items = listItems().sort((a, b) => (a.done - b.done) || (b.t - a.t)); }
function current() { const r = rows(); return r[Math.min(S.sel, r.length - 1)] || null; }
function toast(msg) { S.toast = { msg, t: Date.now() }; }

// ---------------------------------------------------------------- funnel
const RIGHT = [['slack', 'Slack replies'], ['prreply', 'PR replies & reviews'], ['pr', 'PRs & commits']];
function counts() {
  const L = Object.fromEntries([...Object.keys(SOURCES), 'feedback'].map(k => [k, 0])), Rr = { slack: 0, prreply: 0, pr: 0 };
  const pulses = [];
  const now = Date.now();
  for (const it of S.items) {
    L[it.src]++; L.feedback += it.subs.length;
    const add = (o) => { const k = o.kind === 'commit' ? 'pr' : o.kind; if (k in Rr) Rr[k]++; };
    if (it.out && it.out.kind !== 'note') add(it.out);
    for (const s of it.subs) if (s.out && s.out.kind !== 'note') add(s.out);
    for (const e of it.log) {
      if (now - e.t > 2600) continue;
      if (e.kind === 'input') pulses.push(['L', it.src, e.t]);
      if (e.kind === 'sub_in') pulses.push(['L', 'feedback', e.t]);
      if ((e.kind === 'output' || e.kind === 'sub_out') && e.okind !== 'note') pulses.push(['R', e.okind === 'commit' ? 'pr' : e.okind, e.t]);
    }
  }
  return { L, Rr, pulses };
}
function funnel(W) {
  const { L, Rr, pulses } = counts(), now = Date.now();
  const running = S.items.filter(i => !i.done).length, need = S.items.filter(i => i.decision).length;
  const leftKeys = [...Object.keys(SOURCES), 'feedback'];
  const maxV = Math.max(1, ...Object.values(L), ...Object.values(Rr));
  const labW = 15, barW = 8, cenW = 22, rLabW = 26;
  const linkW = Math.max(6, Math.min(30, Math.floor((W - 2 - labW - 4 - barW * 2 - cenW - rLabW - 8) / 2)));
  const pad = ' '.repeat(Math.max(1, Math.floor((W - (labW + 4 + barW + linkW * 2 + cenW + barW + rLabW + 6)) / 2)));
  const center = ['', 'CLAUDE CODE', 'SESSIONS', '', `${running} running`, need ? `${need} need you` : '', ''];
  const lines = [];
  for (let i = 0; i < leftKeys.length; i++) {
    const k = leftKeys[i], v = L[k], col = C[k];
    const name = k === 'feedback' ? 'PR feedback' : SOURCES[k].name;
    const bar = '▆'.repeat(Math.round(v / maxV * barW));
    const p = pulses.find(x => x[0] === 'L' && x[1] === k);
    let link = (i === 0 ? '━'.repeat(linkW - 1) + '┓' : i === leftKeys.length - 1 ? '━'.repeat(linkW - 1) + '┛' : '━'.repeat(linkW - 1) + '┫').split('');
    if (!v) link = link.map(c => (c === '━' ? '╌' : c));
    if (p) { const pos = Math.min(linkW - 2, Math.floor((now - p[2]) / 2600 * (linkW - 1))); link[pos] = '●'; }
    const left = cell([[fit(name, labW - 3), v ? `${fg(C.text)}` : fg(C.dim)], [String(v).padStart(3) + ' ', fg(C.muted)], [fit(bar, barW), fg(col)]], labW + 4 + barW);
    const linkS = cell([[link.join(''), fg(v ? col : C.line)]], linkW);
    const cen = cell([[fit(' '.repeat(Math.floor((cenW - width(center[i] || '')) / 2)) + (center[i] || ''), cenW), i === 1 || i === 2 ? B + fg(C.claude) : i === 5 ? fg(C.amber) : fg(C.muted)]], cenW);
    let right = '';
    if (i < RIGHT.length) {
      const [rk, rn] = RIGHT[i], rv = Rr[rk], rc = OUTC[rk];
      let rl = (i === 0 ? '┏' + '━'.repeat(linkW - 1) : '┣' + '━'.repeat(linkW - 1)).split('');
      if (i === RIGHT.length - 1) rl[0] = '┗';
      const rp = pulses.find(x => x[0] === 'R' && x[1] === rk);
      if (rp) { const pos = 1 + Math.min(linkW - 2, Math.floor((now - rp[2]) / 2600 * (linkW - 1))); rl[pos] = '●'; }
      right = cell([[rl.join(''), fg(rv ? rc : C.line)]], linkW) + cell([[' ' + fit('▆'.repeat(Math.round(rv / maxV * barW)), barW), fg(rc)], [String(rv).padStart(3) + '  ', fg(C.muted)], [rn, fg(C.text)]], barW + rLabW + 6);
    } else if (i === RIGHT.length) {
      right = cell([['↩ PR comments and CI loop back in as sub-inputs', fg(C.feedback)]], linkW + barW + rLabW + 6);
    }
    lines.push(pad + left + linkS + cen + right);
  }
  return lines;
}

// ---------------------------------------------------------------- lanes
function arrow(state, a, b, w) {
  // state: on | flow | wait | none
  const n = Math.max(3, w - 2);
  if (state === 'none') return cell([[' ' + '╌'.repeat(n - 1) + ' ', fg(C.line)]], w);
  if (state === 'wait') { const s = '╌'.repeat(n).split(''); s[(S.frame % n)] = '·'; return cell([[' ' + s.join(''), fg(C.dim)]], w); }
  const s = ('─'.repeat(n - 1) + '▶').split('');
  if (state === 'flow') s[S.frame % (n - 1)] = '●';
  return ' ' + fg(a) + s.slice(0, Math.ceil(n / 2)).join('') + fg(b) + s.slice(Math.ceil(n / 2)).join('') + R + ' '.repeat(Math.max(0, w - n - 1));
}
const fresh = t => t && Date.now() - t < 2400;
function procPill(it) {
  if (it.done) return ['Done', C.green];
  if (it.blocked) return ['Waiting for approval in its tab', C.red];
  if (it.decision) return ['Needs you', C.amber];
  if (!it.jira) return ['Creating Jira ticket', C.muted];
  if (it.out) return [it.subs.some(s => s.state === 'working') ? 'Handling feedback' : it.out.kind === 'pr' ? 'Watching PR' : 'Waiting on reply', it.subs.some(s => s.state === 'working') ? C.claude : C.green];
  return ['Claude working', C.claude];
}
function lane(it, W, selRow) {
  const inW = Math.floor(W * 0.29), aw = 6, procW = Math.floor(W * 0.36), outW = W - inW - procW - aw * 2 - 2;
  const sc = C[it.src], selItem = selRow && selRow.it.id === it.id;
  const mark = (on) => (on ? fg(C.blue) + '▌' + R : ' ');
  const lines = [];
  const ticketT = it.log.find(e => e.kind === 'ticket')?.t, outT = it.log.find(e => e.kind === 'output')?.t;
  const a1 = !it.jira ? 'wait' : fresh(ticketT) ? 'flow' : 'on';
  const a2 = it.out ? (fresh(outT) ? 'flow' : 'on') : (it.si >= it.steps.length - 2 && !it.decision ? 'wait' : 'none');
  const [pill, pc] = procPill(it);
  const segs = it.steps.map((_, i) => (it.done || i < it.si ? '■' : i === it.si ? (it.decision ? '◆' : '▣') : '□')).join('');
  const stepName = it.si >= 0 && it.si < it.steps.length ? it.steps[it.si] : null;
  const out = it.out, oc = out ? OUTC[out.kind] || C.green : C.dim;
  const nextOut = it.kind === 'question' ? 'Slack reply' : it.kind === 'review' ? 'PR review' : 'Pull request';
  const dim = it.done ? fg(C.muted) : fg(C.text);
  const L = [
    [[[`▍${SOURCES[it.src].name} · ${it.where}`, fg(sc)], ['  ' + hhmm(it.t), fg(C.dim)]], [[`${it.jira || 'NEW'} `, B + fg(it.jira ? C.jira : C.muted)], ['● ', fg(pc)], [pill, fg(pc)]], out ? [[`▍${O.OUT_NAMES[out.kind] || 'Output'} · ${out.label}`, fg(oc)], ['  ' + hhmm(out.t), fg(C.dim)]] : [[`┄ ${nextOut}`, fg(C.dim)]]],
    [[[it.src === 'slack' ? `“${it.text}”` : it.text, dim]], [[it.title, B + dim]], out ? [[out.body || out.label, dim]] : [[it.decision ? 'blocked on your decision' : it.jira ? 'appears when the work is done' : 'waiting for a ticket', fg(C.dim)]]],
    [[[it.who || '', fg(C.muted)]], [[segs + ' ', fg(it.done ? C.green : C.claude)], [it.done ? `Closed · ${it.subs.length} follow-up${it.subs.length === 1 ? '' : 's'}` : stepName ? `${it.si + 1}/${it.steps.length} · ${stepName}` : it.out ? `${it.subs.length} follow-up${it.subs.length === 1 ? '' : 's'}` : '', fg(C.muted)]], out ? [[out.status || '', fg(it.done ? C.green : C.muted)]] : [['', '']]],
  ];
  if (it.detail && !it.done) L.push([[['', '']], [[it.detail, fg(C.muted)]], [['', '']]]);
  L.forEach((p, i) => lines.push(mark(selItem && !selRow.s) + cell(p[0], inW) + (i === 1 ? arrow(a1, sc, C.claude, aw) : ' '.repeat(aw)) + cell(p[1], procW) + (i === 1 ? arrow(a2, C.claude, oc, aw) : ' '.repeat(aw)) + cell(p[2], outW)));
  if (it.decision) {
    const opts = it.decision.opts.map((o, i) => `[${i + 1}] ${o}`).join('  ');
    lines.push(mark(selItem && !selRow.s) + ' '.repeat(inW + aw) + cell([['? ' + it.decision.q, B + fg(C.amber)]], procW + aw + outW));
    lines.push(mark(selItem && !selRow.s) + ' '.repeat(inW + aw) + cell([['  ' + opts + '   (press a number)', fg(C.amber)]], procW + aw + outW));
  }
  if (it.kids) for (const k of it.kids) {
    const kc = k.state === 'done' ? C.green : k.state === 'working' ? C.claude : C.dim;
    lines.push(' ' + ' '.repeat(inW + aw) + cell([['  ● ', fg(kc)], [`${k.k} `, fg(C.muted)], [k.t, fg(C.text)], [`  ${k.state}`, fg(C.dim)]], procW));
  }
  if (!it.done) for (const s of it.subs) {
    const on = selRow && selRow.s && selRow.s.id === s.id;
    const kc = SUBC[s.kind], soc = s.out ? (s.out.kind === 'note' ? C.green : OUTC[s.out.kind]) : C.dim;
    const inP = [[' ↳ ', fg(C.feedback)], [`${O.SUB_NAMES[s.kind]} `, fg(kc)], [s.who ? `${s.who}: ` : '', fg(C.muted)], [s.text, fg(C.text)]];
    const pP = [[s.state === 'working' ? '● ' : '✓ ', fg(s.state === 'working' ? C.claude : C.green)], [s.proc, fg(C.text)]];
    const oP = s.out ? (s.out.kind === 'note' ? [['✓ ' + s.out.label, fg(C.green)]] : [[`▍${O.OUT_NAMES[s.out.kind]} · `, fg(soc)], [s.out.label, fg(C.text)]]) : [['┄ response pending', fg(C.dim)]];
    lines.push(mark(on) + cell(inP, inW) + arrow(fresh(s.t) ? 'flow' : 'on', kc, C.claude, aw) + cell(pP, procW) + arrow(s.out ? (fresh(s.out.t) ? 'flow' : 'on') : 'wait', C.claude, soc, aw) + cell(oP, outW));
  }
  return lines;
}

// ---------------------------------------------------------------- timeline panel
function lineage(it, s) {
  if (!s) return it.log;
  const oi = it.log.findIndex(e => e.kind === 'output');
  return it.log.filter((e, i) => e.sub === s.id || (!e.sub && (oi < 0 || i <= oi)));
}
function panel(row, W, H) {
  const lines = [];
  const { it, s } = row;
  const head = s ? `${O.SUB_NAMES[s.kind]} on ${it.out?.label || ''}` : `${it.jira || it.id} · ${it.title}`;
  lines.push(cell([[' Timeline ', B + fg(C.text)], [s ? '· how this feedback was handled' : it.out ? '· how this output was produced' : '· so far', fg(C.muted)]], W));
  lines.push(cell([[' ' + head, fg(C.muted)]], W));
  lines.push(cell([[' ' + '─'.repeat(W - 2), fg(C.line)]], W));
  const colOf = e => ({ input: C[it.src], ticket: C.jira, step: C.dim, decision: C.amber, you: C.text, output: OUTC[e.okind] || C.green, sub_in: SUBC[e.skind] || C.github, sub_out: OUTC[e.okind] || C.green, done: C.green }[e.kind]);
  const who = e => ({ input: `Input · ${SOURCES[it.src].name}`, ticket: 'Jira', step: e.sub ? 'Claude · feedback session' : 'Claude', decision: 'Decision', you: 'You', output: `Output · ${O.OUT_NAMES[e.okind] || ''}`, sub_in: `Sub-input · ${O.SUB_NAMES[e.skind] || ''}`, sub_out: `Sub-output · ${O.OUT_NAMES[e.okind] || ''}`, done: 'Done' }[e.kind]);
  if (!it.done) { const [p, pc] = procPill(it); lines.push(cell([['  now  ', fg(C.dim)], ['● ', fg(pc)], [p, B + fg(pc)]], W)); lines.push(cell([['         ' + (it.detail || ''), fg(C.muted)]], W)); }
  for (const e of [...lineage(it, s)].reverse()) {
    const c = colOf(e), hollow = e.kind === 'sub_in' || e.kind === 'decision';
    lines.push(cell([[`  ${hhmm(e.t)}  `, fg(C.dim)], [hollow ? '○ ' : e.kind === 'step' ? '· ' : '● ', fg(c)], [who(e), B + fg(e.kind === 'step' ? C.muted : c)]], W));
    for (const l of wrap(e.text, W - 12)) lines.push(cell([['         │ ', fg(C.line)], [l, fg(e.kind === 'step' ? C.muted : C.text)]], W));
    if (e.link?.url) lines.push(cell([['         │ ', fg(C.line)], ['↗ ' + e.link.url, fg(C.blue)]], W));
  }
  while (lines.length < H) lines.push(' '.repeat(W));
  return lines.slice(0, H);
}

// ---------------------------------------------------------------- frame
function draw() {
  load(); S.frame++;
  const W = process.stdout.columns || 160, H = process.stdout.rows || 48;
  const running = S.items.filter(i => !i.done).length, need = S.items.filter(i => i.decision).length, doneN = S.items.filter(i => i.done).length;
  const out = [];
  const right = `● ${running} running   ◆ ${need} need you   ✓ ${doneN} done   ${hhmm(Date.now())} `;
  out.push(cell([[' jim-io ', B + fg(C.text)], ['Flow', fg(C.claude)], [config().demo ? '  · demo mode: scripted agent, mock MCP data' : '', fg(C.dim)]], W - width(right)) + fg(need ? C.amber : C.muted) + right + R);
  out.push('');
  out.push(...funnel(W));
  out.push('');
  const r = rows(); if (S.sel >= r.length) S.sel = Math.max(0, r.length - 1);
  const row = current();
  const panelW = S.panel && row ? Math.min(64, Math.floor(W * 0.4)) : 0;
  const LW = W - panelW - (panelW ? 1 : 0);
  const inW = Math.floor((LW - 1) * 0.29), aw = 6, procW = Math.floor((LW - 1) * 0.36);
  const headTop = out.length;
  out.push(' ' + cell([['INPUT', B + fg(C.muted)], ['  where the work came from', fg(C.dim)]], inW + aw) + cell([['PROCESSING', B + fg(C.muted)], ['  Jira ticket + Claude session', fg(C.dim)]], procW + aw) + cell([['OUTPUT', B + fg(C.muted)], ['  what Claude produced', fg(C.dim)]], LW - 1 - inW - procW - aw * 2));
  out.push(fg(C.line) + '─'.repeat(LW) + R);
  // lanes, scrolled so the selection stays visible
  const body = [], starts = [];
  for (const it of S.items) {
    starts.push([it.id, body.length]);
    body.push(...lane(it, LW - 1, row));
    body.push(fg(C.line) + ' ' + '┈'.repeat(LW - 2) + R);
  }
  const room = H - out.length - 2;
  if (row) {
    const st = starts.find(x => x[0] === row.it.id)?.[1] ?? 0;
    if (st < S.scroll) S.scroll = st; if (st + 8 > S.scroll + room) S.scroll = Math.max(0, st + 8 - room);
  }
  const view = body.slice(S.scroll, S.scroll + room);
  while (view.length < room) view.push('');
  if (!S.items.length) view[1] = cell([['   Waiting for the input pollers. New work appears here as it is captured. Press p to poll now.', fg(C.muted)]], LW);
  out.push(...view);
  // timeline panel on the right
  if (panelW) {
    const pl = panel(row, panelW, H - headTop - 1);
    for (let i = 0; i < pl.length; i++) {
      const y = headTop + i; if (y >= out.length) break;
      out[y] = padAnsi(out[y], LW) + fg(C.line) + '│' + R + bg('#12161d') + pl[i] + R;
    }
  }
  const keys = ' ↑↓ select   ⏎ timeline   g go to tab   1-9 answer decision   p poll now   w web view ';
  const tmsg = S.toast && Date.now() - S.toast.t < 3500 ? ' ' + S.toast.msg : '';
  out.push(cell([[keys, fg(C.dim)], [tmsg, fg(C.green)]], W));
  process.stdout.write(`${ESC}H` + out.slice(0, H).map(l => l + `${ESC}K`).join('\n') + `${ESC}J`);
}
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
function padAnsi(s, w) { const n = width(strip(s)); return n >= w ? s : s + ' '.repeat(w - n); }

// ---------------------------------------------------------------- input
function key(k) {
  const r = rows(), row = current();
  if (k === '\x1b[A' || k === '\x1bOA' || k === 'k') S.sel = Math.max(0, S.sel - 1);
  else if (k === '\x1b[B' || k === '\x1bOB' || k === 'j') S.sel = Math.min(r.length - 1, S.sel + 1);
  else if (k === '\r' || k === '\n') S.panel = !S.panel;
  else if (k === '\x1b') S.panel = false;
  else if (k === 'g' && row) { O.focusItem(row.it.id, row.s?.id); }
  else if (k === 'p') toast(`Asked ${O.schedule(Date.now(), { force: true })} sessions to poll now`);
  else if (k === 'w') toast(`Web view: http://127.0.0.1:${config().web.port}/`);
  else if (/^[1-9]$/.test(k) && row?.it.decision) {
    const i = Number(k) - 1;
    if (i < row.it.decision.opts.length) { O.answer(row.it.id, i); toast(`Sent "${row.it.decision.opts[i]}" to ${row.it.jira}`); }
  } else if (k === '\x03') { process.stdout.write(`${ESC}?25h${ESC}?1049l`); process.exit(0); }
  draw();
}

// ---------------------------------------------------------------- web view server
function serve() {
  const port = config().web.port;
  const page = path.join(ROOT, 'web', 'index.html');
  http.createServer((req, res) => {
    if (req.url.startsWith('/state.json')) { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ items: listItems(), demo: config().demo, jira_url: config().jira_url, now: Date.now() })); return; }
    if (req.url.startsWith('/poll') && req.method === 'POST') { O.schedule(Date.now(), { force: true }); res.writeHead(200); res.end('{}'); return; }
    if (req.url.startsWith('/answer') && req.method === 'POST') {
      let b = ''; req.on('data', d => (b += d)); req.on('end', () => {
        try { const { item, choice } = JSON.parse(b); O.answer(item, choice); res.writeHead(200); res.end('{}'); } catch (e) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })); }
      }); return;
    }
    if (req.url.startsWith('/go')) { const u = new URL(req.url, 'http://x'); O.focusItem(u.searchParams.get('item'), u.searchParams.get('sub')); res.writeHead(200); res.end('{}'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); fs.createReadStream(page).pipe(res);
  }).on('error', () => {}).listen(port, '127.0.0.1');
}

// ---------------------------------------------------------------- start
process.stdout.write(`${ESC}?1049h${ESC}?25l`);
process.on('exit', () => process.stdout.write(`${ESC}?25h${ESC}?1049l`));
if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', d => { for (const k of d.toString().match(/\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Z]|\x1b|[\s\S]/g) || []) key(k); }); }
process.stdout.on('resize', draw);
serve();
setInterval(draw, 250);
setInterval(() => { try { O.schedule(); } catch (e) { toast(`poll: ${e.message.slice(0, 80)}`); } }, 5000);
draw();
