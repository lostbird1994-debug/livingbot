import { randomBytes } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { access, lstat, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { hostname as osHostname } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { OpenClawAgents } from "../../../packages/kernel-runtime/src/agents.ts";
import {
  OpenClawAuthorizationCommands,
  OpenClawMcpAuthorizations,
} from "../../../packages/kernel-runtime/src/authorizations.ts";
import { OpenClawCapabilities } from "../../../packages/kernel-runtime/src/capabilities.ts";
import type { ModelConnection } from "../../../packages/kernel-runtime/src/config.ts";
import { buildKernelConfig, newGatewayToken } from "../../../packages/kernel-runtime/src/config.ts";
import { OpenClawConnections } from "../../../packages/kernel-runtime/src/connections.ts";
import { previewOpenClawFixedContext } from "../../../packages/kernel-runtime/src/context-preview.ts";
import { OpenClawMemory } from "../../../packages/kernel-runtime/src/memory.ts";
import { OpenClawMemoryForgetPreview } from "../../../packages/kernel-runtime/src/memory-forget.ts";
import { OpenClawModelSettings } from "../../../packages/kernel-runtime/src/model-settings.ts";
import {
  preparePaths,
  runtimeEnvironment,
  runtimePaths,
} from "../../../packages/kernel-runtime/src/paths.ts";
import { OpenClawRoutines } from "../../../packages/kernel-runtime/src/routines.ts";
import { KernelRuntime } from "../../../packages/kernel-runtime/src/runtime.ts";
import { createOpenClawPeer, openClawListening, openClawStartupReady } from "../../../packages/kernel-runtime/src/sdk-peer.ts";
import type { Bot } from "../../../packages/workbench/src/contracts.ts";
import { Files } from "../../../packages/workbench/src/files.ts";
import { GitHubPackages, Marketplace } from "../../../packages/workbench/src/marketplace.ts";
import { createFingerprintSource } from "../../../packages/workbench/src/run-fingerprint.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { ServiceAuthorizations } from "../../../packages/workbench/src/service-authorizations.ts";
import { isLegacyGuestAgentId } from "../../../packages/workbench/src/shared-group-keys.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import {
  createFeishuOAuthHost,
  type FetchText,
  fetchSafeWebText,
  WarehouseService,
} from "../../../packages/workbench/src/warehouse/index.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import type { VoiceTaskBridge } from "./http.ts";
import { deferUnusedChannels } from "./bot-channels.ts";
import { createWorkbenchApi } from "./http.ts";
import {
  discoverLocalEmbeddings,
  stopLocalEmbeddings,
  warmLocalEmbeddings,
} from "./local-embeddings.ts";
import { chatDigestText, createQwenAudio } from "./qwen-audio.ts";
import { createVoiceTaskBridge } from "./qwen-audio-tasks.ts";
import { loadChinaHolidayCache, startChinaHolidayRefresh } from "./china-holidays.ts";
import { RemoteClient } from "./remote-client.ts";
import { DEFAULT_REMOTE_PORT, loadDeviceIdentity, RemoteGroups } from "./remote-groups.ts";
import type { RemoteServerHandle, RemoteStatus } from "./remote-server.ts";
import { probeTailscale, readRemoteConfig, startRemoteServer } from "./remote-server.ts";
import { createSkydiveTaskBridge } from "./skydive-tasks.ts";
import { VoiceWakeService } from "./voice-wake.ts";
import { SystemSettings } from "./system-settings.ts";
import { localVoice } from "./voice.ts";
import { WarehouseOrganizer } from "./warehouse-organizer.ts";
import { WarehouseRuntime } from "./warehouse-runtime.ts";

export async function freeLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => {
      reservation.off("error", reject);
      resolve();
    });
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function existingJson(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink())
      throw new Error("Configuration must be a regular file");
    if ((metadata.mode & 0o077) !== 0) throw new Error("Private configuration must have mode 0600");
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Operator-supplied, file-based executor wiring. There is no configuration UI. */
export type AcpExecutors = {
  plugin: string;
  agents: Record<string, { command: string; args?: string[] }>;
  allowed: string[];
};

