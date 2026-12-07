// Creates the Svix application and one event type for each MCP event.
import { config } from "./config.ts";
import { EVENTS } from "./events.ts";
import { appId, svix } from "./svix.ts";

const app = await svix.application.getOrCreate({ name: "MCP Events demo (fake GitHub App)", uid: appId });
console.log(`App ${app.uid} (${app.id}) on ${config.svixServerUrl ?? "Svix Cloud"}`);

for (const event of EVENTS) {
  await svix.eventType.upsert(event.name, {
    description: event.description,
    schemas: { "1": event.payloadSchema },
  });
  console.log(`Event type ${event.name}`);
}
console.log("Done.");
