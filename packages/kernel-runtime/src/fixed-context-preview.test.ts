import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error The isolated renderer runs as JavaScript.
import { buildContextPreview } from "./context-preview-renderer.mjs";

test("preview separates always-loaded system prompt from tool candidates and per-request context", async () => {
  let received: Record<string, any> | undefined;
  const tools = [{ name: "read", description: "Read a file", parameters: { type: "object" } }];
  const result = await buildContextPreview({
    config: { agents: { entries: { sample: { workspace: "/synthetic/sample" } } } },
    agentId: "sample",
    sessionKey: "agent:sample:explicit:livingbot-private",
    render: async (input: Record<string, any>) => {
      received = input;
      return {
        systemPrompt: "Rules\nAGENTS text\n<skills>native catalog</skills>",
        skillsPrompt: "<skills>native catalog</skills>",
        tools,
        bootstrapFiles: [
          {
            name: "AGENTS.md",
            path: "/synthetic/sample/AGENTS.md",
            content: "AGENTS text",
            missing: false,
          },
        ],
        injectedFiles: [{ path: "/synthetic/sample/AGENTS.md", content: "AGENTS text" }],
      };
    },
    hookRunner: {
      hasHooks: () => true,
      runBeforePromptBuild: async (_event: unknown, context: { runId: string }) => {
        assert.equal(context.runId, "livingbot-context-preview");
        return {
          appendSystemContext: "Product rules and private to-dos",
          appendContext: "Runtime context",
        };
      },
    },
  });
  assert.equal(received?.ctx.ChatType, "direct");
  assert.equal(result.fixedContext.skillsPrompt, "<skills>native catalog</skills>");
  assert.match(result.fixedContext.systemPrompt, /Product rules and private to-dos/);
  assert.deepEqual(JSON.parse(result.fixedContext.tools), tools);
  assert.equal(result.fixedContext.alwaysLoadedChars, result.fixedContext.systemPrompt.length);
  assert.equal(result.fixedContext.toolDefinitionsChars, JSON.stringify(tools).length);
  assert.equal(result.documents[0].excerpt, "AGENTS text");
});

test("fixed preview rejects another agent's session and unknown workspaces before rendering", async () => {
  const render = () => {
    throw new Error("must not render");
  };
  const config = { agents: { entries: { sample: { workspace: "/synthetic/sample" } } } };
  await assert.rejects(
    buildContextPreview({
      config,
      agentId: "sample",
      sessionKey: "agent:other:explicit:livingbot-private",
      render,
    }),
    /private-chat/,
  );
  await assert.rejects(
    buildContextPreview({
      config,
      agentId: "unknown",
      sessionKey: "agent:unknown:explicit:livingbot-private",
      render,
    }),
    /workspace/,
  );
});
