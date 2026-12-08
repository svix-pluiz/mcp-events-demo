// Functions for the Svix deliveries to the stream callbacks.
import { randomBytes } from "node:crypto";
import { Webhook } from "svix";

/** Makes a new `whsec_` secret for a Svix subscription. */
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
