/**
 * LivingBot's own always-on wake word listener.
 *
 * One tiny local keyword spotter owns the microphone while LivingBot is open and covers every
 * wake word the user cares about: each wake-enabled Bot's name and aliases, plus MiniSkydive's
 * wake word ("Sky") when that is switched on. Nothing is streamed to the cloud; the keyword
 * model is a few MB of ONNX running in MiniSkydive's bundled Python runtime.
 *
 * On a hit the event is pushed to the page (which starts that Bot's voice call) or, for the
 * MiniSkydive word, LivingBot opens MiniSkydive and asks its session to start listening. While
 * MiniSkydive is attached it normally runs its own standby gate, which would compete for the
 * microphone, so LivingBot switches that in-memory gate off and handles the word itself.
 */
import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openSkydive, skydiveAppPath } from "./skydive.ts";
import { MAC_PREFS, type SkydivePrefs } from "./skydive-settings.ts";

const run = promisify(execFile);

const DEFAULT_BACKEND = "http://127.0.0.1:8790";
const DEFAULT_BUNDLE_ID = "ai.miniskydive.app";
const DEFAULT_SKYDIVE_WORD = "Sky";
const PREF_WAKE_ENABLED = "ms.saved.wakeEnabled";
const PREF_WAKE_WORD = "ms.saved.wakeWord";
const EVENT_PREFIX = "WAKE_EVENT ";
const MODEL_DIR_NAME = join("models", "voice-wake-kws");
const LISTENER_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "voice-wake-listener.py");

/** Python + config that run MiniSkydive's brain, which also hosts the offline wake gate. */
export type WakeRuntime = { python: string; root: string; config: string };

export type WakeProcessEvent = {
  event?: string;
  word?: string;
  message?: string;
  words?: string[];
};

export type WakeListenerHandle = { kill(): void };

export type VoiceWakeTarget = { id: string; name: string; aliases?: readonly string[] };

export type VoiceWakeEvent = { type: "wake"; word: string };

export type VoiceWakeState = "idle" | "starting" | "listening" | "unavailable" | "error";

export type VoiceWakeStatus = { state: VoiceWakeState; words: string[]; error?: string };

