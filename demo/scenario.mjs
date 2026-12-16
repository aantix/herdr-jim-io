// Demo scenario: what the mock MCP servers "return" and what the scripted agent does with it.
// Everything here is sample data. Real sessions read your Jira, Slack, Sentry, GitHub and Snowflake.
const slack = (ch, ts) => `https://acme.slack.com/archives/${ch}/p${ts}`;
const pr = (repo, n) => `https://github.com/acme/${repo}/pull/${n}`;
const prc = (repo, n, c) => `https://github.com/acme/${repo}/pull/${n}#discussion_r${c}`;
const run = (repo, id) => `https://github.com/acme/${repo}/actions/runs/${id}`;
const commit = (repo, sha) => `https://github.com/acme/${repo}/commit/${sha}`;

// Inputs each poller finds, by seconds since the demo started.
export const INPUTS = {
  slack: [
    { at: 0, key: 'stripe401', ref: slack('C04INCID', '1765734600001234'), where: '#incidents', who: '@alex', kind: 'bug', repo: 'api-service',
      title: '401s on EU-West Stripe webhooks after key rotation',
      text: 'Seeing 401s on EU-West Stripe webhooks after key rotation — Jim can you look?',
      tools: [['slack.search_messages', 'query: "in:#incidents to:@jim after:15:30"', '3 messages, 1 asks Jim to act'], ['slack.get_thread', 'channel: C04INCID, ts: 1765734600.001234', '4 replies · @alex, @dana']] },
    { at: 45, key: 'ratelimit', ref: slack('C02HELP', '1765735800004411'), where: '#eng-help', who: '@lee', kind: 'question', repo: 'api-service',
      title: 'Is the rate limiter per-tenant or global?',
      text: 'Is the rate limiter per-tenant now, or still global?',
      tools: [['slack.search_messages', 'query: "@jim in:#eng-help after:16:00"', '1 new question']] },
  ],
  jira: [
    { at: 0, key: 'csv504', ref: 'https://acme.atlassian.net/browse/JIRA-412', jira: 'JIRA-412', where: 'Bug', who: '', kind: 'bug', repo: 'billing-service',
      title: 'CSV export times out (504) for ledgers over 10,000 rows',
      text: 'CSV export times out (504) for billing ledgers over 10,000 rows',
      tools: [['jira.search_issues', 'jql: "assignee = currentUser() AND status = \\"To Do\\""', '2 issues: JIRA-412, JIRA-388']] },
    { at: 0, key: 'webhook388', ref: 'https://acme.atlassian.net/browse/JIRA-388', jira: 'JIRA-388', where: 'Bug', who: '', kind: 'bug', repo: 'api-service',
      title: 'Webhook retries thundering-herd partner endpoints',
      text: 'Webhook retries thundering-herd partner endpoints after brief outages', tools: [] },
  ],
  sentry: [
    { at: 8, key: 'session418', ref: 'https://acme.sentry.io/issues/AUTH-9921/', where: 'AUTH-9921', who: '', kind: 'bug', repo: 'web-app',
      title: 'TypeError: null sessionToken on logout',
      text: "TypeError: Cannot read properties of null (reading 'sessionToken') · 1.2k events in 24h",
      tools: [['sentry.list_issues', 'project: web-app, query: "is:unresolved firstSeen:-24h", sort: freq', '5 issues, 1 over the threshold']] },
  ],
  github: [
    { at: 28, key: 'review233', ref: pr('ios-app', 233), where: 'ios-app #233', who: '@ana', kind: 'review', repo: 'ios-app',
      title: 'Review ios-app #233: offline cart sync',
      text: '@ana requested your review on ios-app #233 “Offline cart sync”',
      tools: [['github.search_pull_requests', 'query: "review-requested:@me is:open"', '1 pull request']] },
  ],
  snowflake: [
    { at: 16, key: 'receipts', ref: 'https://app.snowflake.com/acme/cx/#/worksheets/cx-receipts', where: 'CX tickets', who: '', kind: 'bug', repo: 'web-app',
      title: 'Customers cannot download receipts',
      text: '9 tickets in 24h: "Can\'t download my receipts" (cluster of 9, all after the 14:10 deploy)',
      tools: [['snowflake.run_query', 'SELECT symptom, count(*) FROM cx.tickets WHERE created_at > now()-1d GROUP BY 1', '14 rows'], ['snowflake.run_query', 'SELECT id, body FROM cx.tickets WHERE symptom = \'receipt_download\'', '9 rows']] },
  ],
};

