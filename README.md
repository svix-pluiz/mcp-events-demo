# MCP Events demo with Svix

This demo shows MCP Events with the Svix MCP Events API. A fake GitHub App
sends CI and review events for one pull request, `acme/widgets#42`. opencode
receives each event and starts an agent run. When CI fails, the agent fixes the
code and makes a commit.

## Requirements

- Node 23.6 or later.
- A Svix API key (`sk_…` or `testsk_…`).
- opencode 2.4 or later.

## Run the demo

1. Install the dependencies and copy the example configuration:
   ```bash
   npm install
   cp .env.example .env
   ```
2. In `.env`, set `SVIX_AUTH_TOKEN` to your Svix API key.
3. Create the Svix application and the event types. Do this step one time only:
   ```bash
   npm run setup
   ```
4. In a new terminal, start the relay. Svix Cloud sends events to your
   computer through this relay:
   ```bash
   npx svix-cli listen http://127.0.0.1:3000/svix/streams
   ```
5. Copy the URL that the relay shows (`https://play.svix.com/in/c_…/`). In
   `.env`, set `STREAM_CALLBACK_URL` to this URL.
6. In a new terminal, start the server:
   ```bash
   npm start
   ```
7. In a new terminal, create the opencode workspace and start opencode:
   ```bash
   npm run opencode:workspace
   cd .opencode-workspace/acme-widgets
   opencode
   ```
8. Send this prompt to opencode, and approve the permission requests:
   > When fake-github reports a failed CI check or a review requesting changes
   > on acme/widgets#42, fix it here, run `npm test`, and commit.
9. Make sure that the server log shows two `[stream] opened` lines.
10. Open http://127.0.0.1:3000/. In the **Simulate** panel, click **Fail**.
11. Wait until the agent makes a commit. To see the commit, run
    `git log --oneline` in the workspace.
12. Click **Pass**.

To send review feedback, click **Request changes**.

## Reset the demo

1. Stop the server and start it again. This resets the pull request.
2. Do steps 7 to 12 again. `npm run opencode:workspace` resets the code and
   deletes the old automations.

Do not stop the relay. A new relay shows a new URL. To keep the same URL, start
the relay with `--token c_…`.

## Troubleshooting

- **opencode shows `CallbackEndpointError`.** Svix cannot reach the relay. Make
  sure that the relay runs and that `STREAM_CALLBACK_URL` is correct. Then
  restart the server.
- **The server log shows no `[stream] opened` lines.** Make sure that the server
  runs. In the workspace, run `opencode mcp list`. The list must show
  `fake-github`.
- **opencode says that the code is "already fixed", but the tests fail.** The
  automations are from an old session. Reset the demo.

## Webhook subscriber

The subscriber is a second MCP client. It uses webhook delivery, as ChatGPT
does. To use it, do steps 1 to 6, then:

1. Start a second relay:
   ```bash
   npx svix-cli listen http://127.0.0.1:4000/callback
   ```
2. In `.env`, set `CALLBACK_URL` to the URL that this relay shows.
3. Start the subscriber:
   ```bash
   npm run subscriber -- --repo acme/widgets --pr 42
   ```

The subscriber shows each event. Ctrl-C deletes its subscriptions.
## Events

| Event                                        | Trigger                                                   |
| -------------------------------------------- | --------------------------------------------------------- |
| `github.check_run.completed`                 | **Fail** or **Pass**                                      |
| `github.pull_request_review.submitted`       | **Approve**, **Request changes** or **Comment**           |
| `github.pull_request_review_comment.created` | **Add line comment**                                      |
| `github.issue_comment.created`               | `POST /api/actions` with `{"action":"comment","body":"…"}` |

All events take `{ "repo": "acme/widgets", "pull_number"?: 42 }`. The server
makes a Svix channel from these arguments. Svix sends an event only to the
subscriptions for the same pull request or repository.

## Limits

- The server does not replay events. It ignores `cursor`.
- The server keeps the pull request in memory. A restart resets it.
- `/mcp` has no authentication. Use it only on your computer.
- opencode ignores event types with a `pattern` in their schema. Thus the
  server checks `repo` in its code.
- When Svix cannot reach a callback, the server returns `CallbackEndpointError`
  (`-32015`) with the Svix error code in `data.reason`.
