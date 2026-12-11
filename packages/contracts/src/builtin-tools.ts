export const WORKSPACE_ORGANIZATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_file",
  "list_files",
  "write_file",
  "shell",
  "read_memory",
  "search_memory",
  "skill_read",
]);

export const CONTEXT_AUDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_loaded_context",
  "read_memory",
  "search_memory",
  "skill_read",
  "read_file",
  "list_files",
]);

import * as z from "zod";

/** Private state is unavailable to messaging-channel runs, including deferred calls. */
export const PRIVATE_MEMORY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_loaded_context",
  "read_review_work",
  "complete_daily_review",
  "remember",
  "read_memory",
  "search_memory",
  "write_memory",
  "save_shared_memory",
  "save_memory",
  "recall_memory",
  "forget_memory",
  "propose_memory_consolidation",
  "organize_memory",
]);

export const DAILY_REVIEW_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_review_work",
  "complete_daily_review",
  "read_memory",
  "search_memory",
  "remember",
  "write_memory",
  "save_shared_memory",
]);

export const MEMORY_MAINTENANCE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_memory",
  "search_memory",
  "propose_memory_consolidation",
  "organize_memory",
]);

/** Fleet management tools. Only list_fleet is read-only. */
export const FLEET_TOOL_NAMES = [
  "list_fleet",
  "create_group",
  "update_group",
  "organize_bot",
  "set_child_instructions",
  "set_child_bot_model",
  "create_child_routine",
] as const;

export const FLEET_WRITE_TOOL_NAMES = FLEET_TOOL_NAMES.filter(
  (name): name is Exclude<(typeof FLEET_TOOL_NAMES)[number], "list_fleet"> => name !== "list_fleet",
);

/** Built-in tool names a bot may disable. Kept aligned with the adapter tool list. */
export const BUILTIN_TOOL_NAMES = [
  "widget_guidelines",
  "show_widget",
  "show_figure",
  "visual_guidelines",
  "show_visual",
  "computer_observe",
  "computer_act",
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "list_files",
  "read_file",
  "write_file",
  "attach_file",
  "shell",
  "user_computer_shell",
  "start_job",
  "job_status",
  "stop_job",
  "user_computer_observe",
  "user_computer_act",
  "open_path",
  "launch_app",
  "request_takeover",
  "ask_user",
  "connect_app",
  "message_user",
  "request_secret",
  "generate_secret",
  "list_secrets",
  "secret_request",
  "forget_secret",
  "render_plot",
  "generate_image",
  "generate_video",
  "add_mcp_server",
  "read_loaded_context",
  "read_review_work",
  "complete_daily_review",
  "remember",
  "read_memory",
  "search_memory",
  "write_memory",
  "propose_memory_consolidation",
  "organize_memory",
  "save_shared_memory",
  "web_search",
  "web_fetch",
  "cloud_agent_launch",
  "cloud_agent_status",
  "cloud_agent_reply",
  "cloud_agent_cancel",
  "request_purchase",
  "purchase_status",
  "paid_request",
  "search_history",
  "read_history",
  "save_memory",
  "recall_memory",
  "forget_memory",
  "task_catalog",
  "scratchpad_list",
  "scratchpad_add",
  "scratchpad_update",
  "scratchpad_complete",
  "scratchpad_remove",
  "board_tickets",
  "ticket_get",
  "ticket_create",
  "ticket_update",
  "ticket_comment",
  "schedule_create",
  "schedule_list",
  "schedule_update",
  "schedule_cancel",
  "end_call",
  "call_user",
  "skill_read",
  "skill_create",
  "skill_update",
  "skill_delete",
  "run_subagent",
  "create_space",
  "spawn_bot",
  "update_bot",
  ...FLEET_TOOL_NAMES,
  "archive_bot",
  "message_bot",
  "handoff_to_bot",
  "update_preferences",
  "connect_agent",
  "respond_agent_connection",
  "message_agent",
] as const;

