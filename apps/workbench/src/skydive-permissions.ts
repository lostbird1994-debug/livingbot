/**
 * MiniSkydive runs its computer-use tools in its own Python process: either the desktops
 * app's brain behind `127.0.0.1:8790`, or the MCP server the kernel starts from the
 * `miniskydive` MCP entry in the kernel config. macOS grants Accessibility and Screen
 * Recording per process, so these are not LivingBot's own grants and must be checked and
 * requested in that interpreter instead of through Electron's systemPreferences.
 */
import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const DAEMON = "http://127.0.0.1:8790";
const CACHE_MS = 4_000;
const PROBE_TIMEOUT_MS = 5_000;

/** Runs inside MiniSkydive's Python interpreter: probes or asks for its own grants. */
const PROBE_SCRIPT = `
import json
import sys

kind = sys.argv[1] if len(sys.argv) > 1 else "check"
out = {}
if kind == "check":
    try:
        import ApplicationServices as AS
        out["accessibility"] = bool(AS.AXIsProcessTrusted())
    except Exception as error:
        out["accessibilityError"] = str(error)
    try:
        import Quartz
        out["screenRecording"] = bool(Quartz.CGPreflightScreenCaptureAccess())
    except Exception as error:
        out["screenError"] = str(error)
elif kind == "accessibility":
    try:
        import ApplicationServices as AS
        key = getattr(AS, "kAXTrustedCheckOptionPrompt", "AXTrustedCheckOptionPrompt")
        out["accessibility"] = bool(AS.AXIsProcessTrustedWithOptions({key: True}))
    except Exception as error:
        out["error"] = str(error)
elif kind == "screenRecording":
    try:
        import Quartz
        if not Quartz.CGPreflightScreenCaptureAccess():
            Quartz.CGRequestScreenCaptureAccess()
        out["screenRecording"] = bool(Quartz.CGPreflightScreenCaptureAccess())
    except Exception as error:
        out["error"] = str(error)
print(json.dumps(out))
`;

export type SkydivePermissionKind = "accessibility" | "screenRecording";

/** System Settings privacy panes that can be opened on the user's behalf. */
export type SkydiveSettingsPane = SkydivePermissionKind | "microphone";

const PANE_URLS: Record<SkydiveSettingsPane, string> = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
};

export type SkydivePermissionsView = {
  available: boolean;
  /** Which process answered: the running desktop brain, or a probe of the MCP interpreter. */
  source?: "daemon" | "process";
  accessibility: boolean | null;
  screenRecording: boolean | null;
};

type RuntimePermissions = { accessibility: boolean; screenRecording: boolean };

type SkydivePermissionsOptions = {
  kernelConfigPath: string;
  home?: string;
  platform?: NodeJS.Platform;
  cacheMs?: number;
  now?: () => number;
  resolvePython?: () => Promise<string | null>;
  readDaemon?: () => Promise<RuntimePermissions | null>;
  runProbe?: (
    python: string,
    mode: SkydivePermissionKind | "check",
  ) => Promise<Record<string, unknown>>;
  openPane?: (url: string) => Promise<void>;
};

const UNAVAILABLE: SkydivePermissionsView = {
  available: false,
  accessibility: null,
  screenRecording: null,
};

export class SkydivePermissions {
  private readonly kernelConfigPath: string;
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly cacheMs: number;
  private readonly now: () => number;
  private readonly probeRunner: (
    python: string,
    mode: SkydivePermissionKind | "check",
  ) => Promise<Record<string, unknown>>;
  private readonly daemonReader: () => Promise<RuntimePermissions | null>;
  private readonly pythonResolver: () => Promise<string | null>;
  private readonly paneOpener: (url: string) => Promise<void>;
  private cached?: { at: number; view: SkydivePermissionsView };

  constructor(options: SkydivePermissionsOptions) {
    this.kernelConfigPath = options.kernelConfigPath;
    this.home = options.home ?? homedir();
    this.platform = options.platform ?? process.platform;
    this.cacheMs = options.cacheMs ?? CACHE_MS;
    this.now = options.now ?? Date.now;
    this.probeRunner = options.runProbe ?? ((python, mode) => this.runProbe(python, mode));
    this.daemonReader = options.readDaemon ?? (() => this.readDaemon());
    this.pythonResolver = options.resolvePython ?? (() => this.resolvePython());
    this.paneOpener = options.openPane ?? ((url) => run("/usr/bin/open", [url]).then(() => undefined));
  }

