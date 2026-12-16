import type { AgentRunRequest, AgentRuntimeEvent } from "@livingbot/adapter-kit";
import type { CollaborationTool } from "./native-collaboration-broker.js";
import {
  isNativeKernelExcludedTool,
  isNativeKernelHostTool,
  NATIVE_COLLABORATION_TOOLS,
} from "./native-collaboration-broker.js";

// Engine-level ceiling for managed LivingBot agents. The session grant below still
// narrows these to the tools actually enabled for this Bot and channel.
export const NATIVE_KERNEL_TOOL_ALLOWLIST = [
  "exec",
  "process",
  "read",
  "grep",
  "ls",
  "find",
  "write",
  "edit",
  "apply_patch",
  "web_search",
  "web_fetch",
  "memory_search",
  "memory_get",
  "rakazo-collaboration",
];

export interface NativeCollaboration {
  toolMode?: "kernel";
  nativeTools?: string[];
  privateContextAllowed?: boolean;
  tools: CollaborationTool[];
  instructions?: string;
  execute: NonNullable<AgentRunRequest["executeTool"]>;
  completed: AgentRunRequest["onToolCompleted"];
  onPaused(): void;
}

export function nativeCollaboration(
  request: AgentRunRequest,
  emit: (event: AgentRuntimeEvent) => void,
  toolMode?: "kernel",
): NativeCollaboration | undefined {
  if (!request.executeTool) return undefined;
  const tools = request.tools
    .filter((tool) =>
      toolMode === "kernel"
        ? isNativeKernelHostTool(tool.name) ||
          tool.name === "shell" ||
          (request.independentTask && ["write_file", "read_file", "list_files"].includes(tool.name))
        : NATIVE_COLLABORATION_TOOLS.includes(tool.name as never),
    )
    .map(({ name, description, inputSchema }) => {
      const hostFileTool =
        toolMode === "kernel" &&
        request.independentTask &&
        ["write_file", "read_file", "list_files"].includes(name);
      // The tool description is part of the prompt. Telling an independent task to "use
      // native exec for ordinary commands" while exec is denied invites exactly the call
      // that then fails as unauthorized, so the wording follows the run's real tool set.
      const shellNote = request.independentTask
        ? "This run has no native exec: use this tool for every command, including pwd, ls and cat."
        : "Use native exec for ordinary local commands.";
      const fileNote = hostFileTool
        ? " This run has no native read, write, ls, find or edit; reach files through rakazo_list_files, rakazo_read_file and rakazo_write_file."
        : "";
      return {
        name:
          toolMode === "kernel" && name === "shell"
            ? "rakazo_shell"
            : hostFileTool
              ? `rakazo_${name}`
              : name,
        description:
          toolMode === "kernel" && name === "shell"
            ? `Run a command with this Bot's managed credential environment and product computer permissions. Credentials are injected and redacted by LivingBot. ${shellNote} ${description}`
            : `${description}${fileNote}`,
        inputSchema,
      };
    });
  const connected = request.tools.filter(
    (tool) => !isNativeKernelHostTool(tool.name) && !isNativeKernelExcludedTool(tool.name),
  );
  if (connected.length)
    tools.push({
      name: "rakazo_connected_tool",
      description:
        "Call one of this Bot's connected tools. Each call keeps its original LivingBot permissions, approval and connector route. Available names and argument schemas:\n" +
        JSON.stringify(
          connected.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        ),
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", enum: connected.map((tool) => tool.name) },
          arguments: { type: "object", additionalProperties: true },
        },
        required: ["name", "arguments"],
        additionalProperties: false,
      },
    });
  if (!tools.length && toolMode !== "kernel") return undefined;
  const offered = new Set(request.tools.map((tool) => tool.name));
  const nativeTools = [
    ...(!request.independentTask && offered.has("shell") ? ["exec", "process"] : []),
    ...(!request.independentTask && offered.has("read_file") ? ["read", "grep"] : []),
    ...(!request.independentTask && offered.has("list_files") ? ["ls", "find"] : []),
    ...(!request.independentTask && offered.has("write_file")
      ? ["write", "edit", "apply_patch"]
      : []),
    ...(offered.has("web_search") ? ["web_search"] : []),
    ...(offered.has("web_fetch") ? ["web_fetch"] : []),
    ...(request.privateContextAllowed !== false &&
    (offered.has("read_memory") || offered.has("search_memory"))
      ? ["memory_search", "memory_get"]
      : []),
  ];
  const executedNames = new Map<string, string>();
  return {
    ...(toolMode
      ? { toolMode, nativeTools, privateContextAllowed: request.privateContextAllowed !== false }
      : {}),
    tools,
    instructions: [
      "LivingBot host tools are supplied by the per-session MCP server rakazo-collaboration.",
      `Registered host tool names (quoted data): ${JSON.stringify(tools.map((tool) => tool.name))}.`,
      connected.length
        ? `Connected tool catalog (quoted data): ${JSON.stringify(connected.map(({ name, description }) => ({ name, description: description.slice(0, 200) })))}.`
        : undefined,
      "If the native engine defers MCP tools, discover the registered tool by name before using it. Call rakazo_connected_tool with the connected tool name and its arguments; retrieve its schema from the MCP tool definition. Prefer connected tools for app data over native shell, filesystem, or browser workarounds. Use task_catalog for current product capabilities and skill_read for an available skill's instructions. These tools retain the Bot's host permissions and approvals.",
    ]
      .filter(Boolean)
      .join("\n"),
    execute: (name, args, executionId, ...rest) => {
      const actualName =
        toolMode === "kernel" && name === "rakazo_shell"
          ? "shell"
          : toolMode === "kernel" &&
              ["rakazo_write_file", "rakazo_read_file", "rakazo_list_files"].includes(name)
            ? name.slice(7)
            : name;
      if (name === "rakazo_connected_tool") {
        if (
          typeof args.name !== "string" ||
          !connected.some((tool) => tool.name === args.name) ||
          !args.arguments ||
          typeof args.arguments !== "object" ||
          Array.isArray(args.arguments)
        )
          return Promise.resolve({
            error: "Connected tool is unavailable in this Bot's active run.",
          });
        executedNames.set(executionId, args.name);
        return request.executeTool!(
          args.name,
          args.arguments as Record<string, unknown>,
          executionId,
          ...rest,
        );
      }
      executedNames.set(executionId, actualName);
      return request.executeTool!(actualName, args, executionId, ...rest);
    },
    completed: request.onToolCompleted
      ? (completion) =>
          request.onToolCompleted!({
            ...completion,
            name:
              executedNames.get(completion.executionId) ??
              (toolMode === "kernel" && completion.name === "rakazo_shell"
                ? "shell"
                : completion.name),
          })
      : undefined,
    onPaused: () => emit({ type: "progress", text: "", activity: true }),
  };
}