/** Validates the operator file; the vendor CLI keeps its own login and account. */
export function acpExecutors(value: unknown): AcpExecutors {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  if (!input || Object.keys(input).some((key) => !["plugin", "agents", "allowed"].includes(key))) {
    throw new Error("Executor configuration must name a plugin, agents and allowed executors");
  }
  if (typeof input.plugin !== "string" || !isAbsolute(input.plugin)) {
    throw new Error("Executor configuration needs an absolute plugin path");
  }
  const agents =
    input.agents && typeof input.agents === "object" && !Array.isArray(input.agents)
      ? (input.agents as Record<string, unknown>)
      : {};
  const entries = Object.entries(agents);
  if (!entries.length || entries.length > 8) throw new Error("Configure 1–8 executors");
  const resolved: AcpExecutors["agents"] = {};
  for (const [id, raw] of entries) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(id))
      throw new Error("Executor names must be simple lowercase identifiers");
    const agent =
      raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (Object.keys(agent).some((key) => !["command", "args"].includes(key)))
      throw new Error("An executor takes a command and arguments only");
    if (typeof agent.command !== "string" || !agent.command.trim() || agent.command.length > 1024) {
      throw new Error("Each executor needs a command");
    }
    const args = agent.args === undefined ? [] : agent.args;
    if (
      !Array.isArray(args) ||
      args.length > 32 ||
      args.some((item) => typeof item !== "string" || item.length > 2048 || item.includes("\0"))
    ) {
      throw new Error("Executor arguments must be plain strings");
    }
    resolved[id] = { command: agent.command, ...(args.length ? { args: args as string[] } : {}) };
  }
  if (
    !Array.isArray(input.allowed) ||
    !input.allowed.length ||
    input.allowed.length > entries.length ||
    input.allowed.some((id) => typeof id !== "string" || !Object.hasOwn(resolved, id)) ||
    new Set(input.allowed).size !== input.allowed.length
  ) {
    throw new Error("Allowed executors must be a subset of the configured ones");
  }
  return { plugin: input.plugin, agents: resolved, allowed: input.allowed as string[] };
}

