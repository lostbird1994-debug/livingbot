import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_TRASH_RETENTION_MS,
  purgeExpiredAppTrash,
  readTrashRecovery,
  removeOwnedWorkspaceChildren,
  usesMacOSDesktopTrash,
} from "./desktop-workspace-cleanup.js";

const signal = new AbortController().signal;
describe("native workspace directory cleanup", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "rakazo-cleanup-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("refuses a parent swapped to an outside link after validation", async () => {
    const parent = path.join(root, "bots");
    const outside = path.join(root, "outside");
    await mkdir(parent);
    await mkdir(path.join(outside, "deleted-bot"), { recursive: true });
    const marker = path.join(outside, "deleted-bot", "keep.txt");
    await writeFile(marker, "keep");
    const identity = await lstat(parent, { bigint: true });
    await rename(parent, path.join(root, "original-bots"));
    await symlink(outside, parent, process.platform === "win32" ? "junction" : "dir");
    await expect(
      removeOwnedWorkspaceChildren(parent, ["deleted-bot"], identity, signal),
    ).rejects.toThrow(/directory changed/);
    expect(await readFile(marker, "utf8")).toBe("keep");
  });

  it("removes nested workspace contents without following directory links", async () => {
    const parent = path.join(root, "bots");
    const outside = path.join(root, "outside");
    await mkdir(path.join(parent, "deleted-bot", "nested"), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(outside, "keep.txt"), "keep");
    await writeFile(path.join(parent, "deleted-bot", "nested", "file.txt"), "remove");
    await symlink(
      outside,
      path.join(parent, "deleted-bot", "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await removeOwnedWorkspaceChildren(
      parent,
      ["deleted-bot"],
      await lstat(parent, { bigint: true }),
      signal,
    );
    await expect(lstat(path.join(parent, "deleted-bot"))).rejects.toThrow();
    expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  it("removes a folder that holds Go's read-only module cache", async () => {
    const parent = path.join(root, "bots");
    const module = path.join(parent, "deleted-bot", "go", "pkg", "mod", "example.com", "m@v1.0.0");
    await mkdir(module, { recursive: true });
    await writeFile(path.join(module, "go.mod"), "module example.com/m\n");
    await chmod(path.join(module, "go.mod"), 0o444);
    await chmod(module, 0o555);
    await chmod(path.dirname(module), 0o555);
    await removeOwnedWorkspaceChildren(
      parent,
      ["deleted-bot"],
      await lstat(parent, { bigint: true }),
      signal,
    );
    await expect(lstat(path.join(parent, "deleted-bot"))).rejects.toThrow();
  });

  it("keeps a same-volume copy when desktop trash is requested and still ignores links", async () => {
    const parent = path.join(root, "bots");
    const outside = path.join(root, "outside");
    await mkdir(path.join(parent, "deleted-bot"), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(parent, "deleted-bot", "note.txt"), "recover");
    await writeFile(path.join(outside, "keep.txt"), "keep");
    await symlink(
      outside,
      path.join(parent, "deleted-bot", "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await removeOwnedWorkspaceChildren(
      parent,
      ["deleted-bot"],
      await lstat(parent, { bigint: true }),
      signal,
      { trash: true, userTrash: false },
    );
    await expect(lstat(path.join(parent, "deleted-bot"))).rejects.toThrow();
    expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
    const trash = path.join(root, ".livingbot-trash");
    const moved = (await readdir(trash)).find((name) => name.endsWith("-deleted-bot"));
    expect(moved).toBeTruthy();
    expect(await readFile(path.join(trash, moved!, "note.txt"), "utf8")).toBe("recover");
    const ledger = await readTrashRecovery(trash);
    expect(ledger.some((row) => row.destination.endsWith(moved!))).toBe(true);
  });

  it("purges expired app trash and still reads the old rakazo-native ledger", async () => {
    const current = path.join(root, "livingbot-native");
    const legacy = path.join(root, "rakazo-native");
    await mkdir(current);
    await mkdir(legacy);
    await writeFile(path.join(current, "old-item"), "old");
    await writeFile(path.join(current, "fresh-item"), "fresh");
    const old = new Date(Date.now() - APP_TRASH_RETENTION_MS - 1000);
    await utimes(path.join(current, "old-item"), old, old);
    await writeFile(
      path.join(legacy, "recovery.jsonl"),
      `${JSON.stringify({ original: "/tmp/a", destination: path.join(legacy, "missing"), time: old.toISOString() })}\n`,
    );
    await purgeExpiredAppTrash([current]);
    await expect(lstat(path.join(current, "old-item"))).rejects.toThrow();
    expect(await readFile(path.join(current, "fresh-item"), "utf8")).toBe("fresh");
    const legacyRows = await readTrashRecovery(current);
    expect(legacyRows).toEqual([
      {
        original: "/tmp/a",
        destination: path.join(legacy, "missing"),
        time: old.toISOString(),
      },
    ]);
  });

  it("does not treat a server process as macOS desktop trash", () => {
    expect(usesMacOSDesktopTrash({}, {}, "linux")).toBe(false);
    expect(usesMacOSDesktopTrash({}, { electron: "1" }, "darwin")).toBe(true);
    expect(usesMacOSDesktopTrash({ RAKAZO_DESKTOP_STACK_TOKEN: "token" }, {}, "darwin")).toBe(true);
    expect(usesMacOSDesktopTrash({}, {}, "darwin")).toBe(false);
  });
});
