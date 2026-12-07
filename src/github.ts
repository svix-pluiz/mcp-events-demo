// A fake, partial GitHub App with one pull request, acme/widgets#42, and the
// feedback it can get: CI results and reviews. Each one is recorded and sent
// to Svix as a GitHub-shaped payload, wrapped in the MCP Events delivery
// envelope. State is in memory, so a restart starts the PR over.
import { randomUUID } from "node:crypto";
import { pullChannel, repoChannel } from "./events.ts";
import { appId, svix } from "./svix.ts";

const HTML = "https://github.example";

export interface CheckRun {
  id: number;
  name: string;
  head_sha: string;
  status: "completed";
  conclusion: "success" | "failure";
  html_url: string;
  output: { title: string; summary: string; text: string };
  completed_at: string;
}

export interface Review {
  id: number;
  user: { login: string };
  state: "approved" | "changes_requested" | "commented";
  body: string;
  html_url: string;
  submitted_at: string;
}

export interface ReviewComment {
  id: number;
  user: { login: string };
  path: string;
  line: number;
  diff_hunk: string;
  body: string;
  html_url: string;
  created_at: string;
}

export interface IssueComment {
  id: number;
  user: { login: string };
  body: string;
  html_url: string;
  created_at: string;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  body: string;
  author: string;
  base: string;
  head: { ref: string; sha: string };
  created_at: string;
  files: string[];
  checks: CheckRun[];
  reviews: Review[];
  review_comments: ReviewComment[];
  comments: IssueComment[];
}

export interface EmittedEvent {
  eventId: string;
  name: string;
  timestamp: string;
  channels: string[];
  summary: string;
  svixMessageId?: string;
  error?: string;
}

let nextId = 1000;
const id = () => nextId++;
const now = () => new Date().toISOString();

/** The one pull request. Its code is demo-repo/, which opencode works on. */
export const pull: PullRequest = {
  repo: "acme/widgets",
  number: 42,
  title: "Add retry budget to the HTTP client",
  body: "Caps how many times the HTTP client retries 5xx responses per minute, so an outage upstream doesn't turn into a retry storm.\n\n- `RetryBudget` in `src/http/retry.ts`\n- `HttpClient` spends from it before each retry",
  author: "octo-dev",
  base: "main",
  head: { ref: "retry-budget", sha: randomUUID().replaceAll("-", "").padEnd(40, "0").slice(0, 40) },
  created_at: now(),
  files: ["src/http/retry.ts", "src/http/client.ts", "test/http/retry.test.ts"],
  checks: [],
  reviews: [],
  review_comments: [],
  comments: [],
};

export const eventLog: EmittedEvent[] = [];

export function getPull(repo: string, number: number): PullRequest | undefined {
  return repo === pull.repo && number === pull.number ? pull : undefined;
}

export function findCheckRun(repo: string, checkRunId: number): CheckRun | undefined {
  return repo === pull.repo ? pull.checks.find((c) => c.id === checkRunId) : undefined;
}

const prUrl = `${HTML}/${pull.repo}/pull/${pull.number}`;
const prPayload = () => ({ number: pull.number, title: pull.title, html_url: prUrl, head: pull.head });
const repository = { full_name: pull.repo, html_url: `${HTML}/${pull.repo}` };

async function emit(name: string, data: unknown, summary: string) {
  const eventId = `evt_${randomUUID().replaceAll("-", "")}`;
  const timestamp = now();
  const channels = [repoChannel(pull.repo), pullChannel(pull.repo, pull.number)];
  const entry: EmittedEvent = { eventId, name, timestamp, channels, summary };
  eventLog.unshift(entry);
  try {
    // Svix delivers the payload as-is, so it is the MCP Events envelope.
    const msg = await svix.message.create(appId, {
      eventType: name,
      eventId,
      channels,
      payload: { eventId, name, timestamp, data, cursor: null },
    });
    entry.svixMessageId = msg.id;
  } catch (e) {
    entry.error = (e as Error).message;
    throw e;
  }
  return entry;
}

// ---- Actions -------------------------------------------------------------

/** What `npm test` prints for demo-repo/ as it is on the PR. */
const FAILURE = {
  title: "2 tests failed",
  summary: "1 passed, 2 failed in test/http/retry.test.ts",
  text: [
    "▶ retry budget",
    "  ✖ stops retrying once the budget is spent",
    "    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
    "      actual: 5,",
    "      expected: 3,",
    "        at TestContext.<anonymous> (test/http/retry.test.ts:15:12)",
    "  ✖ refills the budget after the window",
    "    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
    "      actual: 0,",
    "      expected: 2,",
    "        at TestContext.<anonymous> (test/http/retry.test.ts:23:12)",
    "  ✔ reports what's left",
    "ℹ tests 3  pass 1  fail 2",
  ].join("\n"),
};
const SUCCESS = { title: "All tests passed", summary: "3 passed in test/http/retry.test.ts", text: "ℹ tests 3  pass 3  fail 0" };

/** A run of the `test` check finished. */
export function completeCheckRun(conclusion: CheckRun["conclusion"]) {
  const checkId = id();
  const check: CheckRun = {
    id: checkId,
    name: "test",
    head_sha: pull.head.sha,
    status: "completed",
    conclusion,
    html_url: `${HTML}/${pull.repo}/actions/runs/${checkId}`,
    output: conclusion === "success" ? SUCCESS : FAILURE,
    completed_at: now(),
  };
  pull.checks.push(check);
  return emit(
    "github.check_run.completed",
    { action: "completed", check_run: check, pull_request: prPayload(), repository },
    `CI test → ${conclusion}`,
  );
}

export function submitReview(reviewer: string, state: Review["state"], body: string) {
  const reviewId = id();
  const review: Review = {
    id: reviewId,
    user: { login: reviewer },
    state,
    body,
    html_url: `${prUrl}#pullrequestreview-${reviewId}`,
    submitted_at: now(),
  };
  pull.reviews.push(review);
  return emit(
    "github.pull_request_review.submitted",
    { action: "submitted", review, pull_request: prPayload(), repository },
    `${reviewer} ${state.replace("_", " ")}`,
  );
}

export function addReviewComment(reviewer: string, path: string, line: number, body: string) {
  const commentId = id();
  const comment: ReviewComment = {
    id: commentId,
    user: { login: reviewer },
    path,
    line,
    diff_hunk: `@@ -${Math.max(1, line - 3)},6 +${Math.max(1, line - 3)},7 @@`,
    body,
    html_url: `${prUrl}#discussion_r${commentId}`,
    created_at: now(),
  };
  pull.review_comments.push(comment);
  return emit(
    "github.pull_request_review_comment.created",
    { action: "created", comment, pull_request: prPayload(), repository },
    `${reviewer} commented on ${path}:${line}`,
  );
}

export function addIssueComment(author: string, body: string) {
  const commentId = id();
  const comment: IssueComment = {
    id: commentId,
    user: { login: author },
    body,
    html_url: `${prUrl}#issuecomment-${commentId}`,
    created_at: now(),
  };
  pull.comments.push(comment);
  return emit(
    "github.issue_comment.created",
    { action: "created", comment, issue: prPayload(), repository },
    `${author} commented`,
  );
}
