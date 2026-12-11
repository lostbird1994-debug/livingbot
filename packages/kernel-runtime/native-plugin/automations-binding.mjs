/**
 * Every routine a Bot creates has to show up in the product's 任务 panel. The kernel's own
 * automations tool only writes a scheduler entry: the panel can adopt that entry only when it
 * is bound to the conversation that created it. Binding is therefore not left to the model —
 * a creation call is rewritten to this turn's session before it reaches the scheduler, so a
 * Bot cannot produce work the panel has no way to list, edit or cancel. A payload the panel
 * could never run (anything but an agent turn) is refused instead of silently misfiled.
 */
const CREATING = new Set(["add", "create"]);
const AUTOMATIONS = "automations";
const REFUSED =
  "这条定时任务不是在本会话里跑一轮对话（payload 不是 agentTurn），任务面板无法管理它。" +
  "请改用 agentTurn：到点后在本会话里执行这段指令。";

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

/** `automations` arrives bare, or namespaced as the kernel exposes it, e.g. openclaw:core:automations. */
function namesAutomations(id) {
  return typeof id === "string" && (id === AUTOMATIONS || id.endsWith(`:${AUTOMATIONS}`));
}

/**
 * Bind the job to the calling session so the product can adopt it. Returns a refusal when the
 * job would run something other than an agent turn, otherwise the rewritten parameters.
 */
function bind(container, context) {
  const nested = record(container.job);
  const job = nested ?? container;
  const payload = record(job.payload);
  if (payload && payload.kind !== undefined && payload.kind !== "agentTurn") {
    return { block: true, blockReason: REFUSED };
  }
  const sessionKey = typeof context?.sessionKey === "string" ? context.sessionKey : "";
  // No session context (operator CLI, maintenance) has nothing to bind to; leave it alone.
  if (!sessionKey) return undefined;
  const bound = { ...job, sessionTarget: `session:${sessionKey}`, sessionKey };
  // A cron without a zone is rejected by the panel's schedule reader; the machine's zone is
  // the one a "每天 7 点" means to the person who asked for it.
  const schedule = record(job.schedule);
  if (schedule?.kind === "cron" && !schedule.tz) {
    bound.schedule = { ...schedule, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
  if (typeof context.agentId === "string" && context.agentId.startsWith("bot-")) {
    bound.agentId = context.agentId;
  }
  return { params: nested ? { ...container, job: bound } : bound };
}

/** What happens to an automations creation call: bound to this turn's session, or refused. */
export function automationsBinding(event, context) {
  if (event?.toolName === AUTOMATIONS) {
    const params = record(event.params);
    if (!params || !CREATING.has(String(params.action))) return undefined;
    return bind(params, context);
  }
  if (event?.toolName !== "dispatch_action") return undefined;
  const params = record(event.params);
  if (!params || !namesAutomations(params.id)) return undefined;
  const field = params.args ? "args" : "params";
  const args = record(params[field]);
  if (!args || !CREATING.has(String(args.action))) return undefined;
  const bound = bind(args, context);
  if (bound?.block) return bound;
  return bound?.params ? { params: { ...params, [field]: bound.params } } : undefined;
}

export function registerAutomationsBinding(api) {
  api.on("before_tool_call", (event, context) => automationsBinding(event, context));
}
