# clickup-mcp-read

A **strictly read-only** ClickUp MCP server. It answers questions about a
workspace — including a whole nested subtask tree, or one task in full, in
**one call** — and it cannot change anything.

[![M8ven Trust Score](https://m8ven.ai/badge/mcp/breckenreed-clickup-mcp-read-ynm8b8)](https://m8ven.ai/mcp/breckenreed-clickup-mcp-read-ynm8b8)

This is [`clickup-mcp-full`](https://github.com/breckenreed/clickup-mcp-full)
with every write path removed. Like that server, it wraps
[`@twofeetup/clickup-mcp`](https://www.npmjs.com/package/@twofeetup/clickup-mcp)
rather than forking it, so upstream fixes arrive with a dependency bump.

Use it for agents that should analyse, report on, or plan against ClickUp —
standups, audits, roadmap questions, "what changed last week" — without any
chance of a stray tool call editing a task.

## What it cannot do

Refused outright, at three independent layers: **create, update, delete, move
or duplicate a task; create, update or delete a list or folder; post a comment;
start, stop, add or delete a time entry; create, rename or delete a tag, or add
one to a task; upload an attachment; create or edit a document.**

## Why this is a separate server rather than a flag

Upstream consolidated nineteen tools into a handful of multi-action ones, so
the read/write line does not fall between tools — it falls *inside* them.
`task_comments` both reads comments and posts them. `task_time_tracking` both
reports time and starts timers. `operate_tags` both lists tags and deletes
them. A tool allowlist cannot express "reads only"; the unit that has to be
filtered is the **(tool, action) pair**, and that filtering has to live
somewhere the calling agent cannot reach.

Three layers hold the line, so no single mistake opens a write:

1. **The child never registers the write tools.** The wrapped server is started
   with `ENABLED_TOOLS` pinned to the read-capable set, so `manage_task` and
   friends have no handler at all.
2. **Every call is checked here first.** A `tools/call` is matched against the
   tool allowlist *and* the per-tool action allowlist before it is forwarded —
   so a client that names a tool it was never offered is still refused.
3. **The advertised schema is pruned.** `tools/list` drops the write tools,
   strips write actions out of each surviving `action` enum, and removes the
   parameters that exist only to carry a write. An agent is never shown an
   affordance it would then be denied.

The tools implemented in this server reach ClickUp through a single helper
that hardcodes `GET` and takes a path, not a method, so they cannot become
writes either. CI calls every one of them and fails if anything but a `GET`
goes out.

> **This is not a substitute for a read-only token.** ClickUp issues one
> personal token with the full rights of the user who created it; anything else
> holding that token can still write. This bounds what *this server* will do
> with it. For a hard guarantee, create the token under a view-only ClickUp
> account and use it here.

## Why the subtask tree

Upstream's only route to subtasks is `search_tasks` with `include_subtasks`,
which calls `GET /task/{id}?subtasks=true` and returns **full task objects for
the direct children only**. On a task with fifty subtasks nested several levels
deep that is both incomplete and ruinous for an agent's context window. The
alternative, one request per node, is worse.

`get_task_tree` walks the containing list once instead. ClickUp's
`GET /list/{id}/task?subtasks=true` returns every task in the list along with
its `parent` pointer, so the tree is reassembled locally: two requests total
regardless of depth or width, and the output is one compact line per task.

```
Task tree for 86capt3b: 23 task(s) including the root.
Statuses: in progress: 3, open: 14, complete: 6
List: Q3 Delivery

86capt3b  [in progress]  Migrate billing service  <alex>
  86captk1  [complete]  Audit current schema  <jamie>
  86captk2  [in progress]  Write migration scripts  <alex>
    86captm7  [open]  Handle partial refunds
    86captm8  [open]  Backfill historical rows
  86captk3  [open]  Cutover plan
```

## Why the activity log

Upstream's `task_comments` reads comments and nothing else, so "who moved this
deadline", "when did it go to in progress", "who added that tag" are simply
unanswerable — those events live in ClickUp's **task history**, which the
documented v2 API does not expose at any endpoint.

> **ClickUp currently refuses these events to personal tokens** (seen December
> 2026), so today this tool returns the comments only and says so. The rest of
> this section describes what it does when the events are available.

`get_task_activity` reads the history the ClickUp web app itself reads
(`GET /v1/task/{id}/history`), merges it with the comments, de-duplicates the
comments that appear in both, and renders one chronological log: every status
change, due and start date move, assignee, watcher, tag, priority, name and
description edit, custom field, list or folder move, attachment, checklist,
time estimate and task relationship, with who did it and when.

```
Activity for 86capt3b (DEV-12): Migrate billing service
7 event(s).
Kinds: Comment: 2, Due date: 1, Tags: 1, Assignee added: 1, Status: 1, Custom field: 1

2026-03-06 12:00  alex  —  Cutover moved to next week.
2026-03-05 09:00  alex  —  Due date: 2026-03-10 12:00 → 2026-03-24 12:00
2026-03-04 15:30  jamie  —  Tags: blocked, billing
2026-03-04 11:05  jamie  —  Assignee added: alex
2026-03-03 08:00  alex  —  Status: to do → in progress
2026-03-02 17:45  jamie  —  Schema audit done, moving on.
2026-03-01 10:00  alex  —  Custom field "Sprint": S-14
```

Narrow it with `fields` (raw ClickUp field names: `status`, `due_date`,
`assignee_add`, `tag`, `custom_field`, ...), `since` (ISO date or millisecond
timestamp), `limit`, `include_comments` and `oldest_first`. Timestamps are UTC.

## Why the full-task read

Upstream reads one task through `search_tasks` with `detail_level: "detailed"`,
which returns the raw ClickUp object: the description twice (plain and rich),
every custom field whether it is set or not, drop-down values as bare numbers,
avatar URLs, sharing settings. The answer to "what does this task say" is in
there, but an agent pays for all of the rest in context.

`get_task` returns the same task as a card: the fields an agent reads before
acting on a task, set custom fields only, option values resolved to their
names, checklists with their items, dependencies in both directions, the
statuses its list allows, and the full description as markdown, last.

```
Task 86capt3b (DEV-12): Migrate billing service
URL: https://app.clickup.com/t/86capt3b
Status: in progress   Priority: high
List: Q3 Delivery (900100)   Folder: Platform
Subtasks: 3 direct (get_task_tree for all levels)
Assignees: alex
Created: 2026-03-01 10:00 by jamie   Updated: 2026-03-06 12:00
Start: 2026-03-02 09:00   Due: 2026-03-24 12:00
Time estimate: 4h   Time tracked: 1h 30m
Tags: billing
Custom fields:
  Stage: Build
Checklist "Cutover" (1/2):
  [x] Freeze writes
  [ ] Switch DNS
Waiting on: 86captk9
Statuses in this list: to do (open), in progress (custom), complete (closed)

Description:
## Goal

Move billing off the monolith.
```

Status names are per list and must match exactly when filtering by them, and upstream's `get_container` does not return them, so
`get_list_statuses` does, in board order and with their type.

## Install

Nothing to clone or build. Point your agent at the package and it is fetched on
first launch.

**Claude Code**

```bash
claude mcp add clickup_read \
  --env CLICKUP_API_KEY=pk_your_token \
  --env CLICKUP_TEAM_ID=9012345678 \
  -- npx -y github:breckenreed/clickup-mcp-read
```

**Claude Desktop, Cursor, Windsurf, or any client using `mcpServers` JSON**

```json
{
  "mcpServers": {
    "clickup_read": {
      "command": "npx",
      "args": ["-y", "github:breckenreed/clickup-mcp-read"],
      "env": {
        "CLICKUP_API_KEY": "pk_your_token",
        "CLICKUP_TEAM_ID": "9012345678"
      }
    }
  }
}
```

**Hermes** (`~/.hermes/config.yaml`)

```yaml
mcp_servers:
  clickup_read:
    command: npx
    args: ["-y", "github:breckenreed/clickup-mcp-read"]
    env:
      CLICKUP_API_KEY: "${CLICKUP_API_KEY}"
      CLICKUP_TEAM_ID: "${CLICKUP_TEAM_ID}"
    connect_timeout: 60
    keepalive_interval: 60
    idle_timeout_seconds: 1800
```

**Global install**, if you would rather not resolve from GitHub on every launch:

```bash
npm install -g github:breckenreed/clickup-mcp-read
```

then use `clickup-mcp-read` as the command with no arguments.

Running this alongside `clickup-mcp-full` is fine — give them different server
names and the agent sees two distinct tool sets.

## Credentials

| Variable | Where to get it |
|---|---|
| `CLICKUP_API_KEY` | ClickUp, Settings, Apps, API Token. Starts with `pk_`. |
| `CLICKUP_TEAM_ID` | The number in your ClickUp URL, or `curl -H "Authorization: $CLICKUP_API_KEY" https://api.clickup.com/api/v2/team` and read `.teams[].id`. |

### Where the token goes

Refusing to write is only half the problem: the token this server holds is a
full-workspace credential either way, so it is kept on a short leash. All of it
is asserted by the tests in `test/`. See [SECURITY.md](SECURITY.md).

- **One origin.** Every request the native tools make is built as a `URL` and
  checked against `https://api.clickup.com` before the `Authorization` header
  is attached. A request to any other origin throws instead of being sent.
- **Read-only native path.** All native tools share a
  single helper with the method hardcoded to `GET`; callers pass a path, never
  a method or a host.
- **Redacted output.** Tool results, relayed upstream output and logs all pass
  through one function that strips the token, so an API error that echoes it
  back does not reach the agent.
- **A trimmed child environment.** The upstream server runs as a child process
  and receives only the variables it reads (`CLICKUP_*`, `REQUEST_SPACING`,
  `LOG_LEVEL`, `DOCUMENT_*`) plus what Node needs to start — not your editor's
  whole environment, and not `NODE_OPTIONS`. `ENABLED_TOOLS` and
  `DISABLED_TOOLS` are not passed through either: the child is told the
  *result* of the read-only policy, so its own filtering cannot disagree with
  it.
- **A fixed child.** The spawned server is resolved from the installed
  `@twofeetup/clickup-mcp`. `CLICKUP_MCP_ENTRY` can only point inside that
  package, so no environment variable can redirect the credential into other
  code.
- **No listening socket.** `ENABLE_SSE` is forced off and `ENABLE_STDIO` on,
  whatever the environment says, so the server is reachable only over the stdio
  pipe of the process that launched it.
- **No file uploads.** `attach_file_to_task` is absent, so a prompt injection an
  agent reads cannot become a data-egress path.

## Tools

Every tool here is read-only. Sixteen are exposed by default.

| Tool | What it does |
|---|---|
| `get_task` | One task in full: description, fields, checklists, list statuses |
| `get_list_statuses` | Every status a list allows, in board order |
| `get_task_tree` | Task plus all nested subtasks, any depth, one call |
| `get_task_activity` | Comments on a task as one log, plus system events when ClickUp releases them (currently it does not) |
| `get_workspace_hierarchy` | Spaces, folders, lists as a tree |
| `search_tasks` | One task by id, one list, or workspace-wide filters |
| `get_container` | Details of a single list or folder |
| `find_members` | Resolve a name or email to an assignee id |
| `task_comments` | Read comments (`get` only) |
| `task_time_tracking` | Read time entries (`get_entries`, `get_current`) |
| `operate_tags` | List the tags in a space (`list` only, space scope) |
| `get_custom_fields` | Fields a list offers, with types and drop-down options |
| `get_comment_replies` | Threaded replies under one comment |
| `get_list_comments` | Comments posted on a list itself |
| `get_time_in_status` | Time spent in each status, one task or up to 100 (not on the Free plan) |
| `get_current_user` | Who the token is, their timezone and current time |

With `DOCUMENT_SUPPORT=true`, two more appear: `list_documents`, and
`manage_document_page` narrowed to its `get` and `list` actions.

With `CHAT_SUPPORT=true`, `read_chat` appears: channels, messages and replies.
It is off by default because it shows the agent every conversation the token's
owner can see, direct messages included.

Upstream's `manage_task`, `manage_container`, `attach_file_to_task` and
`manage_document` are **not present and cannot be enabled**.

## Options

| Variable | Default | Effect |
|---|---|---|
| `ENABLED_TOOLS` | the tools above | Comma-separated allowlist. May only **narrow** the read-only set; write tools listed here are ignored with a warning on stderr. `get_task`, `get_list_statuses`, `get_task_tree` and `get_task_activity` are always available; the other native tools follow this list. |
| `DISABLED_TOOLS` | unset | Comma-separated blocklist. Only ever subtracts. |
| `REQUEST_SPACING` | `100` | Milliseconds between ClickUp API calls. See below. |
| `DOCUMENT_SUPPORT` | `false` | `true` exposes the two read-only document tools. |
| `CHAT_SUPPORT` | `false` | `true` exposes `read_chat`, direct messages included. Naming it in `ENABLED_TOOLS` does the same. |
| `CLICKUP_MCP_ENTRY` | unset | Path to the wrapped server, for unusual install layouts. It may only point inside the installed `@twofeetup/clickup-mcp`. |

**Raise `REQUEST_SPACING` on a shared workspace.** The default allows about ten
requests per second, while ClickUp's per-token limit is roughly 100 per minute
on most plans. The limit is counted against the token, not the tool, so an
agent that exhausts it also breaks every other integration running under the
same token. `700` keeps you under a 100 per minute ceiling.

## Notes on behaviour

**Refusals are tool errors, not transport errors.** A blocked call comes back
as a normal tool result with `isError` and a sentence saying the server is
read-only and the write is not possible here. Agents read that and move on;
a JSON-RPC error tends to get retried.

**Doc ids are not task ids.** A doc, page or chat id looks like
`2kxuzqnn-872`. ClickUp answers a task request for one with 401 "Team not
authorized", which reads like a bad token. A task tool given such an id is
refused before any request, with a pointer to the document tools.

**Subtasks in another list.** The tree is built by walking the list that
contains the root task. If your workspace places subtasks in a different list
from their parent, those will not appear, and the server falls back to the
direct children reported by the task endpoint. Open an issue if you hit this
and it matters.

**Argument spellings are forgiving.** The native tools accept `task_id`,
`taskid`, a bare `id` or `task` wherever the schema says `taskId` (and
`list_id`, `list` or a bare `id` for `get_list_statuses`), and the same folding applies to every other argument (`maxDepth` for
`max_depth`, `includeComments` for `include_comments`). Values are coerced to
the declared type, so `"true"`, `"15"` and `"status,due_date"` work where a
boolean, a number and an array are expected. Smaller models get these wrong
constantly, and the failures were silent rather than loud: an unread `taskId`
surfaced as "taskId is required", and `include_comments: "false"` is a non-empty
string, so it read as true. The alias used is logged to stderr. This leniency
covers the native tools only — the read-only policy gate is not folded or
coerced, so a mis-spelled `action` on a proxied tool is still refused rather
than guessed at.

**System events are currently unavailable.** `GET /v1/task/{id}/history` is what
the ClickUp web app calls, not part of the published API. As of December 2026
it answers a personal token with 400 `JWT_008`. That is not fatal:
`get_task_activity` returns the comments plus a line saying the events are
missing. It still tries the endpoint on every call, so the events return by
themselves if ClickUp allows them again. It pages up to ten pages of history and
ten of comments, spaced by `REQUEST_SPACING`.

**`search_tasks` descriptions.** The upstream description ("Works 3 ways")
leads smaller models to put a plain id like `86capt3b` into `customTaskId`,
which is only for prefixed ids like `DEV-123`. Such a call falls through to the
workspace-search branch and fails with "At least one filter parameter is
required", an error that names the wrong problem, after which the model tends
to invent filters instead of fixing the field. This server replaces that
description with the single rule the model actually needs.

**Running inside Docker with a bind-mounted home.** If your agent launches MCP
servers with `HOME` pointing at a bind mount, `npx` rebuilds its package cache
across that mount on every connect, which can take minutes and time out. Install
globally inside the image instead and point `command:` at the binary.

**Every tool is annotated read-only.** They all declare `readOnlyHint: true`,
`destructiveHint: false`, `idempotentHint: true` and `openWorldHint: true`, so a
host can decide what to warn about before it calls anything, and directories
that require the four hints (OpenAI's among them) accept the set. On this
server they are all the same claim, because a tool that could make any other
claim is not exposed at all — that is the annotation this build exists to be
able to make honestly.

## Development

There is nothing to build. The tests run on the standard library alone:

```bash
npm test
```

`test/format.test.mjs` and `test/tools.test.mjs` cover the tree assembly, the
activity rendering, the task card and custom-field resolution, the argument
normalisation, and the read-only policy as
plain functions — every write tool and every write action, checked by name.
`test/server.test.mjs` spawns the server the way a host does and drives it over
stdio: the handshake, the tool list, the pruned schemas, the refusals, the
guard on the entry override, and the fact that `ENABLED_TOOLS` cannot put a
write tool back. `test/extra.test.mjs` covers the smaller reads, and
`test/leak.test.mjs` that the token never reaches the output. None of them touch
the network or need a ClickUp workspace.

## Troubleshooting

Check that the server starts and lists its tools:

```bash
CLICKUP_API_KEY=pk_... CLICKUP_TEAM_ID=... npx -y github:breckenreed/clickup-mcp-read --help
```

`Missing required environment` means the variables did not reach the process:
most clients require them in the server's own `env` block, not your shell.

A 401 from any tool means the token is wrong or was revoked, unless it carries
`OAUTH_027`, which means the id belongs to another workspace or is not a task. A 429 means you
are hitting the rate limit, so raise `REQUEST_SPACING`.

## License

MIT, like the upstream server it wraps. `@twofeetup/clickup-mcp` is the
MIT-licensed community continuation of the pre-paid tree of
`@taazkareem/clickup-mcp-server`.
