import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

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
        reactionGuidance: runtime.reactionGuidance,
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
      tools,
      prependContext,
      appendContext,
      alwaysLoadedChars: systemPrompt.length,
      toolDefinitionsChars: JSON.stringify(toolDefinitions).length,
    },
  };
}
