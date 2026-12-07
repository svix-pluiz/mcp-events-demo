// What MCP Events subscribers need to receive Svix's deliveries.
import { randomBytes } from "node:crypto";
import { Webhook } from "svix";

/** A new `whsec_` secret, as MCP Events subscribers send in `delivery.secret`. */
export function newSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

/** Checks a delivery's Standard Webhooks signature. Returns the problem, or `undefined` if it's valid. */
export function verifyWebhook(
  secret: string,
  headers: Record<string, string | string[] | undefined>,
  body: string,
): string | undefined {
  try {
    new Webhook(secret).verify(body, headers as Record<string, string>);
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}
