import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  buildSandboxProfile,
  canonicalForSandbox,
  materializeSandboxProfile,
  pruneSandboxProfiles,
  sandboxExecAvailable,
  setSandboxExecAvailableForTests,
} from "./sandbox-profile.ts";

async function workspace() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lb-sandbox-")));
  const ws = join(root, "ws");
  await mkdir(join(ws, "memory"), { recursive: true });
  await writeFile(join(ws, "MEMORY.md"), "private\n");
  await mkdir(join(ws, ".git"), { recursive: true });
  return { root, ws, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("owner profile starts deny-default, allows the workspace but protects metadata folders", async () => {
  const w = await workspace();
  try {
    const profile = buildSandboxProfile({
      tier: "owner",
      readable: [{ path: w.ws, kind: "dir" }],
      writable: [{ path: w.ws, kind: "dir" }],
      network: true,
    });
    assert.ok(profile.startsWith("(version 1)\n(deny default)"));
    // node/python need sysctl-read; HTTPS needs the trust agent; owner keeps network.
    assert.ok(profile.includes("(allow sysctl-read)"));
    assert.ok(profile.includes("(allow network-outbound)"));
    assert.ok(profile.includes("com.apple.TrustEvaluationAgent"));
    assert.ok(profile.includes("(deny system-fcntl (fcntl-command 80 110))"));
    assert.ok(profile.includes('(deny mach-lookup (xpc-service-name-prefix ""))'));
    for (const name of [".git", ".agents", ".codex", ".aws", ".openclaw"]) {
      assert.ok(
        profile.includes(`(require-not (subpath "${join(w.ws, name)}"))`),
        `expected exclusion for ${name}`,
      );
    }
    assert.ok(profile.includes(`(subpath "${w.ws}")`));
    assert.ok(profile.includes(`(deny file-write-unlink (require-all (literal "${w.ws}") (vnode-type DIRECTORY)))`));
  } finally {
    await w.cleanup();
  }
});

test("external profile has no network rules and keeps memory paths unreadable and unwritable", async () => {
  const w = await workspace();
  try {
    const memoryFile = join(w.ws, "MEMORY.md");
    const memoryDir = join(w.ws, "memory");
    const scratch = join(w.root, "scratch");
    await mkdir(scratch, { recursive: true });
    const profile = buildSandboxProfile({
      tier: "external",
      readable: [{ path: w.ws, kind: "dir" }],
      writable: [{ path: w.ws, kind: "dir" }],
      denyRead: [memoryFile, memoryDir],
      network: false,
    });
    assert.ok(!profile.includes("(allow network-outbound)"));
    assert.ok(!profile.includes("(allow network-inbound)"));
    assert.ok(!profile.includes("(allow network-bind"));
    assert.ok(!profile.includes("TrustEvaluationAgent"));
    // The deny rules come after the readable allow so they win.
    const readAllow = profile.indexOf("(allow file-read* file-test-existence file-map-executable file-read-metadata");
    const denyFile = profile.indexOf(`(deny file-read* (literal "${memoryFile}"))`);
    const denyDir = profile.indexOf(`(deny file-read* (subpath "${memoryDir}"))`);
    assert.ok(readAllow >= 0 && denyFile > readAllow && denyDir > readAllow);
    // Memory paths inside a writable root are carved out of the write allowance too.
    assert.ok(profile.includes(`(require-not (literal "${memoryFile}"))`));
    assert.ok(profile.includes(`(require-not (subpath "${memoryDir}"))`));
    assert.ok(profile.includes(`(require-not (subpath "${join(w.ws, ".git")}"))`));

    // Only paths actually inside the writable root are carved out of its write filter.
    const unrelated = join(homedir(), ".lb-unrelated-secret.txt");
    const withUnrelated = buildSandboxProfile({
      tier: "external",
      readable: [{ path: w.ws, kind: "dir" }],
      writable: [{ path: w.ws, kind: "dir" }],
      denyRead: [unrelated],
      network: false,
    });
    assert.ok(!withUnrelated.includes(`(require-not (literal "${unrelated}"))`));
    assert.ok(withUnrelated.includes(`(deny file-read* (literal "${unrelated}"))`));

    // denyWrite removes a single file from the write allowance.
    const keep = join(w.ws, "keep.md");
    const withDenyWrite = buildSandboxProfile({
      tier: "owner",
      readable: [{ path: w.ws, kind: "dir" }],
      writable: [{ path: w.ws, kind: "dir" }],
      denyWrite: [keep],
      network: true,
    });
    assert.ok(withDenyWrite.includes(`(require-not (literal "${keep}"))`));
  } finally {
    await w.cleanup();
  }
});

test("canonicalForSandbox resolves symlinks on existing ancestors and keeps missing tails", async () => {
  const w = await workspace();
  try {
    const link = join(w.root, "link");
    await symlink(w.ws, link);
    assert.equal(canonicalForSandbox(link), w.ws);
    assert.equal(canonicalForSandbox(join(link, "new", "file.txt")), join(w.ws, "new", "file.txt"));
  } finally {
    await w.cleanup();
  }
});

test("materializeSandboxProfile writes one content-hashed 0600 file per policy", async () => {
  const w = await workspace();
  try {
    const dir = join(w.root, "sandbox-profiles");
    const spec = {
      tier: "owner" as const,
      readable: [{ path: w.ws, kind: "dir" as const }],
      writable: [{ path: w.ws, kind: "dir" as const }],
      network: true,
    };
    const first = await materializeSandboxProfile(dir, spec);
    assert.match(first.path, /sandbox-[0-9a-f]{24}\.sbpl$/);
    assert.equal(dirname(first.path), dir);
    assert.equal(await readFile(first.path, "utf8"), buildSandboxProfile(spec));
    assert.equal((await stat(first.path)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);

    const again = await materializeSandboxProfile(dir, spec);
    assert.equal(again.path, first.path);

    const external = await materializeSandboxProfile(dir, { ...spec, tier: "external", network: false });
    assert.notEqual(external.path, first.path);
    assert.ok(!(await readFile(external.path, "utf8")).includes("(allow network-outbound)"));
  } finally {
    await w.cleanup();
  }
});

test("pruneSandboxProfiles removes only old seatbelt profiles", async () => {
  const w = await workspace();
  try {
    const dir = join(w.root, "sbpl");
    await mkdir(dir, { recursive: true });
    const old = join(dir, "sandbox-old.sbpl");
    const fresh = join(dir, "sandbox-fresh.sbpl");
    const keep = join(dir, "notes.txt");
    await writeFile(old, "old");
    await writeFile(fresh, "fresh");
    await writeFile(keep, "keep");
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    await utimes(old, twoDaysAgo, twoDaysAgo);
    await utimes(keep, twoDaysAgo, twoDaysAgo);
    await pruneSandboxProfiles(dir);
    await assert.rejects(stat(old));
    assert.ok(await stat(fresh));
    assert.ok(await stat(keep));
  } finally {
    await w.cleanup();
  }
});

test("sandboxExecAvailable caches the probe and honours the test override", () => {
  try {
    setSandboxExecAvailableForTests(true);
    assert.equal(sandboxExecAvailable(), true);
    setSandboxExecAvailableForTests(false);
    assert.equal(sandboxExecAvailable(), false);
  } finally {
    setSandboxExecAvailableForTests(undefined);
  }
  assert.equal(typeof sandboxExecAvailable(), "boolean");
});
