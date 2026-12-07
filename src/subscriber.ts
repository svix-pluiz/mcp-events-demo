// An MCP client with MCP Events support, as ChatGPT. It subscribes through
// the MCP server and receives the signed webhooks from Svix on its callback
// URL. For each event, it calls the server tools, as an agent does.
//
//   npm run subscriber -- --repo acme/widgets [--pr 42] [--events all|name,...] [--ttl-ms 120000]
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { config } from "./config.ts";
import { newSecret, verifyWebhook } from "./webhook.ts";

const { values: opts } = parseArgs({
  options: {
    repo: { type: "string", default: "acme/widgets" },
    pr: { type: "string" },
    events: { type: "string", default: "all" },
    "ttl-ms": { type: "string" },
    "no-context": { type: "boolean", default: false },
  },
});

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};

// ---- MCP client ----------------------------------------------------------

// Uses the default 2025 handshake, as ChatGPT does. opencode uses 2026-07-28.
const client = new Client({ name: "mcp-events-demo-subscriber", version: "0.1.0" });
const Result = z.looseObject({});

/** Sends a request for an MCP Events method. The SDK has no typed function for these methods. */
function request(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return client.request({ method, params }, Result);
}

async function callTool(name: string, args: Record<string, unknown>) {
  console.log(c.dim(`    ↳ tools/call ${name} ${JSON.stringify(args)}`));
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  return result.structuredContent as any;
}

const secret = newSecret();

// ---- Event handlers ------------------------------------------------------

const seen = new Set<string>();

async function react(event: { eventId: string; name: string; timestamp: string; data: any }) {
  const { name, data } = event;
  const pr = data.pull_request ?? data.issue;
  const where = `${data.repository?.full_name}#${pr?.number}`;
  const time = c.dim(new Date(event.timestamp).toLocaleTimeString());

  switch (name) {
    case "github.check_run.completed": {
      const run = data.check_run;
      const color = run.conclusion === "success" ? c.green : run.conclusion === "failure" ? c.red : c.yellow;
      console.log(`${time} ${c.bold(where)} CI ${c.bold(run.name)} ${color(run.conclusion)} ${c.dim(run.head_sha.slice(0, 7))}`);
      if (run.conclusion === "failure" && !opts["no-context"]) {
        const logs = await callTool("get_check_run_logs", { repo: data.repository.full_name, check_run_id: run.id });
        console.log(`    ${c.red(logs.output.title)}`);
        for (const line of String(logs.output.text).split("\n")) console.log(c.dim(`    │ ${line}`));
      }
      break;
    }
    case "github.pull_request_review.submitted": {
      const r = data.review;
      const color = r.state === "approved" ? c.green : r.state === "changes_requested" ? c.red : c.cyan;
      console.log(`${time} ${c.bold(where)} review by ${c.bold(r.user.login)}: ${color(r.state)}`);
      if (r.body) console.log(`    “${r.body}”`);
      if (r.state === "changes_requested" && !opts["no-context"]) {
        const full = await callTool("get_pull_request", { repo: data.repository.full_name, pull_number: pr.number });
        for (const comment of full.review_comments) {
          console.log(c.dim(`    │ ${comment.path}:${comment.line} — ${comment.body}`));
        }
      }
      break;
    }
    case "github.pull_request_review_comment.created": {
      const cm = data.comment;
      console.log(`${time} ${c.bold(where)} ${c.bold(cm.user.login)} on ${c.cyan(`${cm.path}:${cm.line}`)}`);
      console.log(`    “${cm.body}”`);
      break;
    }
    case "github.issue_comment.created":
      console.log(`${time} ${c.bold(where)} ${c.bold(data.comment.user.login)} commented`);
      console.log(`    “${data.comment.body}”`);
      break;
    default:
      console.log(`${time} ${name}`, JSON.stringify(data));
  }
}

// ---- Callback server -----------------------------------------------------

const callback = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString("utf8");

  const problem = verifyWebhook(secret, req.headers, body);
  if (problem) {
    console.log(c.red(`✗ rejected delivery: ${problem}`));
    res.writeHead(401).end();
    return;
  }
  const payload = JSON.parse(body);
  const subscription = req.headers["x-mcp-subscription-id"];

  if (payload.type === "verification") {
    console.log(c.dim(`✓ answered verification challenge for ${subscription}`));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ challenge: payload.challenge }));
    return;
  }

  // Send the response first. Svix retries a delivery until it gets a 2xx.
  res.writeHead(204).end();
  if (seen.has(payload.eventId)) {
    console.log(c.dim(`(duplicate ${payload.eventId}, ignored)`));
    return;
  }
  seen.add(payload.eventId);
  react(payload).catch((e) => console.error(c.red(`failed to handle ${payload.name}: ${e.message}`)));
});