export type VoiceWakeOptions = {
  home?: string;
  platform?: NodeJS.Platform;
  backendBase?: string;
  prefs?: SkydivePrefs;
  bundleId?: string;
  appPath?: string | null;
  /** Data directory (holds `<root>/models/voice-wake-kws`). */
  dataRoot?: string;
  /** How often the service reconciles state that the page cannot see (MiniSkydive prefs, app attachment). */
  pollMs?: number;
  /** Minimum gap between two MiniSkydive launches so one utterance cannot open the app twice. */
  cooldownMs?: number;
  /** How long a freshly launched MiniSkydive gets to connect and accept the wake. */
  wakeWaitMs?: number;
  /** Wait after LivingBot opens before the first reconciliation. */
  initialDelayMs?: number;
  fetch?: typeof fetch;
  findRuntime?: () => Promise<WakeRuntime | null>;
  findModelDir?: () => Promise<string | null>;
  openApp?: () => Promise<void>;
  spawnListener?: (
    runtime: WakeRuntime,
    modelDir: string,
    words: string[],
    onEvent: (event: WakeProcessEvent) => void,
    onExit: () => void,
  ) => WakeListenerHandle;
};

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function flagValue(raw: string | undefined): boolean {
  const value = (raw ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/** "阿蓝 | 财务助手" is woken by "阿蓝"; a plain name is its own wake word. */
export function defaultWakeName(name: string): string {
  return name.split(/[|｜]/u)[0]?.trim() || name.trim();
}

/** Every distinct wake word the listener should watch, in a stable order. */
export function wakeKeywords(bots: readonly VoiceWakeTarget[]): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  const add = (raw: string | undefined) => {
    const word = (raw ?? "").trim().replace(/\s+/gu, " ");
    if ([...word].length < 2) return;
    const key = word.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    words.push(word);
  };
  for (const bot of bots) {
    add(defaultWakeName(bot.name));
    for (const alias of bot.aliases ?? []) add(alias);
  }
  return words;
}

async function kwsModelReady(dir: string): Promise<boolean> {
  if (!(await exists(join(dir, "tokens.txt")))) return false;
  if (!(await exists(join(dir, "en.phone")))) return false;
  const files = await readdir(dir).catch(() => [] as string[]);
  const has = (prefix: string) => files.some((name) => name.startsWith(prefix) && name.endsWith(".onnx"));
  return has("encoder") && has("decoder") && has("joiner");
}

/**
 * Finds the bilingual keyword-spotting model: env override, LivingBot's own data directory,
 * then a compatible model already installed for MiniSkydive.
 */
export async function findWakeModelDir(
  home = homedir(),
  dataRoot?: string,
): Promise<string | null> {
  const candidates = [
    process.env.LIVINGBOT_KWS_MODEL_DIR,
    dataRoot ? join(dataRoot, MODEL_DIR_NAME) : undefined,
    join(home, "Library", "Application Support", "LivingBot 2", MODEL_DIR_NAME),
    join(home, "Desktop", "MiniSkydive", "models", "kws"),
    join(home, "Library", "Application Support", "Skydive-Agent", "models", "kws"),
  ];
  for (const candidate of candidates) {
    if (candidate && (await kwsModelReady(candidate))) return candidate;
  }
  return null;
}

/**
 * Finds the Python runtime and config the same way MiniSkydive's BrainLauncher does:
 * env override, install record (`brain.json`), app bundle (embedded backend or ancestor repo),
 * then the usual Desktop checkout.
 */
export async function findWakeRuntime(
  home = homedir(),
  appPath?: string | null,
): Promise<WakeRuntime | null> {
  const repoRoot = process.env.LIVINGBOT_SKYDIVE_ROOT;
  if (repoRoot) {
    const python = join(repoRoot, ".venv/bin/python");
    const config = join(repoRoot, "config.toml");
    if ((await exists(python)) && (await exists(config))) return { python, root: repoRoot, config };
  }
  try {
    const raw = JSON.parse(
      await readFile(join(home, "Library/Application Support/Skydive-Agent/brain.json"), "utf8"),
    ) as { python?: unknown; root?: unknown };
    if (typeof raw.python === "string" && typeof raw.root === "string" && raw.python && raw.root) {
      const config = join(raw.root, "config.toml");
      if ((await exists(raw.python)) && (await exists(config))) {
        return { python: raw.python, root: raw.root, config };
      }
    }
  } catch {
    // No install record.
  }
  const app = appPath === undefined ? await skydiveAppPath(home) : appPath;
  if (app) {
    const embedded = join(app, "Contents/Resources/backend");
    const embeddedConfig = join(embedded, "config.toml");
    if (await exists(embeddedConfig)) {
      const candidates = [
        join(embedded, "python/bin/python3"),
        join(home, "Library/Application Support/Skydive-Agent/venv/bin/python"),
      ];
      for (const python of candidates) {
        if (await exists(python)) return { python, root: embedded, config: embeddedConfig };
      }
    }
    let cursor = dirname(app);
    for (let depth = 0; depth < 6; depth += 1) {
      const python = join(cursor, ".venv/bin/python");
      const config = join(cursor, "config.toml");
      if ((await exists(python)) && (await exists(config))) {
        return { python, root: cursor, config };
      }
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  const desktop = join(home, "Desktop/MiniSkydive");
  const desktopPython = join(desktop, ".venv/bin/python");
  const desktopConfig = join(desktop, "config.toml");
  if ((await exists(desktopPython)) && (await exists(desktopConfig))) {
    return { python: desktopPython, root: desktop, config: desktopConfig };
  }
  return null;
}

function spawnDefaultListener(
  runtime: WakeRuntime,
  modelDir: string,
  words: string[],
  onEvent: (event: WakeProcessEvent) => void,
  onExit: () => void,
): WakeListenerHandle {
  const child = spawn(
    runtime.python,
    [
      "-B",
      LISTENER_SCRIPT,
      "--model-dir",
      modelDir,
      "--keywords",
      JSON.stringify(words),
    ],
    {
      cwd: runtime.root,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let buffer = "";
  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith(EVENT_PREFIX)) return;
    try {
      const event = JSON.parse(trimmed.slice(EVENT_PREFIX.length)) as WakeProcessEvent;
      if (event && typeof event.event === "string") onEvent(event);
    } catch {
      // Ignore malformed lines.
    }
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      handleLine(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  });
  // Drain stderr (so a chatty child never blocks on a full pipe) and surface real failures
  // in the backend log; transcript lines stay private to the child.
  child.stderr.setEncoding("utf8");
  let errBuffer = "";
  const handleStderr = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.includes("[WAKE] fired word=")) return;
    console.error(`[voice-wake] ${trimmed}`);
  };
  child.stderr.on("data", (chunk: string) => {
    errBuffer += chunk;
    let index = errBuffer.indexOf("\n");
    while (index >= 0) {
      handleStderr(errBuffer.slice(0, index));
      errBuffer = errBuffer.slice(index + 1);
      index = errBuffer.indexOf("\n");
    }
  });
  child.on("error", (error) => {
    console.error(`[voice-wake] listener failed to start: ${error.message}`);
    onExit();
  });
  child.on("exit", () => onExit());
  return {
    kill() {
      try {
        child.stdin.end();
      } catch {
        // already closed
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
      // A wedged child must not outlive the app that owns it.
      const force = setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }, 1500);
      force.unref?.();
    },
  };
}

