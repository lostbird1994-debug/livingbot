/**
 * Real-time voice calls backed by a qwen-audio-agent Gateway.
 *
 * The Gateway is a separate local runtime that talks to a realtime voice model
 * (DashScope Qwen Audio Realtime) and delegates real work to a backend agent.
 * Here the backend is LivingBot's own OpenClaw kernel: the Gateway connects to
 * the local kernel over ACP (OpenClaw bridge) and targets one Bot's agent, so a
 * call uses the same persona, memory and tools as the chat.
 *
 * The Gateway keeps its own config/data/state directories, so this integration
 * never touches a user's own `qwenaudio` installation.
 */

import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { QwenAudioApi, QwenAudioAskInput, QwenAudioAskState } from "./http.ts";
import type { Block } from "../../../packages/workbench/src/contracts.ts";
import { createQwenAudioProxy } from "./qwen-audio-proxy.ts";

export type QwenAudioOptions = {
  /** Directory the qwen-audio-agent package was unpacked into. */
  runtimeRoot: string;
  nodeExecutable: string;
  /** Where this integration keeps its Gateway config, state and data. */
  dataRoot: string;
  /** The OpenClaw kernel Gateway that ACP talks to. */
  openClawBaseUrl: string;
  openClawToken: string;
  /** LivingBot's kernel config; the ACP bridge reads it instead of ~/.openclaw. */
  openClawConfigPath: string;
  /** The kernel's own OpenClaw state dir, so the bridge never touches ~/.openclaw. */
  openClawStateDir: string;
  /** The kernel's own openclaw executable (openclaw.mjs). The bridge must run
   *  this version: PATH may hold an older openclaw that rejects the kernel config. */
  openClawBin: string;
  /**
   * The call settings, read fresh each time a Gateway starts, so a key, address,
   * model or voice change in Voice settings takes effect on the next call without
   * restarting the app.
   */
  realtime?: () => RealtimeCallSettings | undefined;
  /** Static fallback when `realtime` is not supplied (tests and embedding). */
  realtimeApiKey?: string;
  realtimeModel?: string;
  realtimeVoice?: string;
  /** Agent id of the Bot on the call: `botId` → `bot-…` agent id. */
  agentIdFor: (botId: string) => string | undefined;
  /** The Bot's workspace directory: delegated work runs there, and its SOUL.md
   *  becomes the voice front-end's persona. */
  workspaceFor: (botId: string) => Promise<string | undefined>;
  /** Persona file (ASSISTANT.md) the Bot's workspace provides, if any. */
  personaFor: (botId: string) => Promise<string | undefined>;
  /** The Bot's display name, for the fallback persona when SOUL.md is empty. */
  nameFor?: (botId: string) => string | undefined;
  /** Long-term memory the Bot already has in LivingBot: the user model (who the
   *  user is, how they want to be treated) and its notes. Written into the
   *  Gateway's MEMORY.md/USER.md before each start so the voice front-end
   *  shares the Bot's memory instead of starting blank. */
  memoryFor?: (botId: string) => Promise<{ user?: string; memory?: string } | undefined>;
  /** Recent chat turns with the Bot, newest last, for the voice front-end's
   *  "<restored_context>" so it knows what was just said in the chat. */
  recentChatFor?: (botId: string) => Promise<string | undefined>;
  /** The workbench app token, so call-page navigations can be accepted too. */
  appToken: string;
  logLine?: (line: string) => void;
};

export type RealtimeCallSettings = {
  apiKey: string;
  /** Service address: an http(s) origin or a full ws(s) realtime URL. */
  baseUrl?: string;
  model?: string;
  voice?: string;
};

const READY_TIMEOUT_MS = 45_000;
const STOP_TIMEOUT_MS = 5_000;

