/**
 * Voice wake while LivingBot is open and MiniSkydive is closed.
 *
 * Voice wake normally lives inside MiniSkydive's standby mode, so it only hears anything while
 * that app runs. When the user keeps MiniSkydive closed but LivingBot open, this watcher runs a
 * tiny offline listener child process (the same local VAD + SenseVoice gate) and, on hearing the
 * wake word, launches MiniSkydive and tells its desktop session to start listening (optionally
 * with the rest of the utterance as the first command).
 *
 * While MiniSkydive's brain is reachable the watcher stays silent: MiniSkydive does its own
 * standby listening then, so the mic is never captured twice.
 */
import { execFile, spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { openSkydive, skydiveAppPath } from "./skydive.ts";
import { MAC_PREFS, type SkydivePrefs } from "./skydive-settings.ts";

const run = promisify(execFile);

const DEFAULT_BACKEND = "http://127.0.0.1:8790";
const DEFAULT_BUNDLE_ID = "ai.miniskydive.app";
const DEFAULT_WORD = "Sky";
const PREF_WAKE_ENABLED = "ms.saved.wakeEnabled";
const PREF_WAKE_WORD = "ms.saved.wakeWord";
const EVENT_PREFIX = "WAKE_EVENT ";

/** Python + config that run MiniSkydive's brain, which also hosts the offline wake gate. */
export type WakeRuntime = { python: string; root: string; config: string };

export type WakeEvent = { event?: string; word?: string; heard?: string; remainder?: string };

export type WakeListenerHandle = { kill(): void };

export type WakeWatcherOptions = {
  home?: string;
  platform?: NodeJS.Platform;
  backendBase?: string;
  prefs?: SkydivePrefs;
  bundleId?: string;
  appPath?: string | null;
  /** How often the watcher reconciles "(wake on && brain down) → listen". */
  pollMs?: number;
  /** Minimum gap between two launches so one utterance cannot open the app twice. */
  cooldownMs?: number;
  /** How long a freshly launched MiniSkydive gets to connect and accept the wake. */
  wakeWaitMs?: number;
  /** Wait after LivingBot opens before the first reconciliation, so the UI never fights the listener for disk and CPU. */
  initialDelayMs?: number;
  fetch?: typeof fetch;
  findRuntime?: () => Promise<WakeRuntime | null>;
  openApp?: () => Promise<void>;
  spawnListener?: (
    runtime: WakeRuntime,
    word: string,
    onEvent: (event: WakeEvent) => void,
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
  word: string,
  onEvent: (event: WakeEvent) => void,
  onExit: () => void,
): WakeListenerHandle {
  const child = spawn(
    runtime.python,
    ["-B", "-m", "skydive_agent.wake_listen", "--config", runtime.config, "--word", word],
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
      const event = JSON.parse(trimmed.slice(EVENT_PREFIX.length)) as WakeEvent;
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
    if (!trimmed || trimmed.includes("[WAKE] heard=")) return;
    console.error(`[skydive-wake] ${trimmed}`);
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
    console.error(`[skydive-wake] listener failed to start: ${error.message}`);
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

export class SkydiveWakeWatcher {
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly backendBase: string;
  private readonly prefs: SkydivePrefs;
  private readonly fixedBundleId?: string;
  private readonly fixedAppPath?: string | null;
  private readonly pollMs: number;
  private readonly cooldownMs: number;
  private readonly wakeWaitMs: number;
  private readonly initialDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly findRuntime: () => Promise<WakeRuntime | null>;
  private readonly openApp: () => Promise<void>;
  private readonly spawnListener: typeof spawnDefaultListener;

  private listener: WakeListenerHandle | null = null;
  private listeningWord = "";
  private timer: NodeJS.Timeout | null = null;
  private kickoff: NodeJS.Timeout | null = null;
  private closed = false;
  private ticking = false;
  private launching = false;
  private lastWakeAt = 0;
  private readonly exitHook = () => this.killListener();

  constructor(options: WakeWatcherOptions = {}) {
    this.home = options.home ?? homedir();
    this.platform = options.platform ?? process.platform;
    this.backendBase = (options.backendBase ?? DEFAULT_BACKEND).replace(/\/$/, "");
    this.prefs = options.prefs ?? MAC_PREFS;
    this.fixedBundleId = options.bundleId;
    this.fixedAppPath = options.appPath;
    this.pollMs = options.pollMs ?? 2500;
    this.cooldownMs = options.cooldownMs ?? 6000;
    this.wakeWaitMs = options.wakeWaitMs ?? 30000;
    this.initialDelayMs = options.initialDelayMs ?? 3000;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.findRuntime =
      options.findRuntime ??
      (() => findWakeRuntime(this.home, this.fixedAppPath));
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
  }

  /** Reconcile: listen locally iff wake is enabled, MiniSkydive is installed and its brain is down. */
  async tick(): Promise<void> {
    if (this.closed || this.ticking || this.launching) return;
    this.ticking = true;
    try {
      if (this.platform !== "darwin") {
        this.killListener();
        return;
      }
      const appPath = await this.resolveAppPath();
      if (!appPath) {
        this.killListener();
        return;
      }
      const bundleId = await this.resolveBundleId(appPath);
      const [enabledRaw, wordRaw] = await Promise.all([
        this.prefs.get(bundleId, PREF_WAKE_ENABLED),
        this.prefs.get(bundleId, PREF_WAKE_WORD),
      ]);
      if (!flagValue(enabledRaw)) {
        this.killListener();
        return;
      }
      if (await this.appConnected()) {
        this.killListener();
        return;
      }
      const word = (wordRaw?.trim() || DEFAULT_WORD).slice(0, 60);
      if (this.listener && this.listeningWord === word) return;
      this.killListener();
      const runtime = await this.findRuntime();
      if (runtime) this.startListener(runtime, word);
    } finally {
      this.ticking = false;
    }
  }

  private startListener(runtime: WakeRuntime, word: string): void {
    const handle = this.spawnListener(
      runtime,
      word,
      (event) => void this.handleEvent(event),
      () => {
        if (this.listener === handle) {
          this.listener = null;
          this.listeningWord = "";
        }
      },
    );
    this.listener = handle;
    this.listeningWord = word;
  }

  private killListener(): void {
    if (!this.listener) return;
    const handle = this.listener;
    this.listener = null;
    this.listeningWord = "";
    handle.kill();
  }

  private async handleEvent(event: WakeEvent): Promise<void> {
    if (event.event !== "wake") return;
    const now = Date.now();
    if (this.launching || now - this.lastWakeAt < this.cooldownMs) return;
    this.lastWakeAt = now;
    this.launching = true;
    // Release the mic before MiniSkydive starts capturing it itself.
    this.killListener();
    try {
      await this.openApp();
      await this.wakeSession(event.heard || event.word || DEFAULT_WORD, event.remainder ?? "");
    } catch {
      // Next tick brings the local listener back so the user can try again.
    } finally {
      this.launching = false;
    }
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
