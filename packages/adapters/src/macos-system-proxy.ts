import { execFileSync } from "node:child_process";

type ProxyEnv = Record<string, string>;

let cachedResult: ProxyEnv | undefined;

/**
 * Reads macOS system-level proxy settings via `scutil --proxy` and returns them as env vars.
 *
 * Result is cached after the first call. Returns an empty object on non-macOS platforms, when
 * scutil is unavailable, or when no proxy is configured.
 *
 * This solves the common case where the desktop app is launched from the Dock (not a terminal),
 * so `process.env` does not contain the user's shell-configured proxy vars (`HTTPS_PROXY` etc.)
 * but the macOS system proxy is set via System Settings → Network → Proxies.
 */
export function macosSystemProxyEnv(): ProxyEnv {
  if (cachedResult !== undefined) return cachedResult;
  if (process.platform !== "darwin") return (cachedResult = {});
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], {
      timeout: 3_000,
      encoding: "utf8",
    });
    return (cachedResult = dropUnreachableProxyEnv(parseScutilProxy(out)));
  } catch {
    return (cachedResult = {});
  }
}

const PROXY_URL_KEYS = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]);

/** A TCP connect check so a proxy that is enabled in System Settings but no longer running is skipped. */
function proxyEndpointReachable(host: string, port: string): boolean {
  try {
    execFileSync("/usr/bin/nc", ["-z", "-w", "1", host, port], { timeout: 1_500, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Drop proxy variables whose endpoint refuses connections instead of breaking every command. */
export function dropUnreachableProxyEnv(
  env: ProxyEnv,
  reachable: (host: string, port: string) => boolean = proxyEndpointReachable,
): ProxyEnv {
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
  const kept: ProxyEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (PROXY_URL_KEYS.has(key.toUpperCase()) && !isReachable(value)) continue;
    kept[key] = value;
  }
  const hasProxy = Object.keys(kept).some((key) => PROXY_URL_KEYS.has(key.toUpperCase()));
  return hasProxy ? kept : {};
}

/** Exposed for testing without requiring scutil. */
export function parseScutilProxy(out: string): ProxyEnv {
  const result: ProxyEnv = {};

  function field(name: string): string | undefined {
    const m = out.match(new RegExp(`${name}\\s*:\\s*(\\S+)`));
    return m?.[1];
  }
  function enabled(name: string): boolean {
    return field(`${name}Enable`) === "1";
  }

  if (enabled("HTTPS")) {
    const host = field("HTTPSProxy");
    const port = field("HTTPSPort");
    if (host && port) {
      const url = `http://${host}:${port}`;
      result["HTTPS_PROXY"] = url;
      result["https_proxy"] = url;
    }
  }

  if (enabled("HTTP")) {
    const host = field("HTTPProxy");
    const port = field("HTTPPort");
    if (host && port) {
      const url = `http://${host}:${port}`;
      result["HTTP_PROXY"] = url;
      result["http_proxy"] = url;
    }
  }

  if (enabled("SOCKS")) {
    const host = field("SOCKSProxy");
    const port = field("SOCKSPort");
    if (host && port) {
      const url = `socks5://${host}:${port}`;
      result["ALL_PROXY"] = url;
      result["all_proxy"] = url;
    }
  }

  const exceptionsMatch = out.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/s);
  if (exceptionsMatch) {
    const exceptions = [...exceptionsMatch[1].matchAll(/:\s*(\S+)/g)].map((m) => m[1]);
    if (exceptions.length) {
      const noProxy = exceptions.join(",");
      result["NO_PROXY"] = noProxy;
      result["no_proxy"] = noProxy;
    }
  }

  return result;
}

/** For testing: reset the cache so the next call re-reads scutil (or the provided mock). */
export function resetMacosSystemProxyCache(): void {
  cachedResult = undefined;
}
