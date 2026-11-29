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
    return (cachedResult = parseScutilProxy(out));
  } catch {
    return (cachedResult = {});
  }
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