export async function launchWorkbench(options: {
  root?: string;
  protectedRoots?: string[];
  nodeExecutable: string;
  kernelEntry: string;
  connection?: ModelConnection;
  port?: number;
  webRoot?: string;
  acp?: AcpExecutors;
  /** Real-time voice calls: the qwen-audio-agent runtime; call settings live in Voice settings. */
  qwenAudio?: {
    runtimeRoot?: string;
    realtimeApiKey?: string;
    realtimeModel?: string;
    realtimeVoice?: string;
  };
  // Tests and operators can keep the product text-only even when assets exist.
  localEmbeddings?: boolean;
  /** Start the Tailscale-bound remote listener and member sync loop (default true). */
  remote?: boolean;
  /**
   * Called once the local API is listening and authenticated, before the kernel starts.
   * The desktop shell uses it to show the window while the kernel is still booting.
   */
  onUiReady?: (service: { origin: string; token: string }) => void;
  startupSignal?: AbortSignal;
  onStartupMark?: (event: string) => void;
}) {
  if (!isAbsolute(options.nodeExecutable) || !isAbsolute(options.kernelEntry)) {
    throw new Error("Node and kernel entry paths must be absolute");
  }
  // The official launcher may replay pending lifecycle scripts. Do not trigger
  // package mutations as a side effect of application startup.
  for (const marker of [".openclaw-lifecycle-pending", "dist/openclaw-install-guard"]) {
    const pending = await access(join(dirname(options.kernelEntry), marker), constants.F_OK).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (pending)
      throw new Error(
        "OpenClaw installation is incomplete; finish a reviewed installation before launching",
      );
  }
  const paths = runtimePaths(options.root);
  await preparePaths(paths, options.protectedRoots);
  // China workday routines use the last fetched statutory holiday calendar when one is cached.
  await loadChinaHolidayCache(paths.root);
  const store = new WorkbenchStore(join(paths.root, "workbench.sqlite"));
  let existingConfig: Record<string, unknown> | undefined;
  try {
    existingConfig = await existingJson(paths.config);
  } catch (error) {
    store.close();
    throw error;
  }
  if (!store.list<Bot>("bots", -1).length) store.createBot({ name: "Living", agentId: "living" });
  const workspaces = new Workspaces(paths.workspaces);
  const identity = loadDeviceIdentity(paths.root);
  const agents = await Promise.all(
    store.list<Bot>("bots", -1).map(async (bot) => ({
      id: bot.agentId,
      workspace: await workspaces.initialize(bot.agentId),
      rememberAcrossConversations: true,
    })),
  );
  if (!existingConfig) {
    const administrator = {
      id: SUPER_ADMIN_AGENT_ID,
      workspace: await workspaces.initialize(SUPER_ADMIN_AGENT_ID),
      rememberAcrossConversations: true,
    };
    // Shared groups run each Bot's own agent, so there are no guest agent entries to add.
    // The native config chooses its first entry as ambient owner on first launch.
    agents.splice(
      0,
      agents.length,
      administrator,
      ...agents.filter((agent) => agent.id !== administrator.id),
    );
  }
  const gateway = existingConfig?.gateway as
    | { port?: number; auth?: { token?: string } }
    | undefined;
  const port = gateway?.port ?? (await freeLoopbackPort());
  const token = gateway?.auth?.token ?? newGatewayToken();
  const authPath = join(paths.root, "client-auth.json");
  const auth = await existingJson(authPath);
  const clientToken =
    typeof auth?.token === "string" ? auth.token : randomBytes(32).toString("base64url");
  if (!auth)
    await writeFile(authPath, JSON.stringify({ token: clientToken }), { mode: 0o600, flag: "wx" });
  const kernel = new KernelRuntime({
    nodeExecutable: options.nodeExecutable,
    entry: options.kernelEntry,
    paths,
    port,
    token,
    peerFactory: createOpenClawPeer,
    startupListening: openClawListening,
    startupReady: openClawStartupReady,
    onSubscribed: () => options.onStartupMark?.("kernel-subscribed"),
    expectedVersion: "2026.11.5",
    initialGeneration: store.get<{ id: string; generation: number }>(
      "settings",
      "kernel-generation",
    )?.generation,
  });
  const forgetting = new OpenClawMemoryForgetPreview({
    nodeExecutable: options.nodeExecutable,
    entry: options.kernelEntry,
    paths,
  });
  const memory = new OpenClawMemory(kernel, {
    preview(agentId, sessions) {
      if (store.hasUnfinishedWork())
        throw new Error("Wait for current work to finish before memory preview");
      return kernel.offlineMaintenance(() => forgetting.preview(agentId, sessions));
    },
    prepare(agentId, sessions, digest) {
      if (store.hasUnfinishedWork())
        throw new Error("Wait for current work to finish before memory recovery preparation");
      return kernel.offlineMaintenance(() => forgetting.prepare(agentId, sessions, digest));
    },
    outcome: (agentId, sessions, digest, requestId) =>
      forgetting.outcome(agentId, sessions, digest, requestId),
    // Reading a reviewed copy into a new folder needs no kernel pause: it never
    // writes into live state or the workspace.
    restore: (recoveryId: string) => forgetting.restore(recoveryId),
    apply(agentId, sessions, digest, requestId) {
      if (store.hasUnfinishedWork())
        throw new Error("Wait for current work to finish before forgetting");
      let restart = true;
      return kernel.offlineMaintenance(
        async () => {
          const outcome = await forgetting.apply(agentId, sessions, digest, requestId);
          restart = outcome.status === "completed";
          return outcome;
        },
        { restartAfter: () => restart },
      );
    },
  });
  const service = new WorkbenchService(
    store,
    kernel,
    new OpenClawCapabilities(kernel),
    new Files(store, workspaces),
    memory,
    new OpenClawRoutines(kernel),
  );
  // 资料仓库: sources and maps live in the workbench store; project processes only in memory.
  const fetchWarehousePage: FetchText = (url) =>
    fetchSafeWebText(url, { timeoutMs: 15_000, maxBytes: 5 * 1024 * 1024 });
  const warehouseRuntime = new WarehouseRuntime();
  // Feishu OAuth needs a fixed loopback redirect URI (the workbench port is dynamic).
  const feishuOAuthHost = createFeishuOAuthHost();
  let organizer: WarehouseOrganizer | undefined;
  const warehouse = new WarehouseService(store, {
    fetchText: fetchWarehousePage,
    oauthHost: feishuOAuthHost,
    // Feishu apps a Bot connected in Bot settings → 渠道 live in the kernel config; the
    // warehouse borrows them instead of asking for App ID / App Secret again.
    readKernelConfig: () => {
      try {
        return JSON.parse(readFileSync(paths.config, "utf8")) as Record<string, unknown>;
      } catch {
        return {};
      }
    },
    // A new or structurally changed source asks the curator Bot to look again; the
    // organizer exists by the time any scan runs (it is wired right below).
    onOrganize: async (sourceId, reason) => {
      if (!organizer) return;
      await organizer.request(sourceId, { reason });
    },
  });
  organizer = new WarehouseOrganizer(service, warehouse, store);
  // Every accepted run gets a version snapshot of prompt/guidance/skills/model so later
  // changes can be compared against the baseline the run actually saw.
  service.setFingerprintSource(
    createFingerprintSource({
      store,
      workspacesRoot: workspaces.root,
      configPath: paths.config,
      systemPromptPaths: [
        fileURLToPath(
          new URL("../../../scripts/prompts/livingbot-system-prompt.mjs", import.meta.url),
        ),
        join(dirname(options.kernelEntry), "scripts", "prompts", "livingbot-system-prompt.mjs"),
      ],
    }),
  );
  const nativeToolToken = randomBytes(32).toString("base64url");
  const agentRegistration = new OpenClawAgents(kernel);
  const log = (line: string) => console.error(line);
  // Remote collaboration: shared groups keep their read-only folders, outbox and
  // scratch under this data root; their Bots answer as themselves in their own workspaces.
  const remoteGroups = new RemoteGroups({
    store,
    service,
    root: paths.root,
    identity,
    resetSessions: async (sessionKeys: string[]) => {
      for (const key of sessionKeys) {
        await kernel
          .request(
            "sessions.delete",
            { key, deleteTranscript: true, emitLifecycleHooks: false },
            10_000,
          )
          .catch(() => undefined);
      }
    },
    log,
  });
  // Shared-group approvals are part of the group's audit trail: who asked, what
  // was decided and how long the group owner took.
  service.interactions.setApprovalAudit((event) => {
    if (event.action === "requested") {
      remoteGroups.recordApprovalAudit(
        event.sessionKey,
        "group.approval.requested",
        `请求群主审批 ${event.toolName}：${event.title}（${event.description}）`,
      );
    } else {
      remoteGroups.recordApprovalAudit(
        event.sessionKey,
        "group.approval.resolved",
        `群主审批结果 ${event.decision}（${event.toolName}，耗时 ${Math.round(event.elapsedMs / 1000)}s）`,
      );
    }
  });
  const authorizations = new ServiceAuthorizations(
    store,
    new OpenClawMcpAuthorizations({
      commands: new OpenClawAuthorizationCommands({
        nodeExecutable: options.nodeExecutable,
        entry: options.kernelEntry,
        paths,
      }),
      pauseKernel: (operation) => kernel.offlineMaintenance(operation),
    }),
  );
  const marketplace = new Marketplace(store, new GitHubPackages(), {
    workspaces,
    registration: agentRegistration,
    capabilities: new OpenClawCapabilities(kernel),
    withChanges: (botId, action) => service.abilities!.withChanges(botId, action),
  });
  // Real-time voice calls: a local qwen-audio-agent Gateway calls as the Bot
  // and delegates real work back to this kernel over ACP. Optional: without its
  // runtime there is no call. The key, address, model and voice come from the
  // dedicated 实时通话 settings, read fresh at every Gateway start so edits apply
  // to the next call without restarting the app.
  const voiceSettings = localVoice(store);
  const qwenAudio = options.qwenAudio?.runtimeRoot
    ? createQwenAudio({
        runtimeRoot: options.qwenAudio.runtimeRoot,
        nodeExecutable: options.nodeExecutable,
        dataRoot: join(paths.root, "qwen-audio"),
        openClawBaseUrl: `http://127.0.0.1:${port}`,
        openClawToken: token,
        // The ACP bridge is started by the qwen-audio Gateway (a child of this
        // process). Give it the kernel's own config/state so it talks to this
        // kernel instead of the user's ~/.openclaw installation.
        openClawConfigPath: paths.config,
        openClawStateDir: paths.state,
        openClawBin: options.kernelEntry,
        appToken: clientToken,
        realtime: () =>
          voiceSettings.callTarget() ??
          (options.qwenAudio?.realtimeApiKey
            ? {
                apiKey: options.qwenAudio.realtimeApiKey,
                model: options.qwenAudio.realtimeModel,
                voice: options.qwenAudio.realtimeVoice,
              }
            : undefined),
        agentIdFor: (botId) => store.get<Bot>("bots", botId)?.agentId,
        nameFor: (botId) => store.get<Bot>("bots", botId)?.name,
        // Delegated work runs in the Bot's own workspace, so a file the Bot
        // makes on a call lands beside its chat files.
        workspaceFor: async (botId) => {
          const bot = store.get<Bot>("bots", botId);
          return bot ? workspaces.initialize(bot.agentId) : undefined;
        },
        // The Bot's persona file (SOUL.md) drives the voice front-end's
        // assistant profile, so a call sounds like the Bot on screen.
        personaFor: async (botId) => {
          const bot = store.get<Bot>("bots", botId);
          if (!bot) return undefined;
          const base = await workspaces.initialize(bot.agentId);
          const file = join(base, "SOUL.md");
          return await access(file).then(
            () => file,
            () => undefined,
          );
        },
        // The voice front-end shares the Bot's memory: the user model and the
        // Bot's own notes come from the Bot's workspace (USER.md/MEMORY.md),
        // and a digest of the latest chat turns is appended so the voice model
        // knows what was just said in the chat.
        memoryFor: async (botId) => {
          const bot = store.get<Bot>("bots", botId);
          if (!bot) return undefined;
          const base = await workspaces.initialize(bot.agentId);
          const read = (name: string) => readFile(join(base, name), "utf8").catch(() => "");
          const [user, memory] = await Promise.all([read("USER.md"), read("MEMORY.md")]);
          return { user, memory };
        },
        recentChatFor: async (botId) => {
          try {
            const conversation = store.privateConversation(botId);
            const messages = store.messages(conversation.id).slice(-16);
            const name = store.get<Bot>("bots", botId)?.name ?? "助手";
            const lines: string[] = [];
            for (const message of messages) {
              const text = chatDigestText(message.blocks);
              if (!text) continue;
              // Keep the digest small: it sits in front of the Bot's notes in
              // the Gateway's 8000-character MEMORY.md injection budget.
              lines.push(`${message.role === "user" ? "用户" : name}: ${text.slice(0, 300)}`);
            }
            return lines.join("\n").slice(-3000);
          } catch {
            return undefined;
          }
        },
      })
    : undefined;
  // Background work the voice call hands to the kernel is mirrored into the
  // Bot's chat (one card per task, live), the way the voice chatbot shows it.
  const voiceTasks = qwenAudio
    ? createVoiceTaskBridge({
        service,
        dataRoot: join(paths.root, "qwen-audio"),
        botIdForOwner: (botId) => (store.get<Bot>("bots", botId) ? botId : undefined),
        agentIdFor: (botId) => store.get<Bot>("bots", botId)?.agentId,
        workspaceFor: async (botId) => {
          const bot = store.get<Bot>("bots", botId);
          return bot ? workspaces.initialize(bot.agentId) : undefined;
        },
        gatewayOrigin: () => qwenAudio?.origin(),
        log: (line) => console.error(line),
      })
    : undefined;
  // MiniSkydive deep tasks mirror into the owning Bot's main chat too (skydive-tasks.ts);
  // both bridges share the task-card HTTP routes.
  const skydiveTasks = createSkydiveTaskBridge({
    service,
    log: (line) => console.error(line),
  });
  const taskMirror: VoiceTaskBridge = voiceTasks
    ? {
        start() {
          voiceTasks.start();
          skydiveTasks.start();
        },
        stop() {
          voiceTasks.stop();
          skydiveTasks.stop();
        },
        async sync() {
          await Promise.allSettled([voiceTasks.sync(), skydiveTasks.sync()]);
        },
        list() {
          return [...voiceTasks.list(), ...skydiveTasks.list()];
        },
        cancelTask(taskId) {
          return voiceTasks.list().some((task) => task.id === taskId)
            ? voiceTasks.cancelTask(taskId)
            : skydiveTasks.cancelTask(taskId);
        },
        updateTask(taskId, instruction, sessionId) {
          return voiceTasks.list().some((task) => task.id === taskId)
            ? voiceTasks.updateTask(taskId, instruction, sessionId)
            : skydiveTasks.updateTask(taskId, instruction);
        },
        respond(kind, taskId, requestId, decision, sessionId, text) {
          return voiceTasks.list().some((task) => task.id === taskId)
            ? voiceTasks.respond(kind, taskId, requestId, decision, sessionId, text)
            : skydiveTasks.respond(kind, taskId, requestId, decision, sessionId, text);
        },
        async retryTask(taskId) {
          if (voiceTasks.list().some((task) => task.id === taskId)) {
            return { ok: false, message: "这个任务不支持重试" };
          }
          return skydiveTasks.retryTask(taskId);
        },
      }
    : skydiveTasks;
  const remoteClient = new RemoteClient({ store, root: paths.root, identity, log });
  const remoteConfig = readRemoteConfig(paths.root);
  const remoteStatus: RemoteStatus = {
    enabled: false,
    port: remoteConfig.port ?? DEFAULT_REMOTE_PORT,
    tailscaleState: "checking",
    hostname: osHostname(),
    deviceId: identity.deviceId,
    devicePubKey: identity.publicKey,
    ...(remoteConfig.disabled ? { error: "远程协作已在 remote-config.json 中关闭" } : {}),
  };
  let remoteServer: RemoteServerHandle | undefined;
  let remoteStarted = false;
  let remoteClosed = false;
  let remoteRetry: NodeJS.Timeout | undefined;
  let remoteStarting = false;
  // 3s → 6s → 12s → 30s cap; a successful start stops retrying and resets the backoff.
  const REMOTE_RETRY_DELAYS = [3000, 6000, 12_000, 30_000];
  let remoteRetryAttempt = 0;
  const scheduleRemoteRetry = () => {
    if (remoteClosed || remoteRetry || options.remote === false || remoteConfig.disabled) return;
    const delay =
      REMOTE_RETRY_DELAYS[Math.min(remoteRetryAttempt, REMOTE_RETRY_DELAYS.length - 1)]!;
    remoteRetryAttempt += 1;
    remoteRetry = setTimeout(() => {
      remoteRetry = undefined;
      void startRemote();
    }, delay);
    remoteRetry.unref?.();
  };
  const startRemote = async (): Promise<void> => {
    if (
      options.remote === false ||
      remoteConfig.disabled ||
      remoteClosed ||
      remoteServer ||
      remoteStarting
    )
      return;
    remoteStarting = true;
    try {
      if (!remoteStatus.error) remoteStatus.error = "正在检测 Tailscale 连接…";
      let address = remoteConfig.address;
      if (!address) {
        const probe = await probeTailscale().catch(() => undefined);
        const state = probe?.state ?? "not-connected";
        remoteStatus.tailscaleState = state;
        if (state === "not-installed") {
          remoteStatus.error = "还没安装 Tailscale";
          log("tailscale not installed; waiting for install");
          return;
        }
        if (state === "not-connected") {
          remoteStatus.error = "Tailscale 已安装，但还没连接";
          log("tailscale installed but not connected; waiting for connection");
          return;
        }
        address = probe?.address;
      }
      if (!address) {
        remoteStatus.tailscaleState = "not-connected";
        remoteStatus.error = "Tailscale 已安装，但还没连接";
        return;
      }
      try {
        const handle = await startRemoteServer({
          remoteGroups,
          address,
          port: remoteConfig.port ?? DEFAULT_REMOTE_PORT,
          log,
        });
        if (remoteClosed) {
          await handle.close().catch(() => undefined);
          return;
        }
        remoteServer = handle;
        remoteStatus.enabled = true;
        remoteStatus.tailscaleState = "ready";
        remoteStatus.address = handle.address;
        remoteStatus.port = handle.port;
        remoteStatus.origin = handle.origin;
        delete remoteStatus.error;
        remoteRetryAttempt = 0;
        log(`remote collaboration listening on ${handle.origin}`);
      } catch (error) {
        remoteStatus.tailscaleState = "ready";
        remoteStatus.error = `远程端口启动失败：${error instanceof Error ? error.message : String(error)}`;
        log(remoteStatus.error);
      }
    } finally {
      remoteStarting = false;
      if (!remoteServer && !remoteClosed) scheduleRemoteRetry();
    }
  };
  const voiceWake = new VoiceWakeService({ dataRoot: paths.root });
  const api = createWorkbenchApi({
    service,
    token: clientToken,
    nativeToolToken,
    webRoot: options.webRoot,
    voiceTasks: taskMirror,
    voiceWake,
    connections: new OpenClawConnections(kernel),
    authorizations,
    modelSettings: new OpenClawModelSettings(kernel),
    marketplace,
    qwenAudio,
    botWorkspaces: workspaces,
    agentRegistration,
    kernelConfigPath: paths.config,
    remoteGroups,
    remoteClient,
    remoteStatus: () => remoteStatus,
    remoteHost: () => osHostname(),
    warehouse: { service: warehouse, runtime: warehouseRuntime, organizer },
    board: { kernelOrigin: `http://127.0.0.1:${port}` },
    nativeContextPreview: async (
      agentId,
      sessionKey = `agent:${agentId}:explicit:livingbot-context-preview`,
    ) => {
      const hookResult = await kernel.request<Record<string, unknown>>("livingbot.context.hooks", {
        agentId,
        sessionKey,
      });
      return previewOpenClawFixedContext({
        agentId,
        sessionKey,
        hookResult,
        kernelEntry: options.kernelEntry,
        nodeExecutable: options.nodeExecutable,
        environment: runtimeEnvironment(paths),
        config: JSON.parse(await readFile(paths.config, "utf8")),
      });
    },
  });
  // Declared outside the block so the failure path can stop a warmed child too.
  let warmed: Awaited<ReturnType<typeof warmLocalEmbeddings>> | undefined;
  let previewWarmup: ReturnType<typeof setInterval> | undefined;
  let stopChinaHolidays: (() => void) | undefined;
  const cancelStartup = () => { void kernel.stop().catch((error) => log(String(error))); };
  try {
    options.startupSignal?.throwIfAborted();
    const url = await api.listen(options.port);
    options.onStartupMark?.("api-listening");
    // Voice wake keeps listening while LivingBot is open, even before MiniSkydive is opened.
    voiceWake.start();
    // Local companions (the desktop voice entry) discover this instance through one file.
    await writeFile(
      join(paths.root, "workbench-endpoint.json"),
      `${JSON.stringify({
        origin: url,
        token: clientToken,
        pid: process.pid,
        updatedAt: Date.now(),
      })}\n`,
      { mode: 0o600 },
    );
    await service.memories!.reconcileForgetOutcomes();
    await forgetting.assertNoUnfinishedOperations();
    options.startupSignal?.throwIfAborted();
    options.onUiReady?.({ origin: url, token: clientToken });
    if (options.onStartupMark) {
      const accepted = (event: { type: string; data: unknown }) => {
        if (event.type !== "submissions.changed" || (event.data as { state: string }).state !== "accepted") return;
        store.off("event", accepted);
        options.onStartupMark?.("first-submission-accepted");
      };
      store.on("event", accepted);
    }
    // Fill the sidebar preview cache in small slices while the kernel starts, so the
    // window's first snapshot is served from cache instead of blocking on every transcript.
    previewWarmup = setInterval(() => {
      try {
        if (store.warmPreviews(12) && previewWarmup) {
          clearInterval(previewWarmup);
          store.recordEvent("previews.ready", "sidebar", {});
          previewWarmup = undefined;
        }
      } catch (error) {
        log(`preview warmup: ${String(error)}`);
        if (previewWarmup) clearInterval(previewWarmup);
        previewWarmup = undefined;
      }
    }, 50);
    // A local embedding runtime is optional; without it the product stays text-only.
    let embeddings: Awaited<ReturnType<typeof discoverLocalEmbeddings>>;
    if (options.localEmbeddings !== false && !existingConfig) {
      // Resources shipped with this app are used when the operator has not supplied
      // their own copies under the data directory.
      const bundledRoot = fileURLToPath(new URL("../../../../local-memory/", import.meta.url));
      embeddings = await discoverLocalEmbeddings(paths.state, await freeLoopbackPort(), {
        bundledRoot,
      });
      if (embeddings) {
        warmed = await warmLocalEmbeddings(embeddings, undefined, options.startupSignal);
        options.startupSignal?.throwIfAborted();
        // An unwarmed service would stamp the first index as fts-only, so it is not wired.
        if (!warmed.ready) embeddings = undefined;
      }
    }
    const config =
      existingConfig ??
      buildKernelConfig(paths, port, token, agents, options.connection, embeddings);
    // Older configs were written before background helpers carried a timeout; a helper
    // that never ends would hold its slot forever. Default one hour unless the operator
    // already chose a value (0 keeps "no timeout" as an explicit choice).
    const agentsDefaults = (config.agents as { defaults?: Record<string, unknown> } | undefined)
      ?.defaults;
    if (agentsDefaults) {
      const subagents = agentsDefaults.subagents as
        | { runTimeoutSeconds?: number; delegationMode?: string }
        | undefined;
      if (subagents?.runTimeoutSeconds === undefined)
        agentsDefaults.subagents = { ...subagents, runTimeoutSeconds: 3600 };
      if (subagents?.delegationMode === undefined)
        agentsDefaults.subagents = {
          ...(agentsDefaults.subagents as object),
          delegationMode: "prefer",
        };
    }
    const mcp = config.mcp as { sessionIdleTtlMs?: number; apps?: { enabled?: boolean; sandboxPort?: number } } | undefined;
    config.mcp = {
      ...mcp,
      // Use Gateway lease-aware retirement, not process termination. Explicit zero opts out.
      sessionIdleTtlMs: mcp?.sessionIdleTtlMs ?? 10 * 60_000,
      apps: {
        ...mcp?.apps,
        enabled: mcp?.apps?.enabled ?? true,
        sandboxPort: mcp?.apps?.sandboxPort ?? (await freeLoopbackPort()),
      },
    };
    deferUnusedChannels(config, paths.state);
    const plugins = config.plugins as
      | {
          allow?: string[];
          load?: { paths?: string[] };
          entries?: Record<string, unknown>;
        }
      | undefined;
    const pluginRoot = fileURLToPath(
      new URL("../../../packages/kernel-runtime/native-plugin/", import.meta.url),
    );
    const acp = options.acp;
    config.plugins = {
      ...plugins,
      ...(plugins?.allow ? { allow: [...new Set([...plugins.allow, "livingbot"])] } : {}),
      load: {
        ...plugins?.load,
        paths: [
          ...new Set([...(plugins?.load?.paths ?? []), pluginRoot, ...(acp ? [acp.plugin] : [])]),
        ],
      },
      entries: {
        ...plugins?.entries,
        livingbot: {
          enabled: true,
          hooks: { allowConversationAccess: true },
          config: { endpoint: `${url}/api/kernel/conversation-context`, token: nativeToolToken },
        },
        ...(acp
          ? {
              acpx: {
                enabled: true,
                config: {
                  agents: acp.agents,
                  nativeAgents: {
                    opencode: false,
                    qwen: false,
                    pi: false,
                    kilocode: false,
                    copilot: false,
                  },
                  piSessionCatalog: { enabled: false },
                  agentProcessEnvAllow: [],
                },
              },
            }
          : {}),
      },
    };
    if (acp) {
      // Only the named executors may be delegated to; each keeps its own login.
      config.acp = {
        enabled: true,
        dispatch: { enabled: true },
        backend: "acpx",
        allowedAgents: acp.allowed,
      };
    }
    // Shared groups run each Bot's own agent; drop legacy `sg…` guest agent entries
    // left behind by older versions so they never linger in the kernel config.
    const configAgents = config.agents as { entries?: Record<string, unknown> } | undefined;
    if (configAgents?.entries) {
      for (const id of Object.keys(configAgents.entries)) {
        if (isLegacyGuestAgentId(id)) delete configAgents.entries[id];
      }
    }
    await writeFile(paths.config, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
      flag: existingConfig ? "w" : "wx",
    });
    options.startupSignal?.throwIfAborted();
    options.startupSignal?.addEventListener("abort", cancelStartup, { once: true });
    try {
      await kernel.start();
    } finally {
      options.startupSignal?.removeEventListener("abort", cancelStartup);
    }
    options.startupSignal?.throwIfAborted();
    options.onStartupMark?.("kernel-admitting");
    stopChinaHolidays = startChinaHolidayRefresh(
      paths.root,
      async () => {
        await service.routines?.rescheduleWorkdays();
      },
      log,
    );
    await new SystemSettings(service, workspaces, agentRegistration).ensureSystemAgent();
    // Bots created before channel identity existed (or renamed while the kernel was down)
    // get their display name mirrored into the kernel agent entry here.
    await agentRegistration
      .syncIdentities?.(
        store
          .list<Bot>("bots", -1)
          .filter((bot) => !bot.removedAt)
          .map((bot) => ({ agentId: bot.agentId, identity: { name: bot.name } })),
      )
      .catch((error: unknown) => log(`bot identity sync: ${String(error)}`));
    // Sources collected before curating existed get their first pass now.
    organizer.backfill();
    await remoteGroups
      .prepareAllGroups()
      .catch((error: unknown) => log(`shared groups: ${String(error)}`));
    if (options.remote !== false) {
      remoteClient.start();
      remoteStarted = true;
      void startRemote();
    }
    taskMirror.start();
    return {
      paths,
      store,
      kernel,
      service,
      api,
      url,
      authPath,
      voiceTasks: taskMirror,
      remoteGroups,
      remoteClient,
      remoteStatus,
      async close(): Promise<void> {
        remoteClosed = true;
        // The listener child keeps the event loop alive; stop it first so quitting LivingBot
        // also releases the microphone and never leaves an orphan behind.
        voiceWake.stop();
        stopChinaHolidays?.();
        if (previewWarmup) clearInterval(previewWarmup);
        if (remoteRetry) clearTimeout(remoteRetry);
        taskMirror.stop();
        if (remoteStarted) remoteClient.stop();
        if (remoteServer) await remoteServer.close().catch(() => undefined);
        // A pending sign-in holds native state; end it before the kernel stops.
        await authorizations.dispose();
        feishuOAuthHost.stop();
        await warehouseRuntime.stopAll();
        await api.close();
        await kernel.stop();
        // Only a service this process started is stopped; the kernel owns the rest.
        stopLocalEmbeddings(warmed);
        service.detach();
        store.close();
      },
    };
  } catch (error) {
    voiceWake.stop();
    stopChinaHolidays?.();
    if (previewWarmup) clearInterval(previewWarmup);
    await api.close().catch(() => {});
    await kernel.stop().catch(() => {});
    stopLocalEmbeddings(warmed);
    service.detach();
    store.close();
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      node: { type: "string" },
      "kernel-entry": { type: "string" },
      "connection-file": { type: "string" },
      port: { type: "string" },
      "web-root": { type: "string" },
      "acp-config": { type: "string" },
    },
  });
  if (!values["kernel-entry"])
    throw new Error("--kernel-entry must identify an initialized official OpenClaw installation");
  const connection = values["connection-file"]
    ? ((await existingJson(resolve(values["connection-file"]))) as ModelConnection | undefined)
    : undefined;
  const acp = values["acp-config"]
    ? acpExecutors(await existingJson(resolve(values["acp-config"])))
    : undefined;
  const app = await launchWorkbench({
    root: values.root,
    nodeExecutable: values.node ?? process.execPath,
    kernelEntry: resolve(values["kernel-entry"]),
    connection,
    port: values.port ? Number(values.port) : undefined,
    webRoot: values["web-root"] ? resolve(values["web-root"]) : undefined,
    acp,
  });
  console.log(JSON.stringify({ url: app.url, authenticationFile: app.authPath }));
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void app.close().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