export const BuiltinToolNameSchema = z.enum(BUILTIN_TOOL_NAMES);
export type BuiltinToolName = z.infer<typeof BuiltinToolNameSchema>;

/**
 * Built-in tools only the hosted API (pi runtime) can reach.
 *
 * The desktop app runs the native kernel, whose tools use a different vocabulary
 * (`read`, `write`, `exec`, `browser`, `computer`) and its own plugin set. A name
 * absent from here is reachable in the desktop app, either under the same name or
 * through the mapping below. Every remaining name exists only in the hosted
 * deployment, so disabling it in the desktop app changes nothing.
 */
export const HOSTED_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "visual_guidelines", "show_visual", "computer_observe", "computer_act",
  "browser_navigate", "browser_snapshot", "browser_act", "list_files",
  "user_computer_shell", "request_takeover", "message_user", "request_secret",
  "generate_secret", "list_secrets", "secret_request", "forget_secret",
  "render_plot", "generate_video", "add_mcp_server", "read_loaded_context",
  "read_review_work", "complete_daily_review", "remember", "write_memory",
  "propose_memory_consolidation", "organize_memory", "save_shared_memory",
  "cloud_agent_launch", "cloud_agent_status", "cloud_agent_reply", "cloud_agent_cancel",
  "request_purchase", "purchase_status", "paid_request", "save_memory", "recall_memory",
  "forget_memory", "task_catalog", "scratchpad_list", "scratchpad_add",
  "scratchpad_update", "scratchpad_complete", "scratchpad_remove", "board_tickets",
  "ticket_get", "ticket_create", "ticket_update", "ticket_comment",
  "schedule_create", "schedule_list", "schedule_update", "schedule_cancel",
  "skill_read", "skill_create", "skill_update", "skill_delete",
  "run_subagent", "create_space", "spawn_bot", "update_bot",
  "archive_bot", "message_bot", "handoff_to_bot", "update_preferences",
  "connect_agent", "respond_agent_connection", "message_agent", "list_fleet",
  "create_group", "update_group", "organize_bot", "set_child_instructions",
  "set_child_bot_model", "create_child_routine",
]);

/**
 * The desktop kernel's name for a built-in tool that has one. Several page and
 * desktop tools collapse into a single native tool that takes an action argument.
 * Reporting a page task as unsupported because `browser_navigate` is missing
 * misreads this: the browser tool is present, under the name `browser`.
 */
export const KERNEL_TOOL_FOR_BUILTIN: Readonly<Record<string, string>> = {
  read_file: "read", write_file: "write", attach_file: "file_write",
  shell: "exec", start_job: "process", job_status: "process", stop_job: "process",
  search_memory: "memory_search", read_memory: "memory_get",
  search_history: "sessions_history", read_history: "sessions_history",
  generate_image: "image_generate", open_path: "computer", launch_app: "computer",
  connect_app: "ask_user",
  user_computer_observe: "computer", user_computer_act: "computer",
};


const builtinToolNameSet: ReadonlySet<string> = new Set(BUILTIN_TOOL_NAMES);

export function isBuiltinToolName(name: string): name is BuiltinToolName {
  return builtinToolNameSet.has(name);
}

export function disabledBuiltinToolSet(names: readonly string[] | undefined): Set<string> {
  const disabled = new Set<string>();
  if (!names) return disabled;
  for (const raw of names) {
    const name = raw.trim();
    if (isBuiltinToolName(name)) disabled.add(name);
  }
  return disabled;
}

export const DisabledBuiltinToolsSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(BUILTIN_TOOL_NAMES.length)
  .superRefine((names, ctx) => {
    names.forEach((name, index) => {
      if (!isBuiltinToolName(name)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown built-in tool: ${name}`,
          path: [index],
        });
      }
    });
  })
  .transform((names) => [...new Set(names)]);
