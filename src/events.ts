import { z } from "zod";

// The events the MCP server offers. Each is a Svix event type; the
// subscription arguments become Svix channels, so Svix only delivers matching
// messages to a subscription's endpoint.

type JsonSchema = Record<string, unknown>;

export interface EventDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  payloadSchema: JsonSchema;
}

/** Arguments every event takes: a repo, optionally narrowed to one PR. */
const repoArguments: JsonSchema = {
  type: "object",
  properties: {
    repo: {
      type: "string",
      // No `pattern`: some clients (opencode) can't check schemas with one.
      // `validateArguments` checks the format instead.
      description: "Repository full name, `owner/name`, e.g. `acme/widgets`.",
    },
    pull_number: {
      type: "integer",
      minimum: 1,
      description: "Only events for this pull request. Omit for every pull request in the repo.",
    },
  },
  required: ["repo"],
  additionalProperties: false,
};

const repository = {
  type: "object",
  properties: { full_name: { type: "string" }, html_url: { type: "string" } },
};
const pullRequest = {
  type: "object",
  properties: {
    number: { type: "integer" },
    title: { type: "string" },
    html_url: { type: "string" },
    head: { type: "object", properties: { ref: { type: "string" }, sha: { type: "string" } } },
  },
};
const user = { type: "object", properties: { login: { type: "string" } } };

export const EVENTS: EventDefinition[] = [
  {
    name: "github.check_run.completed",
    description:
      "A CI check run on a pull request finished. `check_run.conclusion` says whether it passed; failures carry the failing output in `check_run.output`.",
    inputSchema: repoArguments,
    payloadSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["completed"] },
        check_run: {
          type: "object",
          properties: {
            id: { type: "integer" },
            name: { type: "string" },
            head_sha: { type: "string" },
            status: { type: "string", enum: ["completed"] },
            conclusion: { type: "string", enum: ["success", "failure", "cancelled", "timed_out"] },
            html_url: { type: "string" },
            output: {
              type: "object",
              properties: {
                title: { type: "string" },
                summary: { type: "string" },
                text: { type: "string" },
              },
            },
          },
        },
        pull_request: pullRequest,
        repository,
      },
    },
  },
  {
    name: "github.pull_request_review.submitted",
    description:
      "Someone submitted a review on a pull request: approved it, requested changes, or left a comment.",
    inputSchema: repoArguments,
    payloadSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["submitted"] },
        review: {
          type: "object",
          properties: {
            id: { type: "integer" },
            user,
            state: { type: "string", enum: ["approved", "changes_requested", "commented"] },
            body: { type: "string" },
            html_url: { type: "string" },
            submitted_at: { type: "string" },
          },
        },
        pull_request: pullRequest,
        repository,
      },
    },
  },
  {
    name: "github.pull_request_review_comment.created",
    description: "Someone left an inline review comment on a line of a pull request's diff.",
    inputSchema: repoArguments,
    payloadSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["created"] },
        comment: {
          type: "object",
          properties: {
            id: { type: "integer" },
            user,
            path: { type: "string" },
            line: { type: "integer" },
            diff_hunk: { type: "string" },
            body: { type: "string" },
            html_url: { type: "string" },
          },
        },
        pull_request: pullRequest,
        repository,
      },
    },
  },
  {
    name: "github.issue_comment.created",
    description: "Someone commented on a pull request's conversation.",
    inputSchema: repoArguments,
    payloadSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["created"] },
        comment: {
          type: "object",
          properties: {
            id: { type: "integer" },
            user,
            body: { type: "string" },
            html_url: { type: "string" },
          },
        },
        issue: pullRequest,
        repository,
      },
    },
  },
];

export function findEvent(name: string): EventDefinition | undefined {
  return EVENTS.find((e) => e.name === name);
}

// Svix channels allow `[a-zA-Z0-9\-_.:+]`, so `/` and `#` become `:`.
export const repoChannel = (repo: string) => `repo:${repo.replace("/", ":")}`;
export const pullChannel = (repo: string, number: number) => `${repoChannel(repo)}:pr:${number}`;

/**
 * What `repoArguments` describes, for checking subscriptions. Kept apart from
 * the JSON Schema, which can't carry the `repo` pattern (see `repoArguments`).
 */
export const EventArguments = z.strictObject({
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be a repository full name like `acme/widgets`"),
  pull_number: z.int().min(1).optional(),
});
export type EventArguments = z.infer<typeof EventArguments>;

/** The channel a subscription with these (valid) arguments listens on. */
export function subscriptionChannel(args: EventArguments): string {
  return args.pull_number === undefined ? repoChannel(args.repo) : pullChannel(args.repo, args.pull_number);
}
