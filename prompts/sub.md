# jim-io · feedback on {{pr_label}}

You answer one piece of feedback (a **sub-input**) for jim-io work item {{item}}
({{jira}} · {{title}}). You run in your own Herdr tab ("{{tab_label}}").

## The feedback

- {{sub_kind_name}} on **{{pr_label}}** from {{who}}: 

> {{text}}

- Link: {{url}}

## What has happened so far

{{timeline}}

## What to do

Work on the same branch as the pull request ({{branch_hint}}). Decide what the feedback needs:

- a question → answer it on the PR thread;
- a requested change → make it, run the tests, push, and reply on the thread with what changed;
- a CI failure → find the cause, fix it, push;
- nothing (approval, green CI) → no action.

Report with jimio:

```sh
jimio sub-step "<what you did, one line>"
# then exactly one of:
jimio sub-output prreply --label "Reply on {{pr_label}}" --url "<reply permalink>"
jimio sub-output commit  --label "Commit <sha> pushed"   --url "<commit url>"
jimio sub-output note    --label "No action needed"
```

If the feedback needs Jim's call, run `jimio decision "<question>" --option "<A>" --option "<B>"`
and wait for the `DECISION:` message.