  /** The interpreter the kernel uses for the `miniskydive` MCP server, else MiniSkydive's brain. */
  private async resolvePython(): Promise<string | null> {
    try {
      const config = JSON.parse(await readFile(this.kernelConfigPath, "utf8")) as {
        mcp?: { servers?: Record<string, { command?: unknown }> };
        mcpServers?: Record<string, { command?: unknown }>;
      };
      const entry = config.mcp?.servers?.miniskydive ?? config.mcpServers?.miniskydive;
      if (typeof entry?.command === "string" && (await exists(entry.command))) return entry.command;
    } catch {
      // No kernel config yet, or no MiniSkydive MCP entry.
    }
    try {
      const record = JSON.parse(
        await readFile(
          join(this.home, "Library/Application Support/Skydive-Agent/brain.json"),
          "utf8",
        ),
      ) as { python?: unknown };
      if (typeof record.python === "string" && (await exists(record.python))) return record.python;
    } catch {
      // MiniSkydive has not registered a local runtime.
    }
    return null;
  }

  private async readDaemon(): Promise<RuntimePermissions | null> {
    try {
      const response = await fetch(`${DAEMON}/v1/device`, {
        signal: AbortSignal.timeout(700),
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        permissions?: { accessibility?: unknown; screen_recording?: unknown };
      };
      const accessibility = payload.permissions?.accessibility;
      const screenRecording = payload.permissions?.screen_recording;
      if (typeof accessibility !== "boolean" || typeof screenRecording !== "boolean") return null;
      return { accessibility, screenRecording };
    } catch {
      return null;
    }
  }

  private async runProbe(
    python: string,
    mode: SkydivePermissionKind | "check",
  ): Promise<Record<string, unknown>> {
    const { stdout } = await run(python, ["-c", PROBE_SCRIPT, mode], {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
    });
    const lines = stdout.trim().split("\n");
    return JSON.parse(lines[lines.length - 1] ?? "{}") as Record<string, unknown>;
  }

  async read(fresh = false): Promise<SkydivePermissionsView> {
    if (this.platform !== "darwin") return UNAVAILABLE;
    const now = this.now();
    if (!fresh && this.cached && now - this.cached.at < this.cacheMs) return this.cached.view;
    const view = await this.check();
    this.cached = { at: now, view };
    return view;
  }

  private async check(): Promise<SkydivePermissionsView> {
    // The MCP bridge hands actions to the running brain first, so its grants are the ones
    // that matter while it is up. Without it the kernel's own Python executes, so probe that.
    const daemon = await this.daemonReader();
    if (daemon) return { available: true, source: "daemon", ...daemon };
    const python = await this.pythonResolver();
    if (!python) return UNAVAILABLE;
    try {
      const result = await this.probeRunner(python, "check");
      const accessibility = typeof result.accessibility === "boolean" ? result.accessibility : null;
      const screenRecording =
        typeof result.screenRecording === "boolean" ? result.screenRecording : null;
      if (accessibility === null && screenRecording === null) return UNAVAILABLE;
      return { available: true, source: "process", accessibility, screenRecording };
    } catch {
      return UNAVAILABLE;
    }
  }

  /** Raises the system prompt from MiniSkydive's own interpreter for one grant. */
  async request(kind: SkydivePermissionKind): Promise<{ ok: boolean }> {
    if (this.platform !== "darwin") return { ok: false };
    this.cached = undefined;
    const python = await this.pythonResolver();
    if (!python) return { ok: false };
    try {
      await this.probeRunner(python, kind);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /** Opens the matching System Settings privacy pane (used for grants only the app can ask for). */
  async openSettings(pane: SkydiveSettingsPane): Promise<{ ok: boolean }> {
    if (this.platform !== "darwin") return { ok: false };
    try {
      await this.paneOpener(PANE_URLS[pane]);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