export class VoiceWakeService {
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly backendBase: string;
  private readonly prefs: SkydivePrefs;
  private readonly fixedBundleId?: string;
  private readonly fixedAppPath?: string | null;
  private readonly dataRoot?: string;
  private readonly pollMs: number;
  private readonly cooldownMs: number;
  private readonly wakeWaitMs: number;
  private readonly initialDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly findRuntime: () => Promise<WakeRuntime | null>;
  private readonly findModelDir: () => Promise<string | null>;
  private readonly openApp: () => Promise<void>;
  private readonly spawnListener: typeof spawnDefaultListener;

  private listener: WakeListenerHandle | null = null;
  private listeningSignature = "";
  private listeningWords: string[] = [];
  private targets: VoiceWakeTarget[] = [];
  private paused = false;
  private skyWord = "";
  private skyQuietedFor = "";
  private status: VoiceWakeStatus = { state: "idle", words: [] };
  private readonly subscribers = new Set<(event: VoiceWakeEvent) => void>();
  private timer: NodeJS.Timeout | null = null;
  private kickoff: NodeJS.Timeout | null = null;
  private closed = false;
  private ticking = false;
  private dirty = false;
  private launching = false;
  private lastWakeAt = 0;
  private readonly exitHook = () => this.killListener();

  constructor(options: VoiceWakeOptions = {}) {
    this.home = options.home ?? homedir();
    this.platform = options.platform ?? process.platform;
    this.backendBase = (options.backendBase ?? DEFAULT_BACKEND).replace(/\/$/, "");
    this.prefs = options.prefs ?? MAC_PREFS;
    this.fixedBundleId = options.bundleId;
    this.fixedAppPath = options.appPath;
    this.dataRoot = options.dataRoot;
    this.pollMs = options.pollMs ?? 2500;
    this.cooldownMs = options.cooldownMs ?? 6000;
    this.wakeWaitMs = options.wakeWaitMs ?? 30000;
    this.initialDelayMs = options.initialDelayMs ?? 3000;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.findRuntime =
      options.findRuntime ?? (() => findWakeRuntime(this.home, this.fixedAppPath));
    this.findModelDir =
      options.findModelDir ?? (() => findWakeModelDir(this.home, this.dataRoot));
    this.openApp = options.openApp ?? (() => openSkydive(this.home));
    this.spawnListener = options.spawnListener ?? spawnDefaultListener;
  }

