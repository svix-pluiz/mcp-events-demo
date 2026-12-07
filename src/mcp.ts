// The MCP server, on the official SDK. `createMcpHandler` serves both protocol
// eras from one factory: 2026-07-28 clients (like opencode) and 2025-era ones
// (like the webhook subscriber), statelessly.
//
// Besides the tools, it implements MCP Events, with Svix doing the delivery:
//
// - `events/subscribe` / `events/unsubscribe` (webhook delivery, as in
//   OpenAI's MCP Events): forwarded to Svix's MCP Events API, which challenges
//   the callback, stores the subscription as an endpoint, then signs,
//   delivers and retries events.
// - `events/stream` (push delivery, the `io.modelcontextprotocol/events`
//   extension): the request stays open, and the server subscribes itself
//   through the same Svix API with a callback on this server
//   (`/svix/streams/{id}`), forwarding what Svix delivers into the stream.
import { randomUUID } from "node:crypto";
import { createMcpHandler, McpServer, ProtocolError, type ServerContext } from "@modelcontextprotocol/server";
import { EndpointChallengeMode, McpEventsDeliveryMode } from "svix";
import { z } from "zod";
import { config } from "./config.ts";
import { EventArguments, EVENTS, findEvent, subscriptionChannel } from "./events.ts";
import { findCheckRun, getPull, pull } from "./github.ts";
import { appId, describeSvixError, svix } from "./svix.ts";
import { newSecret, verifyWebhook } from "./webhook.ts";

const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId";
/** How often an idle stream gets a heartbeat. Clients give up after a few missed ones. */
const HEARTBEAT_MS = 25_000;
/** The Svix subscription behind a stream lives this long, and is refreshed halfway through. */
const STREAM_TTL_MS = 60 * 60 * 1000;

// JSON-RPC and MCP Events error codes.
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
/** `CallbackEndpointError`, as in OpenAI's MCP Events docs. */
const CALLBACK_ENDPOINT_ERROR = -32015;
/** `NotFound`: an unknown event type. */
const NOT_FOUND = -32023;

// ---- Tools ---------------------------------------------------------------

const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  structuredContent: value as Record<string, unknown>,
});
const toolError = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

function registerTools(mcp: McpServer) {
  mcp.registerTool(
    "list_pull_requests",
    {
      description: "List open pull requests, with their latest CI result and reviews.",
      inputSchema: z.object({ repo: z.string().optional().describe("e.g. `acme/widgets`") }),
      annotations: { readOnlyHint: true },
    },
    ({ repo }) =>
      json({
        pull_requests: (repo === undefined || repo === pull.repo ? [pull] : []).map((p) => ({
          repo: p.repo,
          number: p.number,
          title: p.title,
          author: p.author,
          head: p.head,
          latest_check: p.checks.at(-1) && { name: p.checks.at(-1)!.name, conclusion: p.checks.at(-1)!.conclusion },
          reviews: p.reviews.map((r) => ({ user: r.user.login, state: r.state })),
        })),
      }),
  );

  mcp.registerTool(
    "get_pull_request",
    {
      description:
        "Get a pull request with its CI check runs, reviews, inline review comments and conversation comments.",
      inputSchema: z.object({ repo: z.string(), pull_number: z.int() }),
      annotations: { readOnlyHint: true },
    },
    ({ repo, pull_number }) => {
      const pr = getPull(repo, pull_number);
      return pr ? json(pr) : toolError(`No pull request ${repo}#${pull_number}`);
    },
  );

  mcp.registerTool(
    "get_check_run_logs",
    {
      description: "Get the full output of a CI check run, e.g. to see why it failed.",
      inputSchema: z.object({ repo: z.string(), check_run_id: z.int() }),
      annotations: { readOnlyHint: true },
    },
    ({ repo, check_run_id }) => {
      const check = findCheckRun(repo, check_run_id);
      return check ? json({ pull_number: pull.number, ...check }) : toolError(`No check run ${check_run_id} in ${repo}`);
    },
  );
}

// ---- MCP Events ----------------------------------------------------------

