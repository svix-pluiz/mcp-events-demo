// The Svix client (`endpoint.mcpEvents` needs svix 2.10+).
import { ApiException, Svix } from "svix";
import { config } from "./config.ts";

export const svix = new Svix(config.svixAuthToken, { serverUrl: config.svixServerUrl });

/** The Svix application (by UID) every subscription and message lives in. */
export const appId = config.svixAppUid;

/** A Svix API error's `code` (e.g. `challenge_failed`) and a readable message. */
export function describeSvixError(e: unknown): { status?: number; code?: string; message: string; body?: unknown } {
  if (!(e instanceof ApiException)) {
    return { message: (e as Error).message };
  }
  const body = e.body as { code?: string; detail?: unknown } | undefined;
  const detail = typeof body?.detail === "string" ? body.detail : JSON.stringify(body?.detail ?? body);
  return { status: e.code, code: body?.code, message: `Svix responded with ${e.code}: ${detail}`, body };
}
