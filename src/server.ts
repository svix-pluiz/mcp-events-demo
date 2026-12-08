// One process serves the fake GitHub App (the page at `/`, the API at
// `/api/*`) and the MCP server (`/mcp`). Thus the MCP tools read the state
// that the page changes.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { config } from "./config.ts";
import * as github from "./github.ts";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { handleStreamDelivery, mcpHandler, removeStaleStreamSubscriptions } from "./mcp.ts";
import { appId, svix } from "./svix.ts";

/** Serves both MCP protocol versions (2025 and 2026-07-28). */
const mcp = toNodeHandler(mcpHandler);

const UI = readFileSync(new URL("./ui.html", import.meta.url), "utf8");

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

type Action =
  | { action: "check_run"; conclusion: github.CheckRun["conclusion"] }
  | { action: "review"; reviewer?: string; state: github.Review["state"]; body?: string }
  | { action: "review_comment"; reviewer?: string; path: string; line: number; body: string }
  | { action: "comment"; reviewer?: string; body: string };

function runAction(a: Action) {
  const reviewer = ("reviewer" in a && a.reviewer) || "senior-reviewer";
  switch (a.action) {
    case "check_run":
      return github.completeCheckRun(a.conclusion);
    case "review":
      return github.submitReview(reviewer, a.state, a.body ?? "");
    case "review_comment":
      return github.addReviewComment(reviewer, a.path, Number(a.line) || 1, a.body);
    case "comment":
      return github.addIssueComment(reviewer, a.body);
    default:
      throw new Error(`Unknown action ${(a as { action: string }).action}`);
  }
}

async function subscriptions() {
  const { data } = await svix.endpoint.list(appId, { limit: 250 });
  return data
    .filter((e) => e.metadata?._svix_chatgpt_mcp_events === "true")
    .map((e) => ({
      id: e.uid,
      url: e.url,
      event: e.metadata.mcpEventName,
      arguments: e.metadata.mcpEventArguments,
      channels: e.channels,
      disabled: e.disabled,
      expiry: e.expiry ?? null,
    }));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (url.pathname === "/mcp") {
      console.log(`[mcp] ${req.method}`);
      return await mcp(req, res);
    }
    if (req.method === "POST" && url.pathname === "/svix/streams") {
      const out = handleStreamDelivery(req.headers, await readBody(req));
      const body = out.body === undefined ? "" : JSON.stringify(out.body);
      res.writeHead(out.status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      return res.end(body);
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(UI);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      return json(res, 200, { pull: github.pull, events: github.eventLog });
    }
    if (req.method === "GET" && url.pathname === "/api/subscriptions") {
      return json(res, 200, { subscriptions: await subscriptions() });
    }
    if (req.method === "POST" && url.pathname === "/api/actions") {
      const result = await runAction(JSON.parse(await readBody(req)));
      return json(res, 200, result);
    }
    json(res, 404, { error: "Not found" });
  } catch (e) {
    console.error(`[http] ${req.method} ${url.pathname}:`, (e as Error).message);
    json(res, 500, { error: (e as Error).message });
  }
});

// Do this before the server listens. Then it cannot delete the new streams of clients that connect again.
await removeStaleStreamSubscriptions().catch((e) => console.error(`[stream] cleanup failed: ${e.message}`));

server.listen(config.port, () => {
  console.log(`Fake GitHub App: http://127.0.0.1:${config.port}/`);
  console.log(`MCP server:      http://127.0.0.1:${config.port}/mcp`);
  console.log(`Svix:            ${config.svixServerUrl ?? "Svix Cloud"} (app ${config.svixAppUid})`);
  console.log(`Stream callback: ${config.streamCallbackUrl}`);
  const { hostname } = new URL(config.streamCallbackUrl);
  if (!config.svixServerUrl && ["127.0.0.1", "localhost", "[::1]"].includes(hostname)) {
    console.warn(
      "Warning: Svix Cloud can't reach a local stream callback. Run `npx svix-cli listen " +
        `http://127.0.0.1:${config.port}/svix/streams\` and set STREAM_CALLBACK_URL to the URL it prints.`,
    );
  }
});
