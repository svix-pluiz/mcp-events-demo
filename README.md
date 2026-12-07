# MCP Events demo (Svix wrapper)

![Demo Interface](./assets/interface.png)



A demo of [MCP Events](https://developers.openai.com/plugins/build/mcp-events)
built on Svix's MCP Events API (`POST /api/v1/app/{app_id}/mcp-events/subscribe`
and `/unsubscribe`). A **fake, partial GitHub App** lets you simulate CI results
and review feedback on one pull request, `acme/widgets#42`, and each one is delivered to subscribed
MCP clients as an event. With [opencode](#opencode-a-run-per-event), each event
starts an agent run that acts on it: a failed CI check gets fixed and
committed.

## Run it locally

### 1. Prerequisites

- **Node 23.6+**. It runs the TypeScript directly, with no build step.
- **A Svix server with the MCP Events API**, e.g. the private server from
  `svix-webhooks-private/server`, listening on `http://127.0.0.1:8071`.
- **An org API token** for that server (`testsk_…`).
- **"Enforce HTTPS" off** in that environment's settings. The callbacks are
  plain `http://127.0.0.1` URLs, and Svix rejects them otherwise.
- **[opencode](https://opencode.ai) 2.4+**, for the agent part.

### 2. Install and configure

```bash
npm install
cp .env.example .env
```

In `.env`, set `SVIX_AUTH_TOKEN` to your token. The defaults fit a local Svix
on `:8071` and this server on `:3000`.

### 3. Create the Svix app and event types (once)

```bash
npm run setup
```

This creates the `mcp-events-demo` application and the four `github.*` event
types. Running it again is safe.

### 4. Start the fake GitHub App and the MCP server

```bash
npm start
```

Leave it running. Then open http://127.0.0.1:3000/ to see `acme/widgets#42`
with no CI runs yet. A restart always starts the PR over.

### 5. Prepare opencode's checkout

In another terminal:

```bash
npm run opencode:workspace
```

This creates `.opencode-workspace/acme-widgets`: the PR's code, with two bugs,
as a git repo. It's registered with this server as the `fake-github` MCP
server, and any automations from an earlier run are deleted.

### 6. Ask opencode to watch the PR

```bash
cd .opencode-workspace/acme-widgets
opencode
```

Paste this into the chat (it's also in `scripts/watch-prompt.md`):

> When fake-github reports a failed CI check or a review requesting changes on
> acme/widgets#42, fix it here, run `npm test`, and commit.

When opencode asks, approve listing the MCP events and creating the watches.
The `npm start` terminal then logs two `[stream] opened …` lines, and the page's
**MCP Events subscriptions** panel lists them.


### 7. Fail CI, then pass it

1. On http://127.0.0.1:3000/, press **Fail** in the **Simulate** panel.
2. opencode gets the event, reads the logs with `get_check_run_logs`, fixes
   `src/http/retry.ts` and commits. Watch it in the session, or with
   `git log --oneline` in the checkout. It usually takes under a minute.
3. Press **Pass**. That's CI reporting on the fix, and the merge box turns
   green once a reviewer also approves.

You can also press **Request changes**, with a line comment, to have opencode
address review feedback.

### Starting over

Stop and rerun `npm start` to reset the PR, then repeat steps 5–7.
Re-running `opencode:workspace` is what resets the code and deletes the old
automations.

### Troubleshooting

- **`Endpoint URLs must use https`**: turn off "Enforce HTTPS" for the
  environment.
- **No `[stream] opened` lines**: check that `npm start` is running, then run
  `opencode mcp list` in the checkout, which should show `fake-github`. If
  you ran `opencode:workspace` while the server was down, run it again.
- **opencode says it's "already fixed"** but the tests fail: the automations
  are from an earlier session. Redo steps 5 and 6.
- **The subscriber says `EADDRINUSE`**: set `CALLBACK_PORT` and
  `CALLBACK_URL` to a free port. This only matters for the webhook subscriber
  below, not for opencode.

## How it works

Two delivery modes, both through Svix:

- **Webhook** (`events/subscribe`, OpenAI's MCP Events, 2025-era MCP): the
  client gives a callback URL and Svix delivers straight to it.
- **Push** (`events/stream`, the `io.modelcontextprotocol/events` extension,
  MCP 2026-07-28, what opencode uses): the client holds a request open. The MCP
  server subscribes itself through the same Svix API, with a callback on
  itself (`/svix/streams/{id}`), and forwards each delivery into the stream as
  a `notifications/events/event`.

```
 ┌──────────────────────┐  events/subscribe   ┌──────────────────────────┐  mcp-events/subscribe  ┌───────┐
 │ subscriber           │ ──────────────────▶ │ MCP server (/mcp)        │ ─────────────────────▶ │       │
 │ (ChatGPT stand-in)   │  tools/call         │ + fake GitHub App (UI)   │  POST /msg             │ Svix  │
 │                      │ ──────────────────▶ │                          │ ─────────────────────▶ │       │
 │ callback :4000  ◀────┼─────────────────────┼──────────────────────────┼─ signed webhooks ──────┤       │
 └──────────────────────┘                     └──────────────────────────┘                        └───────┘
```

- **`src/server.ts`**: one process serving the fake GitHub App UI at `/`, its
  API at `/api/*`, and the MCP server at `/mcp`.
- **`src/mcp.ts`**: the MCP server, on the official SDK
  (`@modelcontextprotocol/server`). `createMcpHandler` serves 2026-07-28
  clients and, statelessly, 2025-era ones from one factory. It has read-only
  tools (`list_pull_requests`, `get_pull_request`, `get_check_run_logs`) and
  the MCP Events methods: `events/list`; `events/subscribe` and
  `events/unsubscribe`, forwarded to Svix with `svix.endpoint.mcpEvents`; and
  `events/stream`, which sends `notifications/events/active`, then `event`s and
  `heartbeat`s, tied to the request by
  `_meta["io.modelcontextprotocol/subscriptionId"]`.
- **`src/github.ts`**: the fake GitHub App: one in-memory PR, `acme/widgets#42`,
  which starts with no CI runs or reviews (a restart starts it over), and the
  actions (the `test` check failing or passing, reviews, inline and
  conversation comments). Each
  action sends a GitHub-shaped payload to Svix, wrapped in the MCP Events
  envelope `{ eventId, name, timestamp, data, cursor }`.
- **`src/svix.ts`**: the Svix client (`svix` SDK from npm, 2.10+ for
  `endpoint.mcpEvents`).
- **`src/subscriber.ts`**: plays the MCP client, with the official client SDK
  on the 2025-era handshake, like ChatGPT. It subscribes, answers Svix's
  verification challenge, verifies every delivery's Standard Webhooks
  signature (`svix`'s `Webhook`), refreshes subscriptions before `refreshBefore`, and reacts to
  events the way an agent would (fetching CI logs on a failure, the inline
  comments on "changes requested"). Ctrl-C unsubscribes.

## Events

| Event                                        | When                                                |
| -------------------------------------------- | --------------------------------------------------- |
| `github.check_run.completed`                 | A CI check finished (`success`, `failure`, …)       |
| `github.pull_request_review.submitted`       | Approve / request changes / comment review          |
| `github.pull_request_review_comment.created` | Inline comment on a diff line                       |
| `github.issue_comment.created`               | Comment on the PR conversation (API only)           |

All take `{ "repo": "acme/widgets", "pull_number"?: 42 }`. The arguments become
a Svix **channel** on the subscription (`repo:acme:widgets` or
`repo:acme:widgets:pr:42`), and every message is sent with both channels, so
Svix only delivers a PR's events to subscriptions for that PR or its repo.

## Running the webhook subscriber

The subscriber is the ChatGPT stand-in, using webhook delivery instead of
opencode's push streams. After steps 1–4 of [Run it locally](#run-it-locally):

```bash
npm run subscriber -- --repo acme/widgets --pr 42
# options: --events all|name,name  --ttl-ms 120000 (or null)  --no-context
```

Open http://127.0.0.1:3000/, a GitHub-style page for the PR with a
**Simulate** panel: **Fail** or **Pass** the `test` check, submit a review, or
comment on a line. For example, press **Fail**, then **Pass**. The subscriber
prints each event, and the **MCP Events subscriptions** panel shows the Svix
endpoints behind them. A conversation comment has no button: send
`{"action":"comment","body":"…"}` to `POST /api/actions`.

### Callback reachability

Svix has to reach `CALLBACK_URL`, both for the verification challenge and for
deliveries:

- **Local Svix server**: use `http://127.0.0.1:4000/callback` (or any free
  port: set `CALLBACK_PORT` too).
  `development_private.env` whitelists `127.0.0.1/32`. Use `127.0.0.1`, not
  `localhost`, which may resolve to `::1`.
- **Hosted Svix**: expose port 4000 through a tunnel (e.g. `ngrok http 4000`)
  and set `CALLBACK_URL` to the public HTTPS URL plus `/callback`.

Push subscriptions need Svix to reach the MCP server itself, at
`PUBLIC_BASE_URL` (`http://127.0.0.1:3000` by default).

## opencode: a run per event

opencode (2.4+) supports MCP Events through **automations**: an automation with
an `event` trigger keeps an `events/stream` open in opencode's background
service and, for each event, sends its prompt (with the event attached) to a
session.

```bash
npm start                    # if it isn't running
npm run opencode:workspace   # .opencode-workspace/acme-widgets: PR #42's checkout + MCP config
npm run opencode:watch       # opencode creates the automations (see scripts/watch-prompt.md)
```

`opencode:workspace` copies `demo-repo/` (the PR's code, with the two bugs the
fake CI and review complain about) into a fresh git repo and registers the MCP
server as `fake-github` in its `opencode.json`. `opencode:watch` runs
`opencode run --auto` there with a prompt asking the agent to create two
automations on PR #42: one on `github.check_run.completed` (fix a failure and
commit) and one on `github.pull_request_review.submitted` (address requested
changes and commit). The agent has to create them with its own
`automation_create` tool, since opencode only lets a local session authorize an
MCP event watch.

Then press **Fail** in the page's **Simulate** panel:

1. The fake GitHub App sends the event to Svix.
2. Svix delivers it to the stream's callback (channel `repo:acme:widgets:pr:42`).
3. The MCP server pushes it into opencode's `events/stream`.
4. opencode prompts the session. The agent calls `get_check_run_logs`, fixes
   `src/http/retry.ts`, runs `npm test` and commits.

Once it has committed, press **Pass**: that's what CI would report for the fix.

Follow along in the session (`opencode` in the workspace, then pick the
"acme/widgets#42 on-call" session) and with `git log` in the workspace. The
server logs `[stream] opened/pushed/closed` lines, and the page's **MCP Events
subscriptions** panel shows one Svix endpoint per open stream.

To start over, run `npm run opencode:workspace` and then `npm run opencode:watch`.
The reset deletes the old automations along with the checkout. It has to:
the old session remembers fixing the code, and its agent trusts that memory over
the fresh checkout. To stop the runs, delete the automations with `/automation`
in the session, or run `opencode:workspace` again.

Two things opencode is strict about, which the server handles:

- It only uses events from servers on the 2026-07-28 protocol that advertise
  `capabilities.extensions["io.modelcontextprotocol/events"]` and list the
  event with `"push"` delivery.
- It skips event types whose schemas it can't turn into a validator. A
  `pattern` keyword is enough to get one skipped, so the input schema has none
  and the server checks `repo` itself.

### Pointing a real MCP client at it

`/mcp` is a regular Streamable HTTP MCP server, so any MCP client can use the
tools. Only clients that implement MCP Events (e.g. ChatGPT apps) will
subscribe to events, and those need a public HTTPS URL for the server (tunnel
port 3000). There is no auth on `/mcp`; it is a local demo.

## Notes and limits

- No replay: `cursor` is ignored, and responses always have `cursor: null` and
  `truncated: false`, like the Svix API.
- The `webhook-id` header is the Svix message ID. The payload's `eventId` is
  sent as the Svix message's `eventId` (idempotency key), and the subscriber
  dedupes on it.
- Svix's challenge failure codes (`timeout`, `connection_failed`, `bad_status`,
  `challenge_failed`) come back as the MCP Events `CallbackEndpointError`
  (`-32015`), with the code in `data.reason`. Other 4xx responses become
  `InvalidParams`.
- All GitHub App state is in memory and resets on restart. Subscriptions live
  in Svix and survive restarts; they expire after `ttlMs` (default 7 days).
  A push stream's Svix subscription lasts an hour and is refreshed while the
  stream is open. It is removed when the stream closes, and at startup the
  server deletes any left by a previous run (a killed server can't
  unsubscribe). A delivery for a stream that's gone gets a `410`, which stops
  Svix from retrying it.
- The server declares both OpenAI's top-level `events` capability and the
  `io.modelcontextprotocol/events` extension. The client SDK drops capability
  keys it doesn't know, so SDK clients only see the extension.
