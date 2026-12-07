// The Svix client. `endpoint.mcpEvents` needs svix 2.10 or later.
import { ApiException, Svix } from "svix";
import { config } from "./config.ts";

export const svix = new Svix(config.svixAuthToken, { serverUrl: config.svixServerUrl });

/** The Svix application (by UID) for all subscriptions and messages. */
export const appId = config.svixAppUid;

/** Gets the `code` (for example, `challenge_failed`) and a clear message from a Svix API error. */
export function describeSvixError(e: unknown): { status?: number; code?: string; message: string; body?: unknown } {
  if (!(e instanceof ApiException)) {
    return { message: (e as Error).message };
  }
  const body = e.body as { code?: string; detail?: unknown } | undefined;
  const detail = typeof body?.detail === "string" ? body.detail : JSON.stringify(body?.detail ?? body);
  return { status: e.code, code: body?.code, message: `Svix responded with ${e.code}: ${detail}`, body };
}
