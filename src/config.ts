function env(name: string, fallback?: string): string {
  const value = process.env[name] || fallback;
  if (value === undefined) {
    console.error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
  return value;
}

export const config = {
  /** For Svix Cloud, do not set this. The SDK gets the region from the token. */
  get svixServerUrl(): string | undefined {
    return process.env.SVIX_SERVER_URL?.replace(/\/$/, "") || undefined;
  },
  get svixAuthToken() {
    return env("SVIX_AUTH_TOKEN");
  },
  get svixAppUid() {
    return env("SVIX_APP_UID", "mcp-events-demo");
  },
  get port() {
    return Number(env("PORT", "3000"));
  },
  /**
   * The URL where Svix sends the events for `events/stream`. Use the URL from
   * `svix listen`. The relay sends the events to `/svix/streams` on this server.
   */
  get streamCallbackUrl() {
    return env("STREAM_CALLBACK_URL", `http://127.0.0.1:${this.port}/svix/streams`);
  },
  get mcpServerUrl() {
    return env("MCP_SERVER_URL", "http://127.0.0.1:3000/mcp");
  },
  get callbackPort() {
    return Number(env("CALLBACK_PORT", "4000"));
  },
  get callbackUrl() {
    return env("CALLBACK_URL", "http://127.0.0.1:4000/callback");
  },
};