// What each work session does. Steps are [tool calls, jimio step text].
export const WORK = {
  stripe401: {
    ticket: { key: 'JIRA-421', created: true, tools: [['jira.search_issues', 'text ~ "stripe webhook 401"', '0 issues'], ['jira.create_issue', 'project: PAY, type: Bug, summary: "401s on EU-West Stripe webhooks…"', 'JIRA-421']] },
    steps: [
      [[['datadog.query_logs', 'service:api-service region:eu-west-1 status:401 @path:/webhooks/stripe', '1,284 events since 15:12']], 'Read the webhook logs for eu-west-1: 401s started at 15:12, the minute keys rotated'],
      [[['grep', 'STRIPE_SIGNING_SECRET src/', 'src/webhooks/verify.ts:14 · cached at boot']], 'Root cause: the signing secret is cached at boot and never reloaded after rotation'],
      [[['edit', 'src/webhooks/verify.ts', '+18 −4'], ['edit', 'test/webhooks/verify.test.ts', '+42']], 'Reload the signing secret on the rotation event, with a regression test'],
      [[['bash', 'npm test', '212 passed']], '212 tests passing'],
    ],
    output: { kind: 'pr', label: 'PR #934', url: pr('api-service', 934), body: 'Reload Stripe signing secret on key rotation', tools: [['github.create_pull_request', 'repo: acme/api-service, head: jim/wi1-401s…', '#934']] },
    note: { text: 'Posted the root cause and PR #934 in the #incidents thread', url: slack('C04INCID', '1765734900005521'), tools: [['slack.post_message', 'channel: C04INCID, thread_ts: 1765734600.001234', 'ok']] },
  },
  csv504: {
    ticket: { key: 'JIRA-412', created: false, tools: [['jira.get_issue', 'JIRA-412', 'Bug · billing-service · P2']] },
    steps: [
      [[['bash', 'make seed LEDGER_ROWS=25000 && curl -s -o /dev/null -w "%{http_code}" :8080/exports/ledger.csv', '504 after 60.0s']], 'Reproduced with a 25k-row ledger: 504 after 60s'],
      [[['read', 'app/exports/ledger_csv.rb', '74 lines']], 'Root cause: the ORM loads the whole ledger into memory before writing the CSV'],
    ],
    decision: { q: 'Two ways to fix the 504 — which one?', context: 'A streaming cursor fixes any ledger size (about 2 days). Raising the ALB timeout to 90s ships today but tops out near 40k rows.', options: ['Streaming cursor', 'Raise ALB timeout'] },
    after: [
      [[['edit', 'app/exports/ledger_csv.rb', '+51 −22']], 'Streamed the ledger in 1,000-row batches with find_each'],
      [[['playwright.navigate', '/billing/exports', 'ok'], ['playwright.screenshot', 'export-25k.png', 'saved']], 'Playwright: 25k-row export downloads in 6.2s'],
    ],
    output: { kind: 'pr', label: 'PR #936', url: pr('billing-service', 936), body: 'Stream ledger CSV export in batches', tools: [['github.create_pull_request', 'repo: acme/billing-service', '#936']] },
  },
  webhook388: {
    ticket: { key: 'JIRA-388', created: false, tools: [['jira.get_issue', 'JIRA-388', 'Bug · api-service · P1']] },
    steps: [
      [[['datadog.query_metrics', 'webhook.retry.count by partner', 'spikes of 40x after each outage']], 'Partner outages trigger retries from every worker at the same second'],
      [[['read', 'src/webhooks/retry.ts', 'fixed 2s interval']], 'Root cause: a fixed 2-second retry interval with no jitter'],
      [[['edit', 'src/webhooks/retry.ts', '+33 −9']], 'Jittered exponential backoff, capped per partner'],
      [[['bash', 'npm test', '188 passed']], '188 tests passing'],
    ],
    output: { kind: 'pr', label: 'PR #891', url: pr('api-service', 891), body: 'Jittered exponential backoff for webhook retries', tools: [['github.create_pull_request', 'repo: acme/api-service', '#891']] },
  },
  session418: {
    ticket: { key: 'JIRA-418', created: true, tools: [['jira.search_issues', 'text ~ "sessionToken"', '0 issues'], ['jira.create_issue', 'project: WEB, type: Bug, summary: "TypeError: null sessionToken…"', 'JIRA-418']] },
    steps: [
      [[['sentry.get_issue', 'AUTH-9921', 'stack: auth/refresh.ts:88 · 1,204 events']], 'Pulled the stack trace and breadcrumbs: every event follows a logout'],
      [[['read', 'src/auth/refresh.ts', 'refresh promise outlives logout']], 'Root cause: logout clears the session before the token refresh resolves'],
      [[['edit', 'src/auth/refresh.ts', '+12 −3']], 'Cancel the pending refresh on logout'],
      [[['bash', 'npm test', '148 passed']], '148 tests passing'],
    ],
    output: { kind: 'pr', label: 'PR #935', url: pr('web-app', 935), body: 'Cancel token refresh on logout', tools: [['github.create_pull_request', 'repo: acme/web-app', '#935']] },
  },
  receipts: {
    ticket: { key: 'JIRA-422', created: true, tools: [['jira.create_issue', 'project: WEB, type: Bug, summary: "Customers cannot download receipts"', 'JIRA-422']] },
    steps: [
      [[['snowflake.run_query', 'SELECT … FROM cx.tickets WHERE symptom = \'receipt_download\'', '9 rows · all after 14:10']], 'All 9 tickets started after the 14:10 deploy'],
      [[['read', 'src/billing/receipt-link.ts', 'expiresIn: 30']], 'Root cause: signed S3 receipt URLs expire after 30 seconds, before the redirect finishes'],
      [[['edit', 'src/billing/receipt-link.ts', '+4 −1']], 'Extend the receipt URL lifetime to 10 minutes'],
      [[['bash', 'npm test', '161 passed']], '161 tests passing'],
    ],
    output: { kind: 'pr', label: 'PR #937', url: pr('web-app', 937), body: 'Extend receipt URL lifetime', tools: [['github.create_pull_request', 'repo: acme/web-app', '#937']] },
  },
  ratelimit: {
    ticket: { key: 'JIRA-423', created: true, tools: [['jira.create_issue', 'project: API, type: Task, summary: "Answer: rate limiter scope"', 'JIRA-423']] },
    steps: [
      [[['grep', 'rate_limit config/', 'config/tenants/limits.yml']], 'Found per-tenant limits in config/tenants/limits.yml (since v4.12)'],
      [[], 'Drafted the answer with file references'],
    ],
    output: { kind: 'slack', label: 'Thread reply', url: slack('C02HELP', '1765735900007788'), body: 'Per-tenant since v4.12. Limits live in config/tenants/limits.yml.', tools: [['slack.post_message', 'channel: C02HELP, thread_ts: 1765735800.004411', 'ok']] },
    done: 'Answered',
  },
  review233: {
    ticket: { key: 'JIRA-424', created: true, tools: [['jira.create_issue', 'project: IOS, type: Task, summary: "Review ios-app #233"', 'JIRA-424']] },
    steps: [
      [[['bash', 'gh pr checkout 233 && xcodebuild test', '96 passed']], 'Checked out #233 in a worktree, 96 tests passing'],
      [[['github.get_pull_request_diff', 'acme/ios-app#233', '9 files, +612 −140']], 'Reviewed 9 files: one race in CartSyncQueue, two missing tests'],
    ],
    output: { kind: 'prreply', label: 'Review on #233', url: prc('ios-app', 233, 61844210), body: '3 comments posted', tools: [['github.create_review', 'acme/ios-app#233, event: COMMENT', '3 comments']] },
  },
};

