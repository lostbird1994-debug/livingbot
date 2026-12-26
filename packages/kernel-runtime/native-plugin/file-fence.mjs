/**
 * File access fence for private chats and ordinary group chats.
 *
 * Before a tool runs, the host is asked for the Bot's workspace plus the local paths
 * granted to it through 资料仓库. Reads and writes inside those roots pass; everything
 * else asks the user (允许一次 / 本次会话总是允许 / 拒绝). "本次会话总是允许" is kept in
 * memory per session key by concrete path, so it disappears on restart and never follows
 * the Bot into another session. Shared-group sessions are left to the shared-group fence.
 */
import { classifyFenceCall } from "./file-fence-guard.mjs";
import { isSharedGroupSession } from "./shared-group-guard.mjs";

const POLICY_TTL_MS = 2_000;

function clip(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function registerFileFence(api, target, token) {
  const policyCache = new Map();
  // sessionKey -> { paths: [{ path, kind }], keys: Set<commandKey> }, cleared on restart and never persisted.
  const sessionGrants = new Map();

  async function fetchPolicy(agentId, sessionKey) {
    const cached = policyCache.get(sessionKey);
    if (cached && Date.now() - cached.at < POLICY_TTL_MS) return cached.policy;
    const response = await fetch(new URL("/api/kernel/file-fence-policy", target), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId, sessionKey }),
    });
    const result = await response.json().catch(() => ({}));
    if (
      !response.ok ||
      typeof result.workspace !== "string" ||
      typeof result.enabled !== "boolean" ||
      !Array.isArray(result.allowedPaths)
    ) {
      throw new Error(result.error ?? "file fence policy unavailable");
    }
    policyCache.set(sessionKey, { at: Date.now(), policy: result });
    if (policyCache.size > 200) {
      const oldest = policyCache.keys().next().value;
      if (oldest !== undefined) policyCache.delete(oldest);
    }
    return result;
  }

  function invalidatePolicy(sessionKey) {
    policyCache.delete(sessionKey);
  }

  async function recordIntent(sessionKey, agentId, toolName, targets) {
    try {
      const response = await fetch(new URL("/api/kernel/file-fence-intent", target), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ sessionKey, agentId, toolName, targets }),
      });
      if (response.ok) invalidatePolicy(sessionKey);
    } catch {
      // Best effort: the approval itself still works without the UI knowing the paths.
    }
  }

  function grantsFor(sessionKey) {
    let grant = sessionGrants.get(sessionKey);
    if (!grant) {
      grant = { paths: [], keys: new Set() };
      sessionGrants.set(sessionKey, grant);
      if (sessionGrants.size > 200) {
        const oldest = sessionGrants.keys().next().value;
        if (oldest !== undefined) sessionGrants.delete(oldest);
      }
    }
    return grant;
  }

  /** Only a user-initiated turn can surface an approval prompt. */
  function nonInteractiveBlock(context) {
    const trigger = typeof context?.trigger === "string" ? context.trigger.trim() : "";
    if (!trigger || trigger === "user") return undefined;
    return {
      block: true,
      blockReason:
        "当前是自动运行的回合（定时任务或自动续跑），无法弹出审批窗。请直接告诉用户：这次自动任务想在工作区外写入或修改文件，被文件访问围栏拦下了；如果确实需要，请用户手动发消息触发或在资料仓库里授权该位置后再试。不要改用其它工具绕过。",
    };
  }

  function approvalResult(sessionKey, decision, timeoutText) {
    const targets = Array.isArray(decision.targets) ? decision.targets : [];
    const grantKeys = Array.isArray(decision.grantKeys) ? decision.grantKeys : [];
    const allowedDecisions =
      targets.length || grantKeys.length
        ? ["allow-once", "allow-always", "deny"]
        : ["allow-once", "deny"];
    return {
      ...(decision.params ? { params: decision.params } : {}),
      requireApproval: {
        title: clip(decision.title, 80),
        description: clip(decision.description, 512),
        severity: decision.severity ?? "warning",
        timeoutMs: 120_000,
        timeoutReason: timeoutText,
        allowedDecisions,
        pluginId: "livingbot",
        onResolution(resolved) {
          if (resolved !== "allow-always") return;
          const grant = grantsFor(sessionKey);
          for (const entry of targets) {
            if (!entry || typeof entry.path !== "string" || !entry.path) continue;
            const kind = entry.kind === "dir" ? "dir" : "file";
            if (!grant.paths.some((saved) => saved.path === entry.path && saved.kind === kind)) {
              grant.paths.push({ path: entry.path, kind });
            }
          }
          for (const key of grantKeys) {
            if (typeof key === "string" && key) grant.keys.add(key);
          }
        },
      },
    };
  }

  api.on("before_tool_call", async (event, context) => {
    const sessionKey = context?.sessionKey;
    if (!sessionKey || isSharedGroupSession(sessionKey)) return undefined;
    const agentId = context?.agentId;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";

    if (!agentId) {
      const blocked = nonInteractiveBlock(context);
      if (blocked) return blocked;
      // Record an (empty) intent so the approval UI knows this request comes from the
      // file fence rather than from a shared group.
      await recordIntent(sessionKey, undefined, toolName, []);
      return approvalResult(
        sessionKey,
        {
          title: "文件访问待确认",
          description: `会话身份缺失，无法核对文件访问范围，是否允许 ${toolName || "这个工具"}？`,
          targets: [],
        },
        "2 分钟内没有处理这个审批，操作已取消。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。",
      );
    }

    let policy;
    try {
      policy = await fetchPolicy(agentId, sessionKey);
    } catch (error) {
      const blocked = nonInteractiveBlock(context);
      if (blocked) return blocked;
      await recordIntent(sessionKey, agentId, toolName, []);
      return approvalResult(
        sessionKey,
        {
          title: "文件访问围栏检查失败",
          description: `无法读取文件访问范围（${String(error?.message ?? error)}），请确认是否允许 ${toolName || "这个工具"}。`,
          targets: [],
        },
        "2 分钟内没有处理这个审批，操作已取消。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。",
      );
    }

    // The super admin has every permission, so the fence never interrupts it.
    if (!policy.enabled || policy.unrestricted === true) return undefined;

    const grant = sessionGrants.get(sessionKey);
    const decision = classifyFenceCall({
      toolName,
      params: event?.params,
      policy,
      derivedPaths: event?.derivedPaths,
      grants: grant?.paths ?? [],
    });
    if (decision.action === "allow") {
      return decision.params ? { params: decision.params } : undefined;
    }
    // "本次会话总是允许" for command approvals without concrete paths (e.g. a script
    // run or a variable path) is remembered by its grant key for this session.
    if (
      Array.isArray(decision.grantKeys) &&
      decision.grantKeys.some((key) => grant?.keys.has(key))
    ) {
      return decision.params ? { params: decision.params } : undefined;
    }

    const blocked = nonInteractiveBlock(context);
    if (blocked) {
      // Automatic runs (cron, auto-continue) cannot show an approval card. Reading outside
      // the roots is allowed for them so scheduled reviews keep working; writes outside
      // and approvals without concrete paths are still refused.
      const targets = Array.isArray(decision.targets) ? decision.targets : [];
      if (targets.length > 0 && targets.every((entry) => entry?.access === "read")) {
        return decision.params ? { params: decision.params } : undefined;
      }
      return blocked;
    }

    // Always record the intent (with no targets when the call is about a command rather
    // than a path): it tells the approval UI this is a fence approval.
    await recordIntent(sessionKey, agentId, toolName, decision.targets ?? []);
    return approvalResult(
      sessionKey,
      decision,
      "用户在 2 分钟内没有处理这个审批，操作已取消。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。",
    );
  });
}