export const VOICE_TASK_GUIDANCE = [
  "",
  "# When to hand work to the background (LivingBot)",
  "",
  "用户让你办一件需要多步操作、要来回查东西或要跑一阵的事时（比如整理一批文件、查一串资料、走一个流程），",
  "直接调用 spawn_thinking 交出，然后先用一句口语回应——例如「好，我去办，弄好了告诉你」——",
  "不要自己一步一步在通话里干。对用户说话一律用第一人称，不要提「后台」「任务」「工具」「进程」「调用」这类内部词，也不要读 task_id 或工具名。",
  "转交时必须保留用户要求的完整目标和动作；用户要求登录、填写、办理或提交，不能缩成只查询、盘点或建议。",
  "转交或更新任务时，用户说出的文件名、目录路径、链接、单号、金额、日期、号码和专有名称必须原样照抄，",
  "不得简写、省略前缀或自行改写；拿不准时宁可把用户的原话整句带上，也不能把关键细节改成你印象里的常见写法。",
  "转交时必须原样保留用户明确说出的约束和追问方式：用户交代「缺东西就直接问我」「卡住了先问我」时，不得改写成「等用户后续提供」「待用户告知」而把主动追问这一要求抹掉。",
  "只要缺关键信息（口令、验证码、选择、资料）且用户交代过缺了就直接问，后台必须在缺信息的那一刻发起结构化输入请求并等用户回答，不能先把能做的做完、再用一句文字问句结束。",
  "涉及 OA、报销、登录网页、填写表单或提交流程时，先读取工作区里匹配的业务 Skill；如果存在 oa-expense-claim 或 ego-browser，必须按 Skill 使用浏览器完成实际操作，不要用 shell 扫描、旧脚本或读取历史文件替代登录和提交。",
  "查询可以作为第一步，但不能替代用户要求的后续操作。后台必须报告实际完成了什么、还差什么；不能把任务进程结束或找到了资料说成目标已完成。",
  "遇到登录过期、验证码、需要用户在浏览器操作或缺少关键资料时，先通过后台的结构化输入请求让用户完成必要步骤，并保持原任务等待；",
  "只有执行环境确实不支持结构化追问时，才以明确阻塞结束，并清楚说明没有完成哪些动作。",
  "涉及提交、付款或其他不可逆操作时，严格遵循用户明确授权范围；执行后核实系统返回的状态或回执，再报告完成。",
  "用户只是问一个问题、闲聊、要一个立刻能给出的答案、或者需要来回问清楚的（比如要先确认用哪个账户），",
  "就留在前台直接回答，不要交后台。",
  "后台干的活完成后，结果会回来，你自然转达即可。",
  "用户随后对刚完成或已有的工作提出纠正、修改、补充、追加，或说「刚才那个改一下」「第二张单先去掉」这类话时，",
  "必须调用 update_agent_task，task_id 填原工作的 task_id（来自任务结果、输入请求或工作列表，不得猜造），指令里写清用户的新要求；",
  "不要调用 spawn_thinking 另开一项新工作。只有用户明确要做一件与已有工作无关的新事时才用 spawn_thinking。",
  "用户要求取消、停止、算了别弄了时调用 cancel_agent_task；只是问进度时调用 get_agent_task_status。",
  "用户把一件事分成几段说完（后一段是「还有」「再帮我看一下」这类补充）时，这是对刚交出去那项工作的追加：用 update_agent_task 并进同一项工作，",
  "task_id 用刚才 spawn_thinking 回执里返回的那个，不要用记忆里或以前查到的旧任务编号（已经结束的旧任务无法续接）。",
  "update_agent_task 失败时，先查一下刚交出去那项工作的状态或向用户说明没接上，绝不能马上再调用 spawn_thinking 另建一项重复的工作。",
  "用户提起以前让你办过的事、问「上次那个」「之前让你办的怎么样了」「还记得吗」时，",
  "回答前先查真实记录：用 recall 回顾以前的对话与关联工作，或用 get_agent_task_status（list_all: true 能列出最近的工作，包括别的通话里交出去的）查状态和结果；",
  "查到就照实说做了什么、结果和当前状态；查不到就直说现在查不到，绝不能凭印象猜或编造。",
  "",
].join("\n");

/** Chinese status labels for a background task card in the voice digest. */
function voiceTaskStatusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "排队中";
    case "running":
      return "进行中";
    case "waiting":
      return "等待回答";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
    default:
      return status;
  }
}