  start(): void {
    if (this.timer || this.kickoff || this.closed) return;
    process.once("exit", this.exitHook);
    // Let the window paint first: a Python listener starting at the same instant competes
    // with the first screen for disk and CPU and makes LivingBot look slow to open.
    const kickoff = setTimeout(() => {
      if (this.closed || this.timer) return;
      this.timer = setInterval(() => void this.tick(), this.pollMs);
      this.timer.unref?.();
      void this.tick();
    }, this.initialDelayMs);
    kickoff.unref?.();
    this.kickoff = kickoff;
  }

  stop(): void {
    this.closed = true;
    if (this.kickoff) {
      clearTimeout(this.kickoff);
      this.kickoff = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    process.removeListener("exit", this.exitHook);
    this.killListener();
    this.subscribers.clear();
  }

  /** The page tells the backend which Bots want wake words and whether listening is paused. */
  configure(input: { bots: readonly VoiceWakeTarget[]; paused?: boolean }): VoiceWakeStatus {
    this.targets = input.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      aliases: [...(bot.aliases ?? [])],
    }));
    this.paused = Boolean(input.paused);
    if (this.ticking) this.dirty = true;
    else void this.tick();
    return this.snapshot();
  }

  snapshot(): VoiceWakeStatus {
    return { ...this.status, words: [...this.status.words] };
  }

  subscribe(listener: (event: VoiceWakeEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  /** Reconcile: listen locally iff there are wake words, listening is not paused, and the runtime is present. */
  async tick(): Promise<void> {
    if (this.closed || this.ticking) return;
    this.ticking = true;
    this.dirty = false;
    try {
      if (this.platform !== "darwin") {
        this.killListener();
        this.setStatus("idle", []);
        return;
      }
      const botWords = wakeKeywords(this.targets);
      const skyWord = await this.resolveSkyWord();
      this.skyWord = skyWord;
      const words = [...botWords];
      if (skyWord && !words.some((word) => word.toLowerCase() === skyWord.toLowerCase())) {
        words.push(skyWord);
      }
      if (this.paused || words.length === 0) {
        this.killListener();
        this.setStatus("idle", []);
        return;
      }
      const modelDir = await this.findModelDir();
      if (!modelDir) {
        this.killListener();
        this.setStatus("unavailable", words, "缺少本地唤醒模型");
        return;
      }
      const signature = `${modelDir}\u0000${words.join("\u0000")}`;
      if (this.listener && this.listeningSignature === signature) return;
      const runtime = await this.findRuntime();
      if (!runtime) {
        this.killListener();
        this.setStatus("unavailable", words, "未找到 MiniSkydive 的本地语音运行时");
        return;
      }
      this.killListener();
      this.startListener(runtime, modelDir, words, signature);
    } finally {
      this.ticking = false;
      if (this.dirty && !this.closed) {
        this.dirty = false;
        void this.tick();
      }
    }
  }

  /**
   * MiniSkydive's own standby gate is switched on from its preferences. LivingBot takes the word
   * over, so while MiniSkydive is attached its in-memory gate is turned off (it is not written to
   * disk; MiniSkydive brings its setting back the next time it starts).
   */
  private async resolveSkyWord(): Promise<string> {
    if (this.paused) return "";
    const appPath = await this.resolveAppPath();
    if (!appPath) return "";
    const bundleId = await this.resolveBundleId(appPath);
    const [enabledRaw, wordRaw] = await Promise.all([
      this.prefs.get(bundleId, PREF_WAKE_ENABLED),
      this.prefs.get(bundleId, PREF_WAKE_WORD),
    ]);
    if (!flagValue(enabledRaw)) {
      this.skyQuietedFor = "";
      return "";
    }
    const word = (wordRaw?.trim() || DEFAULT_SKYDIVE_WORD).slice(0, 60);
    if (await this.appConnected()) await this.quietSkydiveStandby(word);
    else this.skyQuietedFor = "";
    return word;
  }

  private async quietSkydiveStandby(word: string): Promise<void> {
    if (this.skyQuietedFor === word) return;
    this.skyQuietedFor = word;
    try {
      const response = await this.fetchImpl(`${this.backendBase}/v1/config`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wake_enabled: false }),
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) await response.body?.cancel().catch(() => undefined);
      else await response.body?.cancel().catch(() => undefined);
    } catch {
      this.skyQuietedFor = "";
    }
  }

  private setStatus(state: VoiceWakeState, words: string[], error?: string): void {
    this.status = error ? { state, words, error } : { state, words };
  }

  private startListener(
    runtime: WakeRuntime,
    modelDir: string,
    words: string[],
    signature: string,
  ): void {
    this.listeningWords = [...words];
    this.setStatus("starting", words);
    const handle = this.spawnListener(
      runtime,
      modelDir,
      words,
      (event) => this.handleProcessEvent(event),
      () => {
        if (this.listener !== handle) return;
        this.listener = null;
        this.listeningSignature = "";
        if (this.status.state !== "error") {
          this.setStatus("idle", this.listeningWords);
        }
      },
    );
    this.listener = handle;
    this.listeningSignature = signature;
  }

  private handleProcessEvent(event: WakeProcessEvent): void {
    if (event.event === "ready") {
      this.setStatus("listening", this.listeningWords);
      return;
    }
    if (event.event === "error") {
      this.setStatus("error", this.listeningWords, event.message || "本地唤醒模型不可用");
      return;
    }
    if (event.event === "wake" && typeof event.word === "string" && event.word.trim()) {
      void this.handleWake(event.word.trim());
    }
  }

  private async handleWake(word: string): Promise<void> {
    if (this.skyWord && word.toLowerCase() === this.skyWord.toLowerCase()) {
      const now = Date.now();
      if (this.launching || now - this.lastWakeAt < this.cooldownMs) return;
      this.lastWakeAt = now;
      this.launching = true;
      try {
        await this.openApp();
        await this.wakeSession(word, "");
      } catch {
        // The next tick keeps the listener running so the user can try again.
      } finally {
        this.launching = false;
      }
      return;
    }
    for (const listener of [...this.subscribers]) {
      try {
        listener({ type: "wake", word });
      } catch {
        // A broken subscriber must not stop other pages from waking.
      }
    }
  }

  private killListener(): void {
    if (!this.listener) return;
    const handle = this.listener;
    this.listener = null;
    this.listeningSignature = "";
    this.listeningWords = [];
    handle.kill();
  }

  /** MiniSkydive boots asynchronously; keep asking its session to leave standby until it does. */
  private async wakeSession(heard: string, remainder: string): Promise<boolean> {
    const deadline = Date.now() + this.wakeWaitMs;
    for (;;) {
      try {
        const response = await this.fetchImpl(`${this.backendBase}/v1/wake`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ heard, remainder }),
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok) {
          const body = (await response.json()) as { woken?: unknown };
          if (typeof body.woken === "number" && body.woken > 0) return true;
        } else {
          await response.body?.cancel().catch(() => undefined);
        }
      } catch {
        // Brain not up yet.
      }
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  /**
   * True only when MiniSkydive's brain is up AND the companion app is attached to it.
   * A crashed/force-quit app can leave its Python brain running with no session; that brain
   * does not listen to the mic, so the local listener still has to cover it.
   */
  private async appConnected(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.backendBase}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return false;
      }
      const body = (await response.json()) as { active_sessions?: unknown };
      if (typeof body.active_sessions === "number") return body.active_sessions > 1;
      return true;
    } catch {
      return false;
    }
  }

  private async resolveAppPath(): Promise<string | null> {
    if (this.fixedAppPath !== undefined) return this.fixedAppPath;
    return skydiveAppPath(this.home);
  }

  private async resolveBundleId(appPath: string): Promise<string> {
    if (this.fixedBundleId) return this.fixedBundleId;
    try {
      const { stdout } = await run("/usr/libexec/PlistBuddy", [
        "-c",
        "Print :CFBundleIdentifier",
        join(appPath, "Contents", "Info.plist"),
      ]);
      return stdout.trim() || DEFAULT_BUNDLE_ID;
    } catch {
      return DEFAULT_BUNDLE_ID;
    }
  }
}