/** The event and its arguments, checked. */
function eventTarget(name: string, args: unknown) {
  if (!findEvent(name)) {
    throw new ProtocolError(NOT_FOUND, `Unknown event \`${name}\``);
  }
  const parsed = EventArguments.safeParse(args ?? {});
  if (!parsed.success) {
    throw new ProtocolError(INVALID_PARAMS, `Invalid arguments: ${z.prettifyError(parsed.error)}`);
  }
  return { name, args: parsed.data };
}

function svixError(e: unknown): ProtocolError {
  const { status, code, message, body } = describeSvixError(e);
  // Svix uses the same `reason`s as MCP Events' CallbackEndpointError.
  if (code && ["timeout", "connection_failed", "bad_status", "challenge_failed"].includes(code)) {
    return new ProtocolError(CALLBACK_ENDPOINT_ERROR, message, { reason: code });
  }
  if (status === 400 || status === 422) {
    return new ProtocolError(INVALID_PARAMS, message, body);
  }
  return new ProtocolError(INTERNAL_ERROR, message);
}

function svixSubscribe(
  name: string,
  args: EventArguments,
  delivery: { url: string; secret: string },
  ttlMs?: number | null,
) {
  return svix.endpoint.mcpEvents
    .subscribe(appId, {
      name,
      arguments: args,
      delivery: { mode: McpEventsDeliveryMode.Webhook, ...delivery },
      ...(ttlMs === undefined ? {} : { ttlMs }),
      // ChatGPT (and this server's stream callbacks) echo the challenge.
      challengeMode: EndpointChallengeMode.Echo,
      channels: [subscriptionChannel(args)],
    })
    .catch((e) => {
      throw svixError(e);
    });
}

function svixUnsubscribe(name: string, args: EventArguments, url: string) {
  return svix.endpoint.mcpEvents
    .unsubscribe(appId, { name, arguments: args, delivery: { mode: McpEventsDeliveryMode.Webhook, url } })
    .catch((e) => {
      throw svixError(e);
    });
}

const Delivery = z.looseObject({ mode: z.literal("webhook"), url: z.string() });
const SubscribeParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: Delivery.extend({ secret: z.string().startsWith("whsec_") }),
  // Absent: Svix's default (7 days). `null`: never expires.
  ttlMs: z.number().nullable().optional(),
});
const UnsubscribeParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: Delivery,
});
const StreamParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().optional(),
});

async function subscribe(params: z.infer<typeof SubscribeParams>) {
  const { name, args } = eventTarget(params.name, params.arguments);
  const { url, secret } = params.delivery;
  const out = await svixSubscribe(name, args, { url, secret }, params.ttlMs);
  // No replay: `cursor` is ignored, and the result's is always null.
  return {
    id: out.id,
    refreshBefore: out.refreshBefore?.toISOString() ?? null,
    cursor: null,
    truncated: false,
  };
}

async function unsubscribe(params: z.infer<typeof UnsubscribeParams>) {
  const { name, args } = eventTarget(params.name, params.arguments);
  await svixUnsubscribe(name, args, params.delivery.url);
  return {};
}

// ---- Push streams --------------------------------------------------------

interface Stream {
  name: string;
  secret: string;
  notify: (method: string, params: Record<string, unknown>) => Promise<void>;
}

/** Open `events/stream` requests, by the ID in their callback URL. */
const streams = new Map<string, Stream>();