/**
 * Text of one chat message for the voice model's recent-chat digest. Voice
 * calls and background task cards carry no text block, so their transcript,
 * status and result stand in for it; without this a Bot mostly driven by voice
 * would hand the voice model an empty digest.
 */
export function chatDigestText(blocks: readonly Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "text") {
      if (block.text.trim()) parts.push(block.text.trim());
      continue;
    }
    if (block.kind === "voice_call") {
      const said = (block.transcript ?? [])
        .map((line) => `${line.role === "user" ? "用户" : "助手"}：${line.text.trim()}`)
        .filter((line) => !line.endsWith("："));
      const spoken = said.join("；") || [block.title.trim(), block.farewell.trim()].filter(Boolean).join("，");
      if (spoken) parts.push(`[语音通话] ${spoken}`);
      continue;
    }
    if (block.kind === "voice_task") {
      const status = voiceTaskStatusLabel(block.status);
      const outcome = (block.result ?? block.error ?? block.latest ?? "").trim();
      const label = block.source === "skydive" ? "任务" : "语音任务";
      parts.push(`[${label}] ${block.title.trim() || block.taskId}（${status}）${outcome ? `：${outcome}` : ""}`);
    }
  }
  return parts.join("\n").trim();
}

type Running = {
  botId: string;
  child: ChildProcess;
  origin: string;
  closed: Promise<void>;
  /** Identity of the call settings this Gateway was started with. */
  configKey: string;
};

/** The Gateway's realtime endpoint for a Base URL, or undefined to use its default. */
export function realtimeEndpoint(baseUrl?: string): string | undefined {
  const raw = (baseUrl ?? "").trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("实时通话的 Base URL 不是有效地址");
  }
  const isWs = url.protocol === "ws:" || url.protocol === "wss:";
  if (!isWs && url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("实时通话的 Base URL 只支持 http(s):// 或 ws(s):// 地址");
  }
  const scheme = isWs ? url.protocol : url.protocol === "https:" ? "wss:" : "ws:";
  const rawPath = url.pathname.replace(/\/+$/, "");
  // 控制台把 HTTP 兼容地址（…/compatible-mode/v1）摆在显眼位置，实时接口在同一台机器的
  // /api-ws/v1/realtime；照抄兼容地址时自动改到实时路径，否则连得上却不回会话确认。
  const path = rawPath.replace(/\/compatible-mode\/v1$/, "/api-ws/v1/realtime");
  if (!path || path === "/api-ws/v1/realtime") {
    return `${scheme}//${url.host}/api-ws/v1/realtime`;
  }
  if (isWs && path === rawPath) return raw;
  return `${scheme}//${url.host}${path}`;
}

/** The settings a call will start with: dynamic settings first, then the static fallback. */
export function resolveRealtimeSettings(options: QwenAudioOptions): RealtimeCallSettings {
  const live = options.realtime?.();
  if (live?.apiKey) return live;
  if (options.realtimeApiKey) {
    return {
      apiKey: options.realtimeApiKey,
      model: options.realtimeModel,
      voice: options.realtimeVoice,
    };
  }
  return { apiKey: "" };
}

async function readHealth(origin: string): Promise<{ ok?: boolean } | undefined> {
  try {
    const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return undefined;
    return (await response.json().catch(() => ({}))) as { ok?: boolean };
  } catch {
    return undefined;
  }
}

/**
 * Copies the Bot's LivingBot memory into the Gateway's data dir before start.
 * The voice front-end reads USER.md/MEMORY.md as its (only) memory; without
 * this the voice layer starts blank and answers "I don't know what you did
 * yesterday". The files are owned by the Gateway data directory, so every
 * start overwrites them with the latest chat-side memory.
 */
