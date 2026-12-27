import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SkydivePermissions } from "./skydive-permissions.ts";

async function tempHome() {
  return mkdtemp(join(tmpdir(), "livingbot-skydive-permissions-"));
}

test("reads the running brain's grants when MiniSkydive's daemon answers", async () => {
  const home = await tempHome();
  const permissions = new SkydivePermissions({
    kernelConfigPath: join(home, "kernel-config.json"),
    home,
    platform: "darwin",
    readDaemon: async () => ({ accessibility: false, screenRecording: true }),
    resolvePython: async () => "/not/used",
    runProbe: async () => assert.fail("probe must not run while the daemon answers"),
  });
  assert.deepEqual(await permissions.read(), {
    available: true,
    source: "daemon",
    accessibility: false,
    screenRecording: true,
  });
});

test("probes the interpreter from the miniskydive MCP entry when the daemon is down", async () => {
  const home = await tempHome();
  const python = join(home, "python3");
  await writeFile(python, "");
  const kernelConfigPath = join(home, "kernel-config.json");
  await writeFile(
    kernelConfigPath,
    JSON.stringify({
      mcp: {
        servers: { miniskydive: { command: python, args: ["-m", "skydive_agent.mcp_server"] } },
      },
    }),
  );
  const probed: string[] = [];
  const permissions = new SkydivePermissions({
    kernelConfigPath,
    home,
    platform: "darwin",
    readDaemon: async () => null,
    runProbe: async (path, mode) => {
      probed.push(`${path}:${mode}`);
      return { accessibility: true, screenRecording: false };
    },
  });
  assert.deepEqual(await permissions.read(), {
    available: true,
    source: "process",
    accessibility: true,
    screenRecording: false,
  });
  assert.deepEqual(probed, [`${python}:check`]);
});

test("falls back to MiniSkydive's registered brain interpreter", async () => {
  const home = await tempHome();
  const python = join(home, "brain-python");
  await writeFile(python, "");
  await mkdir(join(home, "Library/Application Support/Skydive-Agent"), { recursive: true });
  await writeFile(
    join(home, "Library/Application Support/Skydive-Agent/brain.json"),
    JSON.stringify({ python, root: home }),
  );
  const permissions = new SkydivePermissions({
    kernelConfigPath: join(home, "missing-config.json"),
    home,
    platform: "darwin",
    readDaemon: async () => null,
    runProbe: async (path, mode) => {
      assert.equal(path, python);
      assert.equal(mode, "check");
      return { accessibility: false, screenRecording: false };
    },
  });
  assert.equal((await permissions.read()).available, true);
});

test("reports unavailable when MiniSkydive has no local runtime", async () => {
  const home = await tempHome();
  const permissions = new SkydivePermissions({
    kernelConfigPath: join(home, "kernel-config.json"),
    home,
    platform: "darwin",
    readDaemon: async () => null,
  });
  assert.deepEqual(await permissions.read(), {
    available: false,
    accessibility: null,
    screenRecording: null,
  });
});

test("asks the same interpreter for a missing grant and drops the cached answer", async () => {
  const home = await tempHome();
  const calls: string[] = [];
  const permissions = new SkydivePermissions({
    kernelConfigPath: join(home, "kernel-config.json"),
    home,
    platform: "darwin",
    readDaemon: async () => null,
    resolvePython: async () => "/MiniSkydive/python",
    runProbe: async (_path, mode) => {
      calls.push(mode);
      return mode === "check"
        ? { accessibility: false, screenRecording: true }
        : { accessibility: true };
    },
  });
  assert.equal((await permissions.read()).accessibility, false);
  assert.deepEqual(await permissions.request("accessibility"), { ok: true });
  assert.deepEqual(calls, ["check", "accessibility"]);
  assert.equal((await permissions.read()).accessibility, false);
  assert.equal(calls.length, 3);
});

test("a fresh read skips the cache, and openSettings opens the matching privacy pane", async () => {
  const home = await tempHome();
  let granted = false;
  const opened: string[] = [];
  const permissions = new SkydivePermissions({
    kernelConfigPath: join(home, "kernel-config.json"),
    home,
    platform: "darwin",
    cacheMs: 60_000,
    readDaemon: async () => null,
    resolvePython: async () => "/MiniSkydive/python",
    runProbe: async () => ({ accessibility: granted, screenRecording: false }),
    openPane: async (url) => {
      opened.push(url);
    },
  });
  assert.equal((await permissions.read()).accessibility, false);
  granted = true;
  assert.equal((await permissions.read()).accessibility, false);
  assert.equal((await permissions.read(true)).accessibility, true);
  assert.deepEqual(await permissions.openSettings("microphone"), { ok: true });
  assert.deepEqual(await permissions.openSettings("screenRecording"), { ok: true });
  assert.deepEqual(opened, [
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  ]);
});
