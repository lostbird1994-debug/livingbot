import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { resetMacosSystemProxyCache } from "./macos-system-proxy.js";
import {
  hostCommandEnvironment,
  sandboxCommandArgv,
  sandboxCommandEnvironment,
} from "./sandbox-command-environment.js";

describe("sandbox command environment", () => {
  it("removes inherited and request values without mutating either input", () => {
    const inherited = { FAILED: "fake-host", HOST_ONLY: "fake-host-only" };
    const request = {
      env: { FAILED: "fake-space", GOOD: "fake-bot" },
      unsetEnv: ["FAILED"],
    };
    expect(sandboxCommandEnvironment(request, inherited)).toEqual({
      HOST_ONLY: "fake-host-only",
      GOOD: "fake-bot",
    });
    expect(inherited.FAILED).toBe("fake-host");
    expect(request.env.FAILED).toBe("fake-space");
  });

  it("removes differently cased inherited names on Windows", () => {
    vi.stubGlobal("process", { ...process, platform: "win32" });
    try {
      expect(
        sandboxCommandEnvironment(
          { env: { FAILED: "fake-space" }, unsetEnv: ["FAILED"] },
          { Failed: "fake-host", GOOD: "fake-good" },
        ),
      ).toEqual({ GOOD: "fake-good" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Linux command translation removes variables after the SDK overlay", () => {
    const argv = sandboxCommandArgv({
      argv: [
        process.execPath,
        "-e",
        "process.exit(Object.hasOwn(process.env, 'FAILED') || process.env.GOOD !== 'fake-bot' ? 1 : 0)",
      ],
      unsetEnv: ["FAILED"],
    });
    const result = spawnSync(argv[0]!, argv.slice(1), {
      env: { ...process.env, FAILED: "fake-overlay", GOOD: "fake-bot" },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.length + result.stderr.length).toBe(0);
    expect(sandboxCommandArgv({ argv: ["ls"], unsetEnv: [] })).toEqual(["ls"]);
  });
});

describe("hostCommandEnvironment", () => {
  it("passes through proxy vars from inherited env", () => {
    const env = hostCommandEnvironment(
      { env: {}, unsetEnv: [] },
      { HTTPS_PROXY: "http://proxy.example.com:8080", PATH: "/usr/bin" },
    );
    expect(env["HTTPS_PROXY"]).toBe("http://proxy.example.com:8080");
  });

  it("strips backend-internal vars from inherited env", () => {
    const env = hostCommandEnvironment(
      { env: {}, unsetEnv: [] },
      {
        PATH: "/usr/bin",
        NODE_ENV: "production",
        OPENROUTER_API_KEY: "sk-secret",
        DATABASE_URL: "postgres://...",
      },
    );
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["NODE_ENV"]).toBeUndefined();
    expect(env["OPENROUTER_API_KEY"]).toBeUndefined();
    expect(env["DATABASE_URL"]).toBeUndefined();
  });

  it("does not call system proxy when inherited env already has a proxy var", () => {
    resetMacosSystemProxyCache();
    // Providing HTTPS_PROXY means the fallback should be skipped entirely.
    const env = hostCommandEnvironment(
      { env: {}, unsetEnv: [] },
      { HTTPS_PROXY: "http://inherited.example.com:3128", PATH: "/usr/bin" },
    );
    expect(env["HTTPS_PROXY"]).toBe("http://inherited.example.com:3128");
  });

  it("does not throw on non-macOS (system proxy returns empty)", () => {
    resetMacosSystemProxyCache();
    // On Linux the system proxy helper returns {}; hostCommandEnvironment must still work.
    expect(() =>
      hostCommandEnvironment({ env: {}, unsetEnv: [] }, { PATH: "/usr/bin" }),
    ).not.toThrow();
  });
});