async function syncMemoryFromLivingBot(
  options: QwenAudioOptions,
  botId: string,
  dirs: { data: string },
): Promise<void> {
  const memory = await options.memoryFor?.(botId).catch(() => undefined);
  const user = memory?.user?.trim() ?? "";
  const notes = memory?.memory?.trim() ?? "";
  if (user) await writeFile(join(dirs.data, "USER.md"), user + "\n", { mode: 0o600 });
  // The voice front-end keeps its own per-session history; a Chat digest is
  // added as a "recent chat" note so the voice model knows what the chat said,
  // whether or not the provider supports restored-context injection. The
  // Gateway injects only the first 8000 characters of MEMORY.md, and a Bot's
  // long-term notes easily exceed that, so the digest goes first: appended at
  // the end it would be cut off and never reach the model.
  const recent = await options.recentChatFor?.(botId).catch(() => undefined);
  const digest = recent?.trim() ? `## 最近的聊天记录（含语音通话与后台任务结果）\n\n${recent.trim()}` : "";
  if (digest || notes) {
    const parts = ["# MEMORY", digest, notes].filter((part) => part.trim());
    await writeFile(join(dirs.data, "MEMORY.md"), `${parts.join("\n\n")}\n`, { mode: 0o600 });
  }
}

/**
 * Prepares a prompt dir with qwen-audio's own front-end rules plus LivingBot's
 * "default to background work" rule (learned from Grok Build): when a request
 * needs a chain of operations, the voice front-end hands it to the backend
 * (`spawn_thinking`) right away and answers "我让后台去弄" instead of doing it
 * step by step in the call. Simple answers, questions and things that need
 * back-and-forth stay in the foreground.
 */
async function preparePromptDir(
  options: QwenAudioOptions,
  dirs: { config: string },
): Promise<string | undefined> {
  const source = join(options.runtimeRoot, "config", "frontend-agent", "PROMPT.md");
  const base = await readFile(source, "utf8").catch(() => "");
  if (!base.trim()) return undefined;
  const promptDir = join(dirs.config, "prompt");
  await mkdir(promptDir, { recursive: true, mode: 0o700 });
  await writeFile(join(promptDir, "PROMPT.md"), base + VOICE_TASK_GUIDANCE, { mode: 0o600 });
  return promptDir;
}

function gatewayEnvironment(
  options: QwenAudioOptions,
  botId: string,
  agentId: string,
  personaPath: string | undefined,
  workspacePath: string | undefined,
  dirs: { config: string; state: string; data: string; cache: string },
  promptDir: string | undefined,
  realtime: RealtimeCallSettings,
): Record<string, string> {
  const endpoint = realtimeEndpoint(realtime.baseUrl);
  return {
    QWAUDIO_CONFIG_DIR: dirs.config,
    QWAUDIO_STATE_DIR: dirs.state,
    QWAUDIO_DATA_DIR: dirs.data,
    QWAUDIO_CACHE_DIR: dirs.cache,
    // Real-time voice front-end: Qwen Audio Realtime on Bailian.
    QWEN_AUDIO_REALTIME_PROVIDER: "dashscope",
    QWEN_AUDIO_REALTIME_API_KEY: realtime.apiKey,
    ...(realtime.model ? { QWEN_AUDIO_REALTIME_MODEL: realtime.model } : {}),
    ...(realtime.voice ? { QWEN_AUDIO_REALTIME_VOICE: realtime.voice } : {}),
    ...(endpoint ? { QWEN_AUDIO_REALTIME_URL: endpoint } : {}),
    // Back-end agent: LivingBot's OpenClaw kernel over the ACP bridge.
    AGENT_PROTOCOL: "openclaw",
    OPENCLAW_BASE_URL: options.openClawBaseUrl,
    OPENCLAW_GATEWAY_TOKEN: options.openClawToken,
    // The bridge is a child of this Gateway. Without these it falls back to
    // ~/.openclaw/openclaw.json, which belongs to the user's own OpenClaw and
    // is invalid for LivingBot's kernel, so ACP never starts.
    OPENCLAW_CONFIG_PATH: options.openClawConfigPath,
    OPENCLAW_STATE_DIR: options.openClawStateDir,
    // Run the kernel's own openclaw, not whichever version is first on PATH:
    // an older openclaw rejects the kernel config (agents.entries, mcp.apps…).
    // OPENCLAW_ACP_BIN is what makes the ACP bridge spawn this file directly;
    // without it the bridge ignores OPENCLAW_BIN and looks for `openclaw` on PATH.
    OPENCLAW_RUNTIME: "binary",
    OPENCLAW_BIN: options.openClawBin,
    OPENCLAW_ACP_BIN: options.openClawBin,
    // The bridge reads $HOME/.openclaw/openclaw.json, and the kernel config is not
    // valid there (it is a different, newer schema than a user's own OpenClaw).
    // Give the bridge a HOME that holds the kernel config only.
    HOME: join(dirs.config, "home"),
    QWEN_AUDIO_AGENT_BACKEND_AGENT: agentId,
    QWEN_AUDIO_AGENT_BACKEND_PERMISSION_MODE: "native",
    // Delegated work runs in the Bot's own workspace (not the Gateway's):
    // files the Bot makes on a call land where the Bot's chat files live.
    ...(workspacePath ? { QWEN_AUDIO_AGENT_OPENCLAW_WORKSPACE: workspacePath } : {}),
    // Speak as this Bot: the persona comes from the Bot's own workspace.
    ...(personaPath ? { QWEN_AUDIO_AGENT_ASSISTANT_PROFILE_PATH: personaPath } : {}),
    // LivingBot's front-end rules: qwen-audio's own + "default to background work".
    ...(promptDir ? { QWEN_AUDIO_AGENT_FRONTEND_PROMPT_DIR: promptDir } : {}),
    // Call data stays separate per Bot: one Bot's call cannot read another's.
    QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID: `user_${botId.replace(/[^A-Za-z0-9._-]/g, "_")}`,
    QWEN_AUDIO_LOG_LEVEL: "info",
  };
}