// ---- Subscriptions -------------------------------------------------------

const args: Record<string, unknown> = { repo: opts.repo };
if (opts.pr) args.pull_number = Number(opts.pr);
const ttl = opts["ttl-ms"] === undefined ? {} : { ttlMs: opts["ttl-ms"] === "null" ? null : Number(opts["ttl-ms"]) };
const delivery = { mode: "webhook", url: config.callbackUrl };
const timers = new Map<string, NodeJS.Timeout>();

async function subscribe(name: string) {
  const out = await request("events/subscribe", {
    name,
    arguments: args,
    delivery: { ...delivery, secret },
    cursor: null,
    ...ttl,
  });
  const refresh = out.refreshBefore ? new Date(out.refreshBefore) : undefined;
  console.log(`${c.green("✓")} ${name} ${c.dim(`${out.id}, refresh before ${refresh?.toLocaleString() ?? "never"}`)}`);
  if (refresh) {
    // Refresh at 80% of the remaining lifetime.
    const delay = Math.max(5_000, (refresh.getTime() - Date.now()) * 0.8);
    timers.set(
      name,
      setTimeout(() => {
        console.log(c.dim(`↻ refreshing ${name}`));
        subscribe(name).catch((e) => console.error(c.red(`refresh of ${name} failed: ${e.message}`)));
      }, Math.min(delay, 2 ** 31 - 1)),
    );
  }
}

async function unsubscribeAll(names: string[]) {
  for (const t of timers.values()) clearTimeout(t);
  for (const name of names) {
    await request("events/unsubscribe", { name, arguments: args, delivery }).catch((e) =>
      console.error(c.red(`unsubscribe ${name}: ${e.message}`)),
    );
  }
}

// ---- Main ----------------------------------------------------------------

await new Promise<void>((resolve) => {
  callback.once("error", (e: NodeJS.ErrnoException) => {
    console.error(c.red(`Can't listen on :${config.callbackPort} (${e.code}). Set CALLBACK_PORT and CALLBACK_URL to a free port.`));
    process.exit(1);
  });
  callback.listen(config.callbackPort, resolve);
});
console.log(c.dim(`Callback listening on :${config.callbackPort}, advertised as ${config.callbackUrl}`));

await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpServerUrl)));
const info = client.getServerVersion();
console.log(`Connected to ${c.bold(info?.title ?? info?.name ?? "?")} ${c.dim(`(protocol ${client.getNegotiatedProtocolVersion()})`)}`);
// The server declares the extension and OpenAI's top-level `events`. The SDK
// keeps only the capabilities that it knows. Thus check the extension.
const capabilities = client.getServerCapabilities() as
  | { events?: unknown; extensions?: Record<string, unknown> }
  | undefined;
if (!capabilities?.extensions?.["io.modelcontextprotocol/events"] && !capabilities?.events) {
  console.error(c.red("The server doesn't advertise the `events` capability."));
  process.exit(1);
}

const { events } = await request("events/list");
const wanted: string[] =
  opts.events === "all" ? events.map((e: { name: string }) => e.name) : opts.events.split(",").map((s) => s.trim());

console.log(`\nSubscribing to ${wanted.length} event(s) with arguments ${c.cyan(JSON.stringify(args))}:`);
const subscribed: string[] = [];
for (const name of wanted) {
  try {
    await subscribe(name);
    subscribed.push(name);
  } catch (e) {
    const err = e as { message: string; data?: unknown };
    console.error(`${c.red("✗")} ${name}: ${err.message} ${err.data ? c.dim(JSON.stringify(err.data)) : ""}`);
  }
}
if (subscribed.length === 0) process.exit(1);
console.log(`\nWaiting for events. Trigger some at http://127.0.0.1:${config.port}/  (Ctrl-C unsubscribes)\n`);

let stopping = false;
process.on("SIGINT", async () => {
  if (stopping) process.exit(1);
  stopping = true;
  console.log(c.dim("\nUnsubscribing…"));
  await unsubscribeAll(subscribed);
  callback.close();
  process.exit(0);
});
