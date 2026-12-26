import { execFileSync } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type RuntimePaths = {
  root: string;
  home: string;
  state: string;
  config: string;
  workspaces: string;
  logs: string;
  temporary: string;
};

export function containsPath(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function runtimePaths(
  root = join(homedir(), "Library", "Application Support", "LivingBot 2"),
): RuntimePaths {
  if (!isAbsolute(root)) throw new Error("The data directory must be absolute");
  const canonical = resolve(root);
  if (canonical === sep || canonical === homedir())
    throw new Error("The data directory must be application-specific");
  return {
    root: canonical,
    home: join(canonical, "kernel-home"),
    state: join(canonical, "kernel-state"),
    config: join(canonical, "kernel-config.json"),
    workspaces: join(canonical, "workspaces"),
    logs: join(canonical, "logs"),
    temporary: join(canonical, "temporary"),
  };
}

export async function preparePaths(
  paths: RuntimePaths,
  protectedRoots: string[] = [],
): Promise<void> {
  for (const protectedRoot of protectedRoots) {
    if (containsPath(protectedRoot, paths.root) || containsPath(paths.root, protectedRoot)) {
      throw new Error("The new data directory overlaps a protected previous-version directory");
    }
  }
  await mkdir(paths.root, { recursive: true, mode: 0o700 });
  const actual = await realpath(paths.root);
  for (const protectedRoot of protectedRoots) {
    const protectedActual = await realpath(protectedRoot).catch(() => resolve(protectedRoot));
    if (containsPath(protectedActual, actual) || containsPath(actual, protectedActual)) {
      throw new Error(
        "The new data directory resolves into a protected previous-version directory",
      );
    }
  }
  for (const dir of [paths.home, paths.state, paths.workspaces, paths.logs, paths.temporary]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const target = await realpath(dir);
    if (!containsPath(actual, target))
      throw new Error("An application directory escapes the data root");
  }
}

const PROXY_URL_KEYS = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]);

/** A TCP connect check so a proxy that is enabled in System Settings but no longer running is skipped. */
export function proxyEndpointReachable(host: string, port: string): boolean {
  try {
    execFileSync("/usr/bin/nc", ["-z", "-w", "1", host, port], { timeout: 1_500, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Drop proxy variables whose endpoint refuses connections. A dead system proxy is worse than no
 * proxy: every model and network request fails with ECONNREFUSED until the app restarts.
 */
export function dropUnreachableProxyEnv(
  env: Record<string, string>,
  reachable: (host: string, port: string) => boolean = proxyEndpointReachable,
): Record<string, string> {
  const cache = new Map<string, boolean>();
  const isReachable = (url: string): boolean => {
    let host: string;
    let port: string;
    try {
      const parsed = new URL(url);
      host = parsed.hostname;
      port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    } catch {
      return true;
    }
    if (!host || !port) return true;
    const key = `${host}:${port}`;
    const known = cache.get(key);
    if (known !== undefined) return known;
    const result = reachable(host, port);
    cache.set(key, result);
    return result;
  };
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (PROXY_URL_KEYS.has(key.toUpperCase()) && !isReachable(value)) continue;
    kept[key] = value;
  }
  const hasProxy = Object.keys(kept).some((key) => PROXY_URL_KEYS.has(key.toUpperCase()));
  return hasProxy ? kept : {};
}

/**
 * Reads macOS system-level proxy settings from `scutil --proxy` and returns them as env vars.
 * Returns an empty object on non-macOS platforms, when scutil is unavailable, or when no proxy
 * is configured. Result is intentionally not cached: `runtimeEnvironment` is called once at
 * startup, so the overhead is negligible and test isolation is simpler.
 */
function proxyEnvFromSystem(): Record<string, string> {
  if (process.platform !== "darwin") return {};
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], { timeout: 3_000, encoding: "utf8" });
    const result: Record<string, string> = {};
    const field = (name: string) => out.match(new RegExp(`${name}\\s*:\\s*(\\S+)`))?.[1];
    const enabled = (name: string) => field(`${name}Enable`) === "1";
    if (enabled("HTTPS")) {
      const h = field("HTTPSProxy"),
        p = field("HTTPSPort");
      if (h && p) {
        result.HTTPS_PROXY = `http://${h}:${p}`;
        result.https_proxy = result.HTTPS_PROXY;
      }
    }
    if (enabled("HTTP")) {
      const h = field("HTTPProxy"),
        p = field("HTTPPort");
      if (h && p) {
        result.HTTP_PROXY = `http://${h}:${p}`;
        result.http_proxy = result.HTTP_PROXY;
      }
    }
    if (enabled("SOCKS")) {
      const h = field("SOCKSProxy"),
        p = field("SOCKSPort");
      if (h && p) {
        result.ALL_PROXY = `socks5://${h}:${p}`;
        result.all_proxy = result.ALL_PROXY;
      }
    }
    const exc = out.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/s);
    if (exc) {
      const list = [...exc[1]!.matchAll(/:\s*(\S+)/g)].map((m) => m[1]!).join(",");
      if (list) {
        result.NO_PROXY = list;
        result.no_proxy = list;
      }
    }
    return dropUnreachableProxyEnv(result);
  } catch {
    return {};
  }
}

export function runtimeEnvironment(paths: RuntimePaths): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    HOME: paths.home,
    TMPDIR: paths.temporary,
    OPENCLAW_HOME: paths.home,
    OPENCLAW_STATE_DIR: paths.state,
    OPENCLAW_CONFIG_PATH: paths.config,
    OPENCLAW_NO_RESPAWN: "1",
    // Channels are managed per Bot through the channel connectors UI, so the
    // Gateway must start the configured channel accounts at boot.
    OPENCLAW_DISABLE_BONJOUR: "1",
    OPENCLAW_EXEC_SHELL_SNAPSHOT: "0",
  };
  for (const key of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // Forward proxy vars so the OpenClaw kernel and the shell commands it spawns can reach the
  // internet. The desktop app is typically launched from the Dock (not a terminal), so proxy
  // vars set in ~/.zshrc are absent from process.env — they must come from the macOS system
  // proxy instead (see proxyEnvFromSystem below).
  const proxyKeys = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
  ];
  let inheritedAny = false;
  for (const key of proxyKeys) {
    if (process.env[key]) {
      env[key] = process.env[key];
      inheritedAny = true;
    }
  }
  if (!inheritedAny) {
    // No proxy vars in process.env — fall back to macOS system proxy settings.
    const system = proxyEnvFromSystem();
    for (const [key, value] of Object.entries(system)) {
      env[key] = value;
    }
  }
  return env;
}
