import assert from "node:assert/strict";
import test from "node:test";
import { toVoiceTaskView } from "./qwen-audio-tasks.ts";

test("keeps a voice task waiting when the Gateway needs the user to continue", () => {
  const view = toVoiceTaskView(
    {
      id: "task-waiting",
      status: "running",
      objective: "Continue the requested workflow",
      inputRequest: {
        id: "input-login",
        status: "pending",
        mode: "url",
        prompt: "Sign in to the site, then tell me when you are back.",
        url: "https://example.invalid/login",
      },
    },
    "bot-1",
  );

  assert.equal(view.status, "waiting");
  assert.deepEqual(view.question, {
    id: "input-login",
    prompt: "Sign in to the site, then tell me when you are back.",
    url: "https://example.invalid/login",
  });
});

test("keeps a completed task's result visible in its view without claiming external success", () => {
  const view = toVoiceTaskView(
    {
      id: "task-result",
      status: "completed",
      objective: "Review pending items",
      result: "The review is complete; the site session expired before any submission.",
    },
    "bot-1",
  );

  assert.equal(view.status, "completed");
  assert.match(view.result ?? "", /session expired/);
});
