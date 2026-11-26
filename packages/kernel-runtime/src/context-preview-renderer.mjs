import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Parse only the native catalog's element structure. Prose and escaped markup
// outside it never participate in skill discovery.
export function parseSkillCatalog(prompt = "") {
  const catalog = /<available_skills>([\s\S]*?)<\/available_skills>/u.exec(prompt)?.[1];
  if (!catalog) return [];
  const root = { name: "available_skills", text: "", children: [] };
  const stack = [root];
  for (const token of catalog.match(/<[^>]*>|[^<]+/gu) ?? []) {
    if (!token.startsWith("<")) {
      stack.at(-1).text += token;
      continue;
    }
    const tag = /^<(\/?)([a-z_]+)>$/u.exec(token);
    if (!tag) return [];
    if (tag[1]) {
      if (stack.length === 1 || stack.at(-1).name !== tag[2]) return [];
      stack.pop();
    } else {
      const node = { name: tag[2], text: "", children: [] };
      stack.at(-1).children.push(node);
      stack.push(node);
    }
  }
  if (stack.length !== 1 || root.text.trim()) return [];
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  const decode = (text) => text.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/giu,
    (entity, value) => {
      if (!value.startsWith("#")) return entities[value] ?? entity;
      const code = value[1].toLowerCase() === "x"
        ? Number.parseInt(value.slice(2), 16) : Number(value.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code) : entity;
    },
  );
  return root.children.flatMap((skill) => {
    if (skill.name !== "skill" || skill.text.trim()) return [];
    const field = (name) => {
      const nodes = skill.children.filter((child) => child.name === name);
      return nodes.length === 1 && nodes[0].children.length === 0
        ? decode(nodes[0].text) : undefined;
    };
    const name = field("name");
    const location = field("location");
    const description = field("description") ?? "";
    return name && location ? [{ name, description, location }] : [];
  });
}

// Reuse the pinned engine's /context renderer, not a second prompt template.
// Its distribution uses content-hashed filenames; select the named-export entry.
export async function commandRenderer(kernelEntry) {
  const sdk = createRequire(kernelEntry).resolve("openclaw/plugin-sdk/agent-harness-runtime");
  const directory = dirname(dirname(sdk));
  for (const name of await readdir(directory)) {
    if (!name.startsWith("commands-system-prompt-") || !name.endsWith(".mjs")) continue;
    const path = join(directory, name);
    if (!(await readFile(path, "utf8")).includes("export { resolveCommandsSystemPromptBundle }"))
      continue;
    const render = (await import(pathToFileURL(path).href)).resolveCommandsSystemPromptBundle;
    // The stock /context command omits runId when it constructs tools. Our
    // invocation-bound product tools would consequently be absent. Reuse the
    // same native constructors with a non-executing preview invocation.
    const entrySource = await readFile(path, "utf8");
    const implementation = entrySource.match(/from "(\.\/commands-system-prompt-[^"]+\.mjs)"/);
    const implementationUrl = implementation
      ? new URL(implementation[1], pathToFileURL(path))
      : pathToFileURL(path);
    const source = await readFile(implementationUrl, "utf8");
    const dependency = async (symbol) => {
      const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = source.match(new RegExp(`import \\{ (\\w+) as ${escaped} \\} from "([^"]+)"`));
      if (!match) throw new Error(`OpenClaw preview dependency is unavailable: ${symbol}`);
      return (await import(new URL(match[2], implementationUrl).href))[match[1]];
    };
    const [createTools, buildPrompt, runtimePrompt, promptSurface, promptGuidance, prepareTts] =
      await Promise.all(
        [
          "createOpenClawCodingToolsAsync",
          "buildConfiguredAgentSystemPrompt",
          "resolveAgentRuntimePrompt",
          "resolveAgentPromptSurfaceForSessionKey",
          "listRegisteredPluginAgentPromptGuidance",
          "prepareTtsPreferences",
        ].map(dependency),
      );
    return async (input) => {
      const bundle = await render(input);
      const tools = await createTools({
        config: input.cfg,
        agentId: input.agentId,
        workspaceDir: input.workspaceDir,
        sessionKey: input.sessionKey,
        runId: "livingbot-context-preview",
        messageProvider: input.command.channel,
        modelProvider: input.provider,
        modelId: input.model,
        allowGatewaySubagentBinding: true,
      });
      const runtime = await runtimePrompt({
        config: input.cfg,
        agentId: input.agentId,
        workspaceDir: input.workspaceDir,
        cwd: process.cwd(),
        sessionKey: input.sessionKey,
        model: `${input.provider}/${input.model}`,
        channel: input.command.channel,
        chatType: "direct",
      });
      const surface = promptSurface(input.sessionKey);
      let renderedSkills = bundle.skillsPrompt;
      const systemPrompt = buildPrompt({
        config: input.cfg,
        agentId: input.agentId,
        workspaceDir: input.workspaceDir,
        preparedTtsPreferences: await prepareTts(),
        tools,
        reasoningLevel: input.resolvedReasoningLevel,
        reasoningTagHint: false,
        contextFiles: bundle.injectedFiles,
        skillsPrompt: bundle.skillsPrompt,
        onRenderedSkillsPrompt: (value) => {
          renderedSkills = value;
        },
        promptSurface: surface,
        nativeCommandGuidanceLines: promptGuidance({ surface }),
        messageToolHints: runtime.messageToolHints,
        runtimeInfo: runtime.runtimeInfo,
        sandboxInfo: { enabled: bundle.sandboxRuntime.sandboxed },
      });
      return {
        ...bundle,
        tools,
        systemPrompt,
        skillsPrompt: renderedSkills,
      };
    };
  }
  throw new Error("OpenClaw system prompt renderer is unavailable");
}

