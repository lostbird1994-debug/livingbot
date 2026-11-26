import assert from "node:assert/strict";
import test from "node:test";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error The isolated renderer runs as JavaScript.
import { buildContextPreview, parseSkillCatalog } from "./context-preview-renderer.mjs";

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
  assert.deepEqual(result.fixedContext.skillCatalog, []);
  assert.match(result.fixedContext.systemPrompt, /Product rules and private to-dos/);
  assert.deepEqual(JSON.parse(result.fixedContext.tools), tools);
  assert.equal(result.fixedContext.alwaysLoadedChars, result.fixedContext.systemPrompt.length);
  assert.equal(result.fixedContext.toolDefinitionsChars, JSON.stringify(tools).length);
  assert.equal(result.documents[0].excerpt, "AGENTS text");
});

test("skill catalog preserves the native XML renderer's complete entries and escaped text", async () => {
  const sdk = createRequire(import.meta.url).resolve("openclaw/plugin-sdk/agent-harness-runtime");
  const dist = dirname(dirname(sdk));
  const entry = (await readdir(dist)).find((name) => /^skill-contract-.*\.mjs$/.test(name))!;
  const native = await import(pathToFileURL(join(dist, entry)).href);
  const format = Object.values(native).find(
    (value) => typeof value === "function" && value.name === "formatSkillsForPromptCore",
  ) as (skills: unknown[]) => string;
  assert.equal(typeof format, "function");
  const description = `中文 & <skill> "quoted" 'apostrophe' &lt;\n${"完整描述".repeat(2000)}`;
  const expected = Array.from({ length: 300 }, (_, index) => ({
    name: index < 2 ? "same & <name>" : `skill-${index}`,
    description: index === 0 ? description : `Description ${index}`,
    location: `/synthetic/skills/${index} & "quoted"/SKILL.md`,
  }));
  const prompt = format(expected.map(({ location, ...skill }) => ({ ...skill, filePath: location })));
  assert.deepEqual(parseSkillCatalog(prompt), expected);
  const result = await buildContextPreview({
    config: { agents: { entries: { sample: { workspace: "/synthetic/sample" } } } },
    agentId: "sample", sessionKey: "agent:sample:explicit:livingbot-private",
    render: async () => ({
      systemPrompt: prompt, skillsPrompt: prompt, tools: [], bootstrapFiles: [], injectedFiles: [],
    }),
  });
  assert.deepEqual(result.fixedContext.skillCatalog, expected);
});

test("catalog parsing reads structured entries only and decodes entities once", () => {
  assert.deepEqual(parseSkillCatalog(), []);
  assert.deepEqual(parseSkillCatalog("Read skills from /synthetic/skills"), []);
  assert.deepEqual(parseSkillCatalog("<available_skills></available_skills>"), []);
  assert.deepEqual(parseSkillCatalog("<available_skills><skill><name>broken</skill></available_skills>"), []);
  assert.deepEqual(parseSkillCatalog(`<available_skills>
    <skill><name>same</name><location>/a/SKILL.md</location></skill>
    <skill><name>same</name><description>&amp;lt;&#x4e2d;&#25991;</description><location>/b/SKILL.md</location>
    <location_note>not a skill</location_note></skill>
    <note><skill><name>hidden</name><location>/c</location></skill></note>
    </available_skills>`), [
    { name: "same", description: "", location: "/a/SKILL.md" },
    { name: "same", description: "&lt;中文", location: "/b/SKILL.md" },
  ]);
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