async function stream(params: z.infer<typeof StreamParams>, ctx: ServerContext) {
  const { name, args } = eventTarget(params.name, params.arguments);
  const meta = { [SUBSCRIPTION_ID_META]: ctx.mcpReq.id };
  const id = randomUUID();
  const url = `${config.publicBaseUrl}/svix/streams/${id}`;
  const s: Stream = {
    name,
    secret: newSecret(),
    notify: (method, p) => ctx.mcpReq.notify({ method, params: { ...p, _meta: meta } } as never),
  };
  const label = `${name} ${JSON.stringify(args)}`;

  // Registered first: Svix challenges the callback before `subscribe` returns.
  streams.set(id, s);
  try {
    await svixSubscribe(name, args, { url, secret: s.secret }, STREAM_TTL_MS);
  } catch (e) {
    streams.delete(id);
    throw e;
  }
  console.log(`[stream] opened ${label} (subscription ${String(ctx.mcpReq.id)})`);

  // No replay: a client resuming from a cursor is told its history is gone.
  await s.notify("notifications/events/active", {
    cursor: null,
    truncated: typeof params.cursor === "string",
    heartbeatMs: HEARTBEAT_MS,
  });
  const heartbeat = setInterval(() => {
    s.notify("notifications/events/heartbeat", { cursor: null }).catch(() => {});
  }, HEARTBEAT_MS);
  const refresh = setInterval(() => {
    svixSubscribe(name, args, { url, secret: s.secret }, STREAM_TTL_MS).catch((e) =>
      console.error(`[stream] refresh of ${label} failed: ${e.message}`),
    );
  }, STREAM_TTL_MS / 2);

  // Held open until the client goes away.
  const signal = ctx.mcpReq.signal;
  await new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

  clearInterval(heartbeat);
  clearInterval(refresh);
  streams.delete(id);
  await svixUnsubscribe(name, args, url).catch((e) =>
    console.error(`[stream] unsubscribe of ${label} failed: ${e.message}`),
  );
  console.log(`[stream] closed ${label}`);
  return {};
}

/**
 * Deletes the Svix subscriptions of streams from a previous run: no stream
 * survives a restart (clients reconnect and get new ones), but a killed server
 * can't unsubscribe.
 */
export async function removeStaleStreamSubscriptions() {
  const prefix = `${config.publicBaseUrl}/svix/streams/`;
  const { data } = await svix.endpoint.list(appId, { limit: 250 });
  const stale = data.filter((e) => e.url.startsWith(prefix) && !streams.has(e.url.slice(prefix.length)));
  await Promise.all(stale.map((e) => svix.endpoint.delete(appId, e.id)));
  if (stale.length > 0) console.log(`[stream] removed ${stale.length} stale stream subscription(s)`);
}

/** Svix's deliveries for open streams: answers the challenge, forwards events. */
export function handleStreamDelivery(
  id: string,
  headers: Record<string, string | string[] | undefined>,
  body: string,
): { status: number; body?: unknown } {
  const s = streams.get(id);
  if (!s) {
    // Svix stops retrying an MCP Events subscription on 410.
    return { status: 410 };
  }
  const problem = verifyWebhook(s.secret, headers, body);
  if (problem) {
    console.error(`[stream] rejected a delivery for ${s.name}: ${problem}`);
    return { status: 401 };
  }
  const payload = JSON.parse(body);
  if (payload.type === "verification") {
    return { status: 200, body: { challenge: payload.challenge } };
  }
  const { eventId, name, timestamp, data } = payload;
  s.notify("notifications/events/event", { eventId, name, timestamp, data, cursor: null }).catch((e) =>
    console.error(`[stream] failed to push ${eventId}: ${e.message}`),
  );
  console.log(`[stream] pushed ${name} ${eventId}`);
  return { status: 204 };
}

// ---- Server --------------------------------------------------------------

function createServer() {
  const mcp = new McpServer(
    { name: "fake-github-app", title: "Fake GitHub App (MCP Events demo)", version: "0.1.0" },
    {
      capabilities: {
        // `events` is how OpenAI's MCP Events looks for support; the
        // extension is how 2026-07-28 clients do.
        events: {},
        extensions: { [EVENTS_EXTENSION]: {} },
      } as never,
      instructions:
        "A fake GitHub App. Subscribe to `github.*` events to hear about CI results and review feedback on pull requests, then use the tools to fetch details.",
    },
  );
  registerTools(mcp);

  const server = mcp.server;
  server.setRequestHandler("events/list", { params: z.looseObject({}) }, () => ({
    events: EVENTS.map((e) => ({ ...e, delivery: ["push", "webhook"] })),
  }));
  server.setRequestHandler("events/subscribe", { params: SubscribeParams }, subscribe);
  server.setRequestHandler("events/unsubscribe", { params: UnsubscribeParams }, unsubscribe);
  server.setRequestHandler("events/stream", { params: StreamParams }, stream);
  return mcp;
}

export const mcpHandler = createMcpHandler(createServer, {
  onerror: (e) => console.error(`[mcp] ${e.message}`),
});
