import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { GatewayRequests } from "./contracts.ts";
import { SkillDocuments } from "./skill-documents.ts";

test("skill documents preserve scope, expose support files and reject escape paths", async () => {
  await mkdir(resolve("local/test-fixtures"), { recursive: true });
  const root = await mkdtemp(resolve("local/test-fixtures/skill-documents-"));
  try {
    await mkdir(join(root, "private"), { recursive: true });
    await mkdir(join(root, "shared"));
    await writeFile(join(root, "private/SKILL.md"), "# Private procedure");
    await writeFile(join(root, "shared/SKILL.md"), "# Shared procedure");
    await writeFile(join(root, "outside.txt"), "private value");
    await symlink(join(root, "outside.txt"), join(root, "private/link.md"));
    const gateway = {
      request: async (method: string) =>
        method === "skills.status"
          ? {
              skills: [
                { name: "private", source: "openclaw-workspace", baseDir: join(root, "private") },
                { name: "shared", source: "openclaw-extra", baseDir: join(root, "shared") },
              ],
            }
          : { changes: [] },
    } as GatewayRequests;
    const library = new SkillDocuments(gateway);
    assert.deepEqual(
      (await library.list("agent")).map((x) => x.name),
      ["private"],
    );
    assert.equal(
      (await library.read("agent", "openclaw-workspace:private")).content,
      "# Private procedure",
    );
    assert.equal(
      (await library.read("agent", "openclaw-extra:shared", "SKILL.md", true)).content,
      "# Shared procedure",
    );
    await assert.rejects(library.read("agent", "openclaw-workspace:private", "SKILL.md", true));
    await assert.rejects(library.read("agent", "openclaw-extra:shared"));
    await assert.rejects(library.read("agent", "openclaw-workspace:private", "../outside.txt"));
    await assert.rejects(library.read("agent", "openclaw-workspace:private", "link.md"));
  } finally {
    const trash = await mkdtemp(join(homedir(), ".Trash/LivingBot-skill-documents-test-"));
    await rename(root, join(trash, "fixture"));
    console.log(JSON.stringify({ original: root, recovery: join(trash, "fixture") }));
  }
});

test("skill summaries carry the heading after frontmatter as their title", async () => {
  await mkdir(resolve("local/test-fixtures"), { recursive: true });
  const root = await mkdtemp(resolve("local/test-fixtures/skill-titles-"));
  try {
    await mkdir(join(root, "headed"));
    await mkdir(join(root, "plain"));
    await writeFile(
      join(root, "headed/SKILL.md"),
      "---\nname: headed\ndescription: 示例\n---\n\n# 月度应收坏账计提明细（M-02）\n\n正文",
    );
    await writeFile(join(root, "plain/SKILL.md"), "---\nname: plain\n---\n\n正文没有标题");
    const gateway = {
      request: async (method: string) =>
        method === "skills.status"
          ? {
              skills: [
                { name: "headed", source: "openclaw-workshop", baseDir: join(root, "headed") },
                { name: "plain", source: "openclaw-workspace", baseDir: join(root, "plain") },
                { name: "missing", source: "openclaw-workspace", baseDir: join(root, "absent") },
              ],
            }
          : { changes: [] },
    } as GatewayRequests;
    const library = new SkillDocuments(gateway);
    const listed = await library.list("agent");
    assert.equal(listed.find((x) => x.name === "headed")?.title, "月度应收坏账计提明细（M-02）");
    assert.equal(listed.find((x) => x.name === "plain")?.title, undefined);
    assert.equal(listed.find((x) => x.name === "missing")?.title, undefined);
  } finally {
    const trash = await mkdtemp(join(homedir(), ".Trash/LivingBot-skill-titles-test-"));
    await rename(root, join(trash, "fixture"));
    console.log(JSON.stringify({ original: root, recovery: join(trash, "fixture") }));
  }
});

test("context skill reads select the Bot's native location without collapsing duplicate keys", async () => {
  await mkdir(resolve("local/test-fixtures"), { recursive: true });
  const root = await mkdtemp(resolve("local/test-fixtures/context-skill-documents-"));
  const calls: unknown[] = [];
  try {
    for (const folder of ["first", "second", "other"]) {
      await mkdir(join(root, folder));
      await writeFile(join(root, folder, "SKILL.md"), `# ${folder}\n${"全文".repeat(10000)}`);
    }
    await writeFile(join(root, "first/support.md"), "# Support");
    await symlink(join(root, "other/SKILL.md"), join(root, "first/link.md"));
    const gateway = {
      async request(method: string, params: { agentId: string }) {
        calls.push([method, params]);
        assert.equal(method, "skills.status");
        return { skills: params.agentId === "agent" ? [
          { name: "same", source: "openclaw-extra", baseDir: join(root, "first"),
            filePath: join(root, "first/SKILL.md") },
          { name: "same", source: "openclaw-extra", baseDir: join(root, "second"),
            location: join(root, "second/SKILL.md") },
        ] : [{ name: "same", source: "openclaw-workspace", baseDir: join(root, "other") }] };
      },
    } as GatewayRequests;
    const library = new SkillDocuments(gateway);
    const first = await library.readByLocation("agent", join(root, "first/./SKILL.md"));
    assert.equal(first.content, `# first\n${"全文".repeat(10000)}`);
    assert.equal(first.path, "SKILL.md");
    assert.deepEqual(first.files, ["SKILL.md", "support.md"]);
    assert.equal((await library.readByLocation("agent", join(root, "second/SKILL.md"))).content,
      `# second\n${"全文".repeat(10000)}`);
    assert.equal((await library.readByLocation("other", join(root, "other/SKILL.md"))).skill.source,
      "openclaw-workspace");
    assert.equal((await library.readByLocation("agent", join(root, "first/SKILL.md"), "support.md")).content,
      "# Support");
    await assert.rejects(library.readByLocation("agent", join(root, "other/SKILL.md")), /当前 Bot/);
    await assert.rejects(library.readByLocation("unknown", "/etc/passwd"), /当前 Bot/);
    await assert.rejects(library.readByLocation("agent", join(root, "first/SKILL.md"), "../other/SKILL.md"));
    await assert.rejects(library.readByLocation("agent", join(root, "first/SKILL.md"), "link.md"));
    assert.ok(calls.every((call) => (call as unknown[])[0] === "skills.status"));
  } finally {
    const trash = await mkdtemp(join(homedir(), ".Trash/LivingBot-context-skill-test-"));
    await rename(root, join(trash, "fixture"));
    console.log(JSON.stringify({ original: root, recovery: join(trash, "fixture") }));
  }
});