// What each PR watcher sees, in order, one per check.
export const WATCH = {
  stripe401: [
    { kind: 'comment', who: '@dana', text: 'Can we emit a metric when the secret reloads?', url: prc('api-service', 934, 61840017),
      fix: { steps: [['edit', 'src/webhooks/verify.ts', '+6']], text: 'Added a stripe.secret_reload counter and pushed', out: ['prreply', 'Reply on PR #934', prc('api-service', 934, 61840133)] } },
    { kind: 'ci_pass', who: 'GitHub Actions', text: '14/14 checks passed', url: run('api-service', 7731020), fix: { steps: [], text: 'Nothing to fix', out: ['note', 'Ready to merge'] } },
    { merge: 'Merged · PR #934' },
  ],
  webhook388: [
    { kind: 'comment', who: '@marcus', text: 'Should we cap the max backoff at 5 minutes?', url: prc('api-service', 891, 61831002),
      fix: { steps: [['edit', 'src/webhooks/retry.ts', '+2 −1']], text: 'Capped the max backoff at 5 minutes', out: ['prreply', 'Reply on PR #891', prc('api-service', 891, 61831140)] } },
    { kind: 'ci_fail', who: 'GitHub Actions', text: 'retry_spec failed — flaky clock', url: run('api-service', 7731166),
      fix: { steps: [['read', 'test/retry.spec.ts', 'uses Date.now()'], ['edit', 'test/retry.spec.ts', '+5 −2']], text: 'Froze the clock in the retry spec', out: ['commit', 'Commit 4a91f2 pushed', commit('api-service', '4a91f2')] } },
    { kind: 'ci_pass', who: 'GitHub Actions', text: '14/14 checks passed', url: run('api-service', 7731301), fix: { steps: [], text: 'Nothing to fix', out: ['note', 'Ready to merge'] } },
  ],
  session418: [
    { kind: 'ci_fail', who: 'GitHub Actions', text: 'auth.e2e failed — logout race', url: run('web-app', 7731088),
      fix: { steps: [['bash', 'npx playwright test auth.e2e', '1 failed']], text: 'Awaited the cancelled refresh in the e2e test', out: ['commit', 'Commit 7be20c pushed', commit('web-app', '7be20c')] } },
    { kind: 'ci_pass', who: 'GitHub Actions', text: '31/31 checks passed', url: run('web-app', 7731240), fix: { steps: [], text: 'Nothing to fix', out: ['note', 'Ready to merge'] } },
  ],
  receipts: [
    { kind: 'comment', who: '@ken', text: 'Does this also cover invoice PDFs?', url: prc('web-app', 937, 61849320),
      fix: { steps: [['grep', 'expiresIn src/billing', '2 matches']], text: 'Yes: applied the same lifetime to invoice PDF links', out: ['prreply', 'Reply on PR #937', prc('web-app', 937, 61849401)] } },
  ],
  csv504: [
    { kind: 'ci_pass', who: 'GitHub Actions', text: '22/22 checks passed', url: run('billing-service', 7731502), fix: { steps: [], text: 'Nothing to fix', out: ['note', 'Ready to merge'] } },
  ],
  review233: [
    { kind: 'comment', who: '@ana', text: 'Addressed all 3 — PTAL', url: prc('ios-app', 233, 61850011),
      fix: { steps: [['github.get_pull_request_diff', 'acme/ios-app#233 since last review', '3 commits']], text: 'Re-reviewed the 3 new commits', out: ['prreply', 'Approved ✓', prc('ios-app', 233, 61850099)] } },
    { merge: 'Approved' },
  ],
};
