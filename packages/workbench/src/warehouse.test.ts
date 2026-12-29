import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { WorkbenchStore } from "./store.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";
import {
  classifyLink,
  feishuTarget,
  MissingSourceError,
  parseWebPage,
  scanFiles,
  scanFolder,
  scanProject,
  scanWeb,
  WarehouseFail,
  WarehouseService,
} from "./warehouse/index.ts";

const run = promisify(execFile);

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `livingbot-${prefix}-`));
}

test("folder scan skips dependency trees and keeps empty folders", async () => {
  const root = await tempDir("scan");
  try {
    await mkdir(join(root, "node_modules", "x"), { recursive: true });
    await writeFile(join(root, "node_modules", "x", "index.js"), "x");
    await mkdir(join(root, "docs", "empty"), { recursive: true });
    await writeFile(join(root, "docs", "a.md"), "# A");
    await writeFile(join(root, "readme.txt"), "hi");
    const result = await scanFolder(root);
    const paths = result.nodes.map((node) => node.path);
    assert.ok(paths.includes("docs/"));
    assert.ok(paths.includes("docs/empty/"));
    assert.ok(paths.includes("docs/a.md"));
    assert.ok(paths.includes("readme.txt"));
    assert.ok(!paths.some((path) => path.includes("node_modules")));
    assert.equal(result.stats.files, 2);
    assert.equal(result.stats.folders, 3);
    // folders come before files, and child nodes follow their parent
    assert.ok(paths.indexOf("docs/") < paths.indexOf("readme.txt"));
    assert.ok(paths.indexOf("docs/") < paths.indexOf("docs/empty/"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("folder scan reports missing roots and truncates at the node budget", async () => {
  await assert.rejects(() => scanFolder("/nonexistent-livingbot-warehouse"), MissingSourceError);
  const root = await tempDir("budget");
  try {
    for (let index = 0; index < 8; index++) await writeFile(join(root, `f${index}.txt`), "x");
    const result = await scanFolder(root, { maxNodes: 3 });
    assert.equal(result.nodes.length, 3);
    assert.equal(result.truncated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("folder scan maps shallower levels first and skips virtualenvs", async () => {
  const root = await tempDir("breadth");
  try {
    await mkdir(join(root, "a"), { recursive: true });
    for (let index = 0; index < 6; index++) await writeFile(join(root, "a", `x${index}.txt`), "x");
    await mkdir(join(root, "b"), { recursive: true });
    await writeFile(join(root, "b", "y.md"), "y");
    await mkdir(join(root, ".venv311", "lib"), { recursive: true });
    await writeFile(join(root, ".venv311", "lib", "site.py"), "z");
    await writeFile(join(root, "readme.md"), "hi");
    const result = await scanFolder(root, { maxNodes: 4 });
    const paths = result.nodes.map((node) => node.path);
    assert.deepEqual(paths, ["a/", "b/", "readme.md", "a/x0.txt"]);
    assert.equal(result.truncated, true);
    const full = await scanFolder(root);
    const all = full.nodes.map((node) => node.path);
    assert.ok(!all.some((path) => path.includes(".venv311")));
    const b = full.nodes.find((node) => node.path === "b/");
    assert.deepEqual(b?.meta, { files: 1 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("file set scan keeps picked files, counts misses, and handles duplicate names", async () => {
  const root = await tempDir("files");
  try {
    await mkdir(join(root, "a"), { recursive: true });
    await mkdir(join(root, "b"), { recursive: true });
    await writeFile(join(root, "a", "x.txt"), "a");
    await writeFile(join(root, "b", "x.txt"), "bb");
    const result = await scanFiles([
      join(root, "a", "x.txt"),
      join(root, "b", "x.txt"),
      join(root, "gone.txt"),
    ]);
    assert.deepEqual(
      result.nodes.map((node) => node.path),
      ["x.txt", "x (2).txt"],
    );
    assert.equal(result.missed, 1);
    assert.equal(result.stats.files, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project scan reads branch, dirty files, start command, commit and README", async () => {
  const root = await tempDir("project");
  try {
    await run("git", ["init", "-b", "main"], { cwd: root });
    await run("git", ["config", "user.email", "test@example.com"], { cwd: root });
    await run("git", ["config", "user.name", "Test"], { cwd: root });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "demo",
        scripts: { build: "vite build", dev: "vite", test: "vitest" },
      }),
    );
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    await writeFile(join(root, "README.md"), "# 演示项目\n\n这是**演示**用的 `README`。\n");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "index.ts"), "export {};\n");
    await run("git", ["add", "."], { cwd: root });
    await run("git", ["commit", "-m", "first commit"], { cwd: root });
    await writeFile(join(root, "src", "index.ts"), "export const changed = true;\n");

    const result = await scanProject(root);
    const meta = result.meta ?? {};
    assert.equal(meta.branch, "main");
    assert.equal(meta.dirtyCount, 1);
    assert.equal(meta.startCommand, "pnpm dev");
    assert.equal(meta.port, 5173);
    assert.equal((meta.lastCommit as { subject: string }).subject, "first commit");
    assert.ok((meta.dirs as string[]).includes("src/"));
    const readme = result.nodes.find((node) => node.path === "README.md");
    assert.equal(readme?.summary, "演示项目 这是演示用的 README。");
    const pkg = result.nodes.find((node) => node.path === "package.json");
    assert.deepEqual(pkg?.meta?.scripts, ["build", "dev", "test"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a folder without project markers is not a project", async () => {
  const root = await tempDir("plain");
  try {
    await writeFile(join(root, "note.md"), "x");
    await assert.rejects(() => scanProject(root), MissingSourceError);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyLink separates feishu kinds from generic web pages", () => {
  assert.deepEqual(classifyLink("https://example.com/blog/post/"), {
    kind: "web",
    locator: "https://example.com/blog/post",
  });
  const base = classifyLink("https://acme.feishu.cn/base/AbC123?table=t1");
  assert.ok(!("error" in base) && base.kind === "feishu_bitable");
  assert.equal(
    (classifyLink("https://acme.feishu.cn/docx/Doc42#heading") as { locator: string }).locator,
    "https://acme.feishu.cn/docx/Doc42",
  );
  const wiki = classifyLink("https://acme.feishu.cn/wiki/W1");
  assert.ok(!("error" in wiki) && wiki.kind === "feishu_doc");
  assert.ok("error" in classifyLink("acme.feishu.cn/drive/folder/xyz"));
  assert.ok("error" in classifyLink("ftp://example.com/x"));
  assert.ok("error" in classifyLink("   "));
  assert.ok("error" in classifyLink("http://127.0.0.1:8080"));
  assert.ok("error" in classifyLink("http://192.168.1.1/panel"));
  assert.ok("error" in classifyLink("http://localhost:3000"));
  assert.deepEqual(classifyLink("https://hon-flex.feishuapp.com/app/app_17kyfgqgunm/"), {
    kind: "miaoda",
    locator: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
  });
  assert.deepEqual(feishuTarget("https://acme.feishu.cn/base/AbC123"), {
    type: "base",
    token: "AbC123",
  });
});

test("web page parsing takes the title, headings and same-origin links only", () => {
  const html = `<html><head><title> 示例 博客 </title></head><body>
    <h1>示例博客</h1><h2>第一栏</h2><h2>第二栏</h2>
    <a href="/a">文章 A</a><a href="https://example.com/b?x=1">文章 B</a>
    <a href="https://other.com/c">外站</a><a href="#top">顶部</a>
    <a href="mailto:a@b.com">邮件</a></body></html>`;
  const parsed = parseWebPage("https://example.com/post/1", html);
  assert.equal(parsed.title, "示例 博客");
  assert.equal(parsed.stats.headings, 3);
  const links = parsed.nodes.filter((node) => node.kind === "link");
  assert.equal(links.length, 2);
  assert.deepEqual(
    links.map((node) => node.meta?.url),
    ["https://example.com/a", "https://example.com/b?x=1"],
  );
  assert.ok(parsed.nodes.some((node) => node.kind === "page" && node.title === "第二栏"));
});

test("a web fetch failure becomes a partial result with a reason", async () => {
  const result = await scanWeb("https://example.com/", async () => ({ status: 404, body: "" }));
  assert.equal(result.missed, 1);
  assert.match(result.error ?? "", /404/);
});

test("a web page that lands on the Feishu login screen reports why it is unreadable", async () => {
  const result = await scanWeb("https://example.com/private", async () => ({
    status: 200,
    body: '<html><head><meta name="suite-passport-compile-at" content="x"><title></title></head></html>',
  }));
  assert.equal(result.missed, 1);
  assert.match(result.error ?? "", /登录飞书/);
});

test("妙搭 app links are recognized, read as login-walled, and still sent to the curator", async () => {
  const dataDir = await tempDir("miaoda-data");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    const calls: string[] = [];
    const service = new WarehouseService(store, {
      onOrganize: (id) => {
        calls.push(id);
      },
    });
    // Nothing reaches the network, so no fetchText is provided: 妙搭 never tries to scrape.
    const source = await service.addSource({
      link: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
    });
    assert.equal(source.kind, "miaoda");
    assert.equal(source.name, "hon-flex.feishuapp.com");
    const scanned = await service.refresh(source.id);
    assert.equal(scanned.status, "ok");
    assert.equal(scanned.error, "妙搭应用需要登录飞书才能打开，资料仓库读不到里面的内容");
    assert.equal(service.getMap(source.id)?.nodes.length, 0);
    // The map is empty, but the curator can open the link with its browser.
    assert.deepEqual(calls, [source.id]);
    assert.equal(service.organizeOf(source.id).status, "organizing");

    // A source saved as a plain web page before this kind existed upgrades on refresh.
    const legacy = {
      ...scanned,
      id: "src_legacy",
      kind: "web" as const,
      status: "ok" as const,
    };
    store.put("warehouseSources", legacy);
    const healed = await service.refresh(legacy.id);
    assert.equal(healed.kind, "miaoda");
    assert.deepEqual(calls, [source.id, legacy.id]);
    assert.equal(service.organizeOf(legacy.id).status, "organizing");
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("service: add, authorize, refresh and remove only touch registrations", async () => {
  const dataDir = await tempDir("service-data");
  const sourceDir = await tempDir("service-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.txt"), "a");
    await mkdir(join(sourceDir, "secret"), { recursive: true });
    await writeFile(join(sourceDir, "secret", "key.txt"), "k");
    const service = new WarehouseService(store);

    const queued = await service.addSource({
      kind: "local_dir",
      locator: sourceDir,
      name: "资料夹",
      botIds: ["bot_1"],
    });
    assert.equal(queued.status, "scanning");

    // Concurrent refreshes join the same scan.
    const first = service.refresh(queued.id);
    const second = service.refresh(queued.id);
    assert.equal(first, second);
    const scanned = await first;
    assert.equal(scanned.status, "ok");
    assert.equal(scanned.stats.files, 2);
    await first;
    const map = service.mapForHuman(queued.id);
    assert.ok(map.nodes.some((node) => node.path === "secret/"));
    assert.ok(map.nodes.some((node) => node.path === "a.txt"));

    // Duplicate registration is refused.
    await assert.rejects(
      () => service.addSource({ kind: "local_dir", locator: sourceDir }),
      (error: unknown) => error instanceof WarehouseFail && error.status === 409,
    );

    // Unauthorized bot sees 404; authorized bot sees the map.
    assert.throws(
      () => service.mapForBot("bot_2", queued.id),
      (error: unknown) => error instanceof WarehouseFail && error.status === 404,
    );
    const botMap = service.mapForBot("bot_1", queued.id);
    assert.ok(botMap.nodes.some((node) => node.path === "secret/"));
    assert.ok(botMap.nodes.some((node) => node.path === "secret/key.txt"));

    // A granted Bot sees the whole source: no per-path hiding.
    assert.equal(
      service.openForBot("bot_1", queued.id, "secret/key.txt").location,
      join(sourceDir, "secret", "key.txt"),
    );
    assert.equal(
      service.openForBot("bot_1", queued.id, "a.txt").location,
      join(sourceDir, "a.txt"),
    );

    // Paths cannot escape the source folder.
    assert.throws(
      () => service.localPath(service.getSource(queued.id), "../../etc/passwd"),
      (error: unknown) => error instanceof WarehouseFail && error.status === 400,
    );

    // Refresh keeps the grant: the Bot still sees every node.
    const scanned2 = await service.refresh(queued.id);
    assert.equal(scanned2.status, "ok");
    assert.ok(service.mapForBot("bot_1", queued.id).nodes.some((n) => n.path === "secret/key.txt"));

    // Removing the source leaves the files on disk untouched.
    service.removeSource(queued.id);
    assert.equal(service.listSources().length, 0);
    assert.throws(() => service.mapForHuman(queued.id), WarehouseFail);
    const remaining = await scanFolder(sourceDir);
    assert.equal(remaining.stats.files, 2);

    // Credentials are accepted and stored without exposing them through the source list.
    assert.equal(service.feishuConfigured(), false);
    assert.throws(
      () => service.saveFeishuCredentials({ appId: "cli_x", appSecret: "" }),
      WarehouseFail,
    );
    service.saveFeishuCredentials({ appId: "cli_x", appSecret: "secret" });
    assert.equal(service.feishuConfigured(), true);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("service refresh marks a vanished folder as missing", async () => {
  const dataDir = await tempDir("missing-data");
  const sourceDir = await tempDir("missing-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.txt"), "a");
    const service = new WarehouseService(store);
    const source = await service.addSource({ kind: "local_dir", locator: sourceDir });
    const first = await service.refresh(source.id);
    assert.equal(first.status, "ok");
    await rm(sourceDir, { recursive: true, force: true });
    const gone = await service.refresh(source.id);
    assert.equal(gone.status, "missing");
    assert.equal(gone.missed, 0);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("safe fetch refuses local, private and non-http targets", async () => {
  const { fetchSafeWebText, isPublicAddress } = await import("./warehouse/index.ts");
  assert.equal(isPublicAddress("93.184.216.34"), true);
  assert.equal(isPublicAddress("127.0.0.1"), false);
  assert.equal(isPublicAddress("192.168.1.10"), false);
  assert.equal(isPublicAddress("169.254.169.254"), false);
  assert.equal(isPublicAddress("fd00::1"), false);
  assert.equal(isPublicAddress("::ffff:10.0.0.1"), false);
  const refused = /这个地址不允许抓取/;
  await assert.rejects(fetchSafeWebText("http://127.0.0.1:8080/"), refused);
  await assert.rejects(fetchSafeWebText("http://localhost:8080/"), refused);
  await assert.rejects(fetchSafeWebText("http://192.168.1.1/panel"), refused);
  await assert.rejects(fetchSafeWebText("http://169.254.169.254/latest/meta-data/"), refused);
  await assert.rejects(fetchSafeWebText("http://[::1]/"), refused);
  await assert.rejects(fetchSafeWebText("file:///etc/passwd"), /只支持 http 或 https 链接/);
});

test("organize: new sources and structure changes ask the curator; content edits do not", async () => {
  const dataDir = await tempDir("org-data");
  const sourceDir = await tempDir("org-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await mkdir(join(sourceDir, "docs"), { recursive: true });
    await mkdir(join(sourceDir, "tmp"), { recursive: true });
    await writeFile(join(sourceDir, "docs", "a.md"), "# 项目说明\n这是给团队的说明。");
    await writeFile(join(sourceDir, "docs", "b.md"), "b");
    await writeFile(join(sourceDir, "tmp", "x.log"), "noise");
    const calls: Array<{ id: string; reason: string }> = [];
    const service = new WarehouseService(store, {
      onOrganize: (id, reason) => {
        calls.push({ id, reason });
      },
    });

    // Adding a source schedules its first curation once the scan lands.
    const source = await service.addSource({ kind: "local_dir", locator: sourceDir });
    await service.refresh(source.id);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.reason, "new");
    assert.equal(service.organizeOf(source.id).status, "organizing");

    // Curator reads a folder sample before proposing.
    const sample = await service.sampleForCurator(source.id, "docs/");
    assert.ok(sample.entries.includes("docs/a.md"));
    assert.ok(sample.samples.some((item) => item.excerpt.includes("项目说明")));

    // Unknown paths and unknown bots are refused so the Bot can correct itself.
    const known = [{ id: "bot1", name: "小王" }];
    assert.throws(
      () =>
        service.proposeOrganize(
          source.id,
          { pitch: "p", guide: "g", highlights: [{ path: "nope/", note: "x" }] },
          known,
        ),
      WarehouseFail,
    );
    assert.throws(
      () => service.proposeOrganize(source.id, { pitch: "p", guide: "g", bots: ["不存在"] }, known),
      WarehouseFail,
    );
    assert.throws(
      () =>
        service.proposeOrganize(
          source.id,
          { title: "很长的标题".repeat(10), pitch: "p", guide: "g" },
          known,
        ),
      WarehouseFail,
    );

    const proposed = service.proposeOrganize(
      source.id,
      {
        title: "  团队文档  ",
        tags: ["#文档", "文档", " 临时文件 "],
        pitch: "团队文档与临时文件",
        guide: "# 说明\n- 看 docs/",
        highlights: [{ path: "docs", note: "正式文档" }],
        bots: ["小王"],
      },
      known,
    );
    assert.equal(proposed.status, "review");
    assert.equal(proposed.active, undefined);
    assert.equal(service.organizeOf(source.id).proposal?.title, "团队文档");
    assert.deepEqual(service.organizeOf(source.id).proposal?.tags, ["文档", "临时文件"]);

    const confirmed = service.confirmOrganize(source.id);
    assert.equal(confirmed.status, "ok");
    assert.equal(confirmed.active?.pitch, "团队文档与临时文件");
    assert.equal(confirmed.active?.title, "团队文档");
    assert.deepEqual(confirmed.active?.tags, ["文档", "临时文件"]);
    // Highlights become map summaries; a granted Bot sees every folder, noise or not.
    const map = service.getMap(source.id);
    assert.equal(map?.nodes.find((node) => node.path === "docs/")?.summary, "正式文档");
    assert.equal("hidden" in (confirmed.active ?? {}), false);
    const botMap = service.mapForBot("bot1", source.id, { depth: 3 });
    assert.ok(botMap.nodes.some((node) => node.path === "tmp/x.log"));
    assert.ok(service.getSource(source.id).botIds.includes("bot1"));

    // Editing a file's content does not change structure, so nobody is re-asked.
    await writeFile(join(sourceDir, "docs", "a.md"), "# 项目说明\n内容更新了。");
    await service.refresh(source.id);
    assert.equal(calls.length, 1);

    // Adding a folder changes structure; the curator is asked again while the old result stays.
    await mkdir(join(sourceDir, "notes"));
    await writeFile(join(sourceDir, "notes", "todo.txt"), "todo");
    await service.refresh(source.id);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.reason, "changed");
    assert.equal(service.organizeOf(source.id).status, "organizing");
    assert.equal(service.organizeOf(source.id).active?.pitch, "团队文档与临时文件");

    // Human edits apply straight to the active result; an empty title falls back to the source name.
    const edited = service.editOrganize(source.id, {
      title: "  文档仓库 ",
      tags: ["文档", "归档"],
      pitch: "改过的定位",
    });
    assert.equal(edited.active?.pitch, "改过的定位");
    assert.equal(edited.active?.title, "文档仓库");
    assert.deepEqual(edited.active?.tags, ["文档", "归档"]);
    const cleared = service.editOrganize(source.id, { title: "   " });
    assert.equal(cleared.active?.title, service.getSource(source.id).name);
    assert.equal(cleared.active?.pitch, "改过的定位");
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("super admin reads every source on its own and never lands in a grant list", async () => {
  const dataDir = await tempDir("super-data");
  const sourceDir = await tempDir("super-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.txt"), "a");
    const superAdmin = store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
    const member = store.createBot({ name: "小王", agentId: "xiao-wang" });
    const service = new WarehouseService(store);
    const source = await service.addSource({
      kind: "local_dir",
      locator: sourceDir,
      botIds: [superAdmin.id],
    });
    await service.refresh(source.id);

    // Not granted, yet the super admin sees and opens the whole source; its id stays out of botIds.
    assert.deepEqual(service.getSource(source.id).botIds, []);
    assert.ok(service.visibleSourcesForBot(superAdmin.id).some((entry) => entry.id === source.id));
    assert.ok(
      service.mapForBot(superAdmin.id, source.id).nodes.some((node) => node.path === "a.txt"),
    );
    assert.equal(
      service.openForBot(superAdmin.id, source.id, "a.txt").location,
      join(sourceDir, "a.txt"),
    );
    assert.equal(service.visibleSourcesForBot(member.id).length, 0);

    // A proposal naming the super admin is stored without it, and confirmation keeps it out.
    const proposed = service.proposeOrganize(
      source.id,
      { pitch: "p", guide: "g", bots: ["超级管理员", "小王"] },
      [
        { id: superAdmin.id, name: "超级管理员" },
        { id: member.id, name: "小王" },
      ],
    );
    assert.deepEqual(proposed.proposal?.botIds, [member.id]);
    service.confirmOrganize(source.id);
    assert.deepEqual(service.getSource(source.id).botIds, [member.id]);

    // Manual grants also drop the super admin.
    const updated = await service.updateSource(source.id, { botIds: [superAdmin.id, member.id] });
    assert.deepEqual(updated.botIds, [member.id]);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("warehouse borrows the Feishu app of a Bot connected through channels", async () => {
  const dataDir = await tempDir("feishu-bot-data");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    const manager = store.createBot({ name: "飞书经理", agentId: "feishu-manager" });
    let config: Record<string, unknown> = {
      channels: {
        feishu: {
          accounts: {
            "bot-manager": { appId: "cli_connected", appSecret: "connected-secret", enabled: true },
            "bot-off": { appId: "cli_off", appSecret: "off-secret", enabled: false },
            "bot-partial": { appId: "cli_partial" },
            "bot-nobody": { appId: "cli_nobody", appSecret: "nobody-secret" },
          },
        },
      },
      bindings: [
        {
          type: "route",
          agentId: "feishu-manager",
          match: { channel: "feishu", accountId: "bot-manager" },
        },
      ],
    };
    const service = new WarehouseService(store, { readKernelConfig: () => config });

    // Only enabled, complete apps tied to an existing Bot are offered; secrets stay inside.
    const integration = service.feishuIntegration();
    assert.equal(integration.configured, false);
    assert.equal(integration.source, "none");
    assert.equal(integration.appId, undefined);
    assert.deepEqual(integration.connected, [
      { botId: manager.id, botName: "飞书经理", appId: "cli_connected" },
    ]);
    assert.ok(!JSON.stringify(integration).includes("connected-secret"));

    assert.throws(
      () => service.useFeishuBot("nobody"),
      (error: unknown) => error instanceof WarehouseFail && error.status === 400,
    );
    service.useFeishuBot(manager.id);
    const chosen = service.feishuIntegration();
    assert.equal(chosen.configured, true);
    assert.equal(chosen.source, "connected");
    assert.equal(chosen.botId, manager.id);
    assert.equal(chosen.appId, "cli_connected");
    assert.equal(service.feishuConfigured(), true);

    // Manual credentials replace the borrowed app; the reverse is also true.
    service.saveFeishuCredentials({ appId: "cli_manual", appSecret: "manual-secret" });
    const manual = service.feishuIntegration();
    assert.equal(manual.source, "manual");
    assert.equal(manual.botId, undefined);
    assert.equal(manual.appId, "cli_manual");
    service.useFeishuBot(manager.id);
    assert.equal(service.feishuIntegration().source, "connected");

    // Losing the channel connection surfaces a message a person can act on.
    config = { channels: { feishu: { accounts: {} } }, bindings: [] };
    assert.equal(service.feishuConfigured(), false);
    await assert.rejects(
      () =>
        service.addSource({
          kind: "feishu_bitable",
          locator: "https://acme.feishu.cn/base/AbC123",
        }),
      (error: unknown) =>
        error instanceof WarehouseFail &&
        error.status === 400 &&
        error.message === "之前选的飞书应用已经断开连接，请重新选择或手动配置",
    );
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("service: turning off auto scan leaves new sources idle until refreshed", async () => {
  const dataDir = await tempDir("idle-data");
  const sourceDir = await tempDir("idle-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    const service = new WarehouseService(store);
    assert.equal(service.autoScanOnAdd(), true);
    service.saveWarehouseSettings({ autoScanOnAdd: false });
    assert.equal(service.autoScanOnAdd(), false);

    const added = await service.addSource({ kind: "local_dir", locator: sourceDir });
    assert.equal(added.status, "idle");
    // A queued scan would flip the status within a tick; idle must stay put.
    await new Promise((done) => setTimeout(done, 30));
    assert.equal(service.getSource(added.id).status, "idle");
    assert.equal(service.mapForHuman(added.id).nodes.length, 0);

    // Refresh builds the map on demand.
    const scanned = await service.refresh(added.id);
    assert.equal(scanned.status, "ok");
    assert.ok(service.mapForHuman(added.id).nodes.some((node) => node.path === "a.md"));

    // Turning it back on restores the immediate scan.
    service.saveWarehouseSettings({ autoScanOnAdd: true });
    const other = await tempDir("idle-src-2");
    try {
      const queued = await service.addSource({ kind: "local_dir", locator: other });
      assert.equal(queued.status, "scanning");
      await service.refresh(queued.id);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("service: addLocalPathForBot grants a folder or exactly one file to the Bot", async () => {
  const dataDir = await tempDir("grant-data");
  const sourceDir = await tempDir("grant-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    const file = join(sourceDir, "note.md");
    await writeFile(file, "# note");
    await writeFile(join(sourceDir, "secret.txt"), "secret");
    const bot = store.createBot({ name: "一号" });
    const other = store.createBot({ name: "二号" });
    const service = new WarehouseService(store);

    // A single file becomes a files source with only that file, never its parent folder.
    const single = await service.addLocalPathForBot({ botId: bot.id, path: file });
    assert.equal(single.created, true);
    assert.equal(single.source.kind, "files");
    assert.deepEqual(single.source.paths, [await WarehouseService.realPath(file)]);
    assert.deepEqual(single.source.botIds, [bot.id]);
    assert.equal(single.source.status, "scanning");
    await service.refresh(single.source.id);
    const map = service.mapForHuman(single.source.id);
    assert.ok(map.nodes.some((node) => node.path === "note.md"));
    assert.ok(!map.nodes.some((node) => node.path === "secret.txt"));

    // Approving the same file again neither duplicates the source nor repeats the grant.
    const again = await service.addLocalPathForBot({ botId: bot.id, path: file });
    assert.equal(again.created, false);
    assert.equal(again.source.id, single.source.id);
    assert.deepEqual(again.source.botIds, [bot.id]);

    // Another Bot approving the same file is authorized on the existing source.
    const shared = await service.addLocalPathForBot({ botId: other.id, path: file });
    assert.equal(shared.created, false);
    assert.deepEqual(shared.source.botIds.sort(), [bot.id, other.id].sort());

    // A folder joins as local_dir and is granted in full.
    const folder = await service.addLocalPathForBot({ botId: bot.id, path: sourceDir });
    assert.equal(folder.created, true);
    assert.equal(folder.source.kind, "local_dir");
    assert.equal(folder.source.locator, await WarehouseService.realPath(sourceDir));
    assert.deepEqual(folder.source.botIds, [bot.id]);
    await service.refresh(folder.source.id);

    // A path that does not exist is refused with a message a person can act on.
    await assert.rejects(
      () => service.addLocalPathForBot({ botId: bot.id, path: join(sourceDir, "missing") }),
      (error: unknown) =>
        error instanceof WarehouseFail &&
        error.status === 400 &&
        error.message === "找不到这个路径",
    );
    await assert.rejects(
      () => service.addLocalPathForBot({ botId: "nobody", path: file }),
      (error: unknown) => error instanceof WarehouseFail && error.status === 404,
    );
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});