export async function buildContextPreview({
  config,
  agentId,
  sessionKey,
  render,
  hookRunner,
  temporalContext,
}) {
  const agent = config.agents?.entries?.[agentId];
  if (!agent?.workspace) throw new Error("Bot workspace is unavailable");
  if (!sessionKey.startsWith(`agent:${agentId}:explicit:livingbot-`))
    throw new Error("A private-chat context is required");
  const primary = agent.model?.primary ?? config.agents?.defaults?.model?.primary ?? "";
  const separator = primary.indexOf("/");
  const provider = separator < 0 ? "" : primary.slice(0, separator);
  const model = separator < 0 ? primary : primary.slice(separator + 1);
  const bundle = await render({
    cfg: config,
    agentId,
    sessionKey,
    workspaceDir: agent.workspace,
    ctx: { ChatType: "direct", Provider: "webchat", Surface: "webchat" },
    command: { channel: "webchat", senderIsOwner: true, isAuthorizedSender: true },
    provider,
    model,
    elevated: { enabled: false, allowed: false },
    resolvedElevatedLevel: "off",
    resolvedReasoningLevel: config.agents?.defaults?.thinkingDefault ?? "off",
  });
  // Ordinary private-chat hooks only. No model invocation, transcript write,
  // scheduled-run binding or tool execution is performed by this endpoint.
  const hook = hookRunner?.hasHooks("before_prompt_build")
    ? await hookRunner.runBeforePromptBuild(
        { prompt: "", messages: [] },
        {
          agentId,
          sessionKey,
          workspaceDir: agent.workspace,
          runId: "livingbot-context-preview",
          messageProvider: "webchat",
        },
      )
    : undefined;
  const systemPrompt = [
    hook?.prependSystemContext,
    hook?.systemPrompt ?? bundle.systemPrompt,
    hook?.appendSystemContext,
  ]
    .filter(Boolean)
    .join("\n\n");
  const toolDefinitions = bundle.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
  const tools = JSON.stringify(toolDefinitions, null, 2);
  const prependContext = hook?.prependContext ?? "";
  const appendContext = [hook?.appendContext, temporalContext].filter(Boolean).join("\n\n");
  const defaults = config.agents?.defaults ?? {};
  return {
    engine: "openclaw",
    agentId,
    workspace: agent.workspace,
    budgets: {
      document: defaults.bootstrapMaxChars ?? 12_000,
      total: defaults.bootstrapTotalMaxChars ?? 60_000,
    },
    documents: bundle.bootstrapFiles
      .filter((file) => !file.missing)
      .map((file) => {
        const excerpt =
          bundle.injectedFiles.find((candidate) => candidate.path === file.path)?.content ?? "";
        return {
          path: file.path,
          name: file.name,
          scope: "bot",
          content: file.content ?? "",
          excerpt,
          totalChars: file.content?.length ?? 0,
          shownChars: excerpt.length,
        };
      }),
    fixedContext: {
      systemPrompt,
      skillsPrompt: bundle.skillsPrompt,
      skillCatalog: parseSkillCatalog(bundle.skillsPrompt),
      tools,
      prependContext,
      appendContext,
      alwaysLoadedChars: systemPrompt.length,
      toolDefinitionsChars: JSON.stringify(toolDefinitions).length,
    },
  };
}
