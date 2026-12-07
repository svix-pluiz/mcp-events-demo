function env(name: string, fallback?: string): string {
  const value = process.env[name] || fallback;
  if (value === undefined) {
    console.error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
  return value;
}

export const config = {
  get svixServerUrl() {
    return env("SVIX_SERVER_URL", "http://127.0.0.1:8071").replace(/\/$/, "");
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
  /** Where Svix reaches this server, for the callbacks behind `events/stream`. */
  get publicBaseUrl() {
    return env("PUBLIC_BASE_URL", `http://127.0.0.1:${this.port}`).replace(/\/$/, "");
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
