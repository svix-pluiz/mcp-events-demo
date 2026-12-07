// Functions that MCP Events subscribers use to receive Svix deliveries.
import { randomBytes } from "node:crypto";
import { Webhook } from "svix";

/** Makes a new `whsec_` secret. MCP Events subscribers send it in `delivery.secret`. */
export function newSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

/**
 * Checks the Standard Webhooks signature of a delivery. Returns the problem,
 * or `undefined` if the signature is valid.
 */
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