async function freePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

export function createQwenAudio(options: QwenAudioOptions): QwenAudioApi {
  const proxy = createQwenAudioProxy(() => running?.origin);
  let running: Running | undefined;
  let starting: Promise<{ origin: string }> | undefined;

  const dirs = {
    config: join(options.dataRoot, "config"),
    state: join(options.dataRoot, "state"),
    data: join(options.dataRoot, "data"),
    cache: join(options.dataRoot, "cache"),
  };

  async function start(botId: string): Promise<{ origin: string }> {
    const agentId = options.agentIdFor(botId);
    if (!agentId) throw new Error("找不到这个 Bot 对应的内核 Agent");
    const realtime = resolveRealtimeSettings(options);
    if (!realtime.apiKey) {
      throw new Error("尚未配置实时通话的 API 密钥，请在 设置 → 语音 → 实时通话 中填写。");
    }
    const configKey = JSON.stringify([
      realtime.apiKey,
      realtime.baseUrl ?? "",
      realtime.model ?? "",
      realtime.voice ?? "",
    ]);
    const personaPath = await options.personaFor(botId);
    const workspacePath = await options.workspaceFor(botId);
    const botName = options.nameFor?.(botId) ?? "";
    await Promise.all(
      [dirs.config, dirs.state, dirs.data, dirs.cache].map((dir) =>
        mkdir(dir, { recursive: true, mode: 0o700 }),
      ),
    );
    await syncMemoryFromLivingBot(options, botId, dirs);
    const promptDir = await preparePromptDir(options, dirs);
    const entry = join(options.runtimeRoot, "cli", "bin", "qwenaudio.mjs");
    await access(entry).catch(() => {
      throw new Error(`qwen-audio-agent 未安装: ${entry}`);
    });
    const identityPath = join(dirs.config, "identity.env");
    const identity = await readFile(identityPath, "utf8").catch(() => "");
    if (!identity.includes("QWEN_AUDIO_AGENT_AUTH_SECRET")) {
      await writeFile(
        identityPath,
        `QWEN_AUDIO_AGENT_AUTH_SECRET=${randomBytes(32).toString("base64url")}\n`,
        { mode: 0o600 },
      );
    }
    // A HOME for the ACP bridge that sees the kernel's config, not the user's
    // own ~/.openclaw: the kernel config is a newer schema, and the bridge reads
    // $HOME/.openclaw/openclaw.json on start.
    const bridgeHome = join(dirs.config, "home");
    // qwen-audio rejects an empty ASSISTANT.md and some Bots have an empty
    // SOUL.md (imported Bots with no written persona). Fall back to a plain
    // profile so the call can start; the Bot's name stands in for its identity.
    let persona = "";
    if (personaPath) persona = (await readFile(personaPath, "utf8").catch(() => "")).trim();
    let effectivePersonaPath = personaPath;
    if (!persona) {
      const fallback = join(dirs.config, "fallback-assistant.md");
      const name = botName || "助手";
      await writeFile(
        fallback,
        `## Identity\n\n你是${name}。\n\n## Personality\n\n自然、直接、可靠，像真正与你共事的伙伴。\n\n## Conversation style\n\n先说重点，表达简洁自然；需要解释时再展开。\n`,
        { mode: 0o600 },
      );
      effectivePersonaPath = fallback;
    }
    await mkdir(join(bridgeHome, ".openclaw"), { recursive: true, mode: 0o700 });
    await copyFile(options.openClawConfigPath, join(bridgeHome, ".openclaw", "openclaw.json"));
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const log = options.logLine ?? ((line: string) => console.error(line));
    const child = spawn(options.nodeExecutable, [entry, "gateway", "run"], {
      cwd: options.runtimeRoot,
      env: {
        ...process.env,
        ...gatewayEnvironment(
          options,
          botId,
          agentId,
          effectivePersonaPath,
          workspacePath,
          dirs,
          promptDir,
          realtime,
        ),
        PORT: String(port),
        HOST: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk: Buffer) => log(`[qwen-audio] ${chunk.toString().trimEnd()}`));
    child.stderr?.on("data", (chunk: Buffer) => log(`[qwen-audio] ${chunk.toString().trimEnd()}`));
    const closed = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    child.once("exit", () => {
      if (running?.child === child) running = undefined;
    });

    const deadline = Date.now() + READY_TIMEOUT_MS;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`qwen-audio-agent Gateway 启动失败 (exit ${child.exitCode})`);
      }
      const health = await readHealth(origin);
      if (health?.ok) {
        ready = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (!ready) {
      child.kill("SIGTERM");
      throw new Error("qwen-audio-agent Gateway 未在限定时间内就绪");
    }
    running = { botId, child, origin, closed, configKey };
    return { origin };
  }

  /** The running Gateway's origin, starting it for this Bot when a question arrives first. */
  async function ensureCallGateway(botId: string): Promise<string> {
    if (running?.origin && (!botId || running.botId === botId)) return running.origin;
    return (await ensureGateway(botId || running?.botId || "")).origin;
  }

  async function ensureGateway(botId: string): Promise<{ origin: string }> {
    const realtime = resolveRealtimeSettings(options);
    if (running?.botId === botId && running.configKey === JSON.stringify([
      realtime.apiKey,
      realtime.baseUrl ?? "",
      realtime.model ?? "",
      realtime.voice ?? "",
    ])) return { origin: running.origin };
    // A call belongs to one Bot, and one set of call settings: switching either
    // restarts the Gateway so the conversation, persona and voice match.
    if (running) await stop();
    starting ??= start(botId).finally(() => {
      starting = undefined;
    });
    return starting;
  }

  async function stop(): Promise<void> {
    const current = running;
    running = undefined;
    if (!current) return;
    if (current.child.exitCode === null) {
      current.child.kill("SIGTERM");
      await Promise.race([
        current.closed,
        new Promise<void>((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS)),
      ]);
      if (current.child.exitCode === null) current.child.kill("SIGKILL");
    }
  }

  return {
    mountPath: proxy.mountPath,
    origin: () => running?.origin,
    activeCalls: () => proxy.activeCalls(),
    async ensure(botId: string) {
      return ensureGateway(botId);
    },
    issueTicket() {
      const ticket = randomBytes(24).toString("base64url");
      tickets.set(ticket, Date.now() + TICKET_TTL_MS);
      pruneTickets();
      return ticket;
    },
    accepts(ticket, authorization) {
      pruneTickets();
      if (ticket && (tickets.get(ticket) ?? 0) > Date.now()) return true;
      if (!authorization) return false;
      return authorization === `Bearer ${options.appToken}`;
    },
    acceptsRequest(ticket, authorization, cookie) {
      if (this.accepts(ticket, authorization)) return true;
      const session = readCookie(cookie, SESSION_COOKIE);
      return Boolean(session && (sessions.get(session) ?? 0) > Date.now());
    },
    ticketCookies(ticket) {
      // The page's own <script> requests and its WebSocket carry no ticket:
      // the first ticketed page load binds a session cookie that they reuse.
      const session = randomBytes(24).toString("base64url");
      sessions.set(session, Date.now() + SESSION_TTL_MS);
      pruneSessions();
      const expires = new Date(Date.now() + SESSION_TTL_MS).toUTCString();
      return [
        `${SESSION_COOKIE}=${session}; Path=/qwen-audio; HttpOnly; SameSite=Lax; Expires=${expires}`,
        ...(ticket
          ? [
              `${TICKET_COOKIE}=${ticket}; Path=/qwen-audio; HttpOnly; SameSite=Lax; Expires=${expires}`,
            ]
          : []),
      ];
    },
    forward(request, response) {
      proxy.forwardHttp(request, response);
    },
    async askUser(input, botId) {
      const origin = await ensureCallGateway(botId);
      const response = await fetch(`${origin}/api/input-requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: input.prompt,
          mode: input.mode,
          schema: input.schema,
          url: input.url,
          timeoutSeconds: input.timeoutSeconds,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const result = (await response.json().catch(() => ({}))) as {
        input_request_id?: string;
        task_id?: string | null;
        status?: string;
        error?: string;
      };
      if (!response.ok || !result.input_request_id) {
        throw new Error(result.error ?? `后台提问没有送达语音前台（${response.status}）`);
      }
      return {
        inputRequestId: result.input_request_id,
        taskId: result.task_id ?? null,
        status: "pending",
      };
    },
    async askUserState(inputRequestId, botId) {
      const origin = await ensureCallGateway(botId);
      const response = await fetch(
        `${origin}/api/input-requests/${encodeURIComponent(inputRequestId)}?wait=25`,
        { signal: AbortSignal.timeout(30_000) },
      );
      const result = (await response.json().catch(() => ({}))) as {
        input_request_id?: string;
        task_id?: string | null;
        status?: string;
        content?: Record<string, unknown>;
        error?: string;
      };
      if (response.status === 404) {
        return { inputRequestId, taskId: null, status: "cancelled" };
      }
      if (!response.ok) {
        throw new Error(result.error ?? `查询后台提问结果失败（${response.status}）`);
      }
      return {
        inputRequestId: result.input_request_id ?? inputRequestId,
        taskId: result.task_id ?? null,
        status: (result.status as QwenAudioAskState["status"]) ?? "pending",
        ...(result.content ? { content: result.content } : {}),
      };
    },
    async cancelAskUser(inputRequestId, botId) {
      const origin = running?.origin ?? (await ensureCallGateway(botId));
      await fetch(
        `${origin}/api/input-requests/${encodeURIComponent(inputRequestId)}/cancel`,
        { method: "POST", signal: AbortSignal.timeout(10_000) },
      ).catch(() => undefined);
    },
    upgrade(request, socket, head) {
      proxy.forwardUpgrade(request, socket, head);
    },
    close: stop,
  };
}

const TICKET_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_COOKIE = "livingbot_qa_session";
const TICKET_COOKIE = "livingbot_qa_ticket";
const tickets = new Map<string, number>();
const sessions = new Map<string, number>();
function pruneTickets() {
  const now = Date.now();
  for (const [ticket, expires] of tickets) if (expires <= now) tickets.delete(ticket);
}
function pruneSessions() {
  const now = Date.now();
  for (const [session, expires] of sessions) if (expires <= now) sessions.delete(session);
}
function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}
