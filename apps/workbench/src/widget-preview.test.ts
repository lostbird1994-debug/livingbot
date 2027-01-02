import assert from "node:assert/strict";
import test from "node:test";
import {
  type WidthFacts,
  WIDGET_PREVIEW_CSP,
  buildWidgetPreviewDocument,
  inlineLocalWidgetImages,
  isRestrictedGroupWidgetSession,
  previewProblems,
  prepareWidgetHtml,
} from "./widget-preview.ts";

const clean = (overrides: Partial<WidthFacts> = {}): WidthFacts => ({
  label: "侧边栏分屏",
  width: 360,
  height: 420,
  overflow: 0,
  blockedImages: [],
  brokenImages: [],
  blockedBackgrounds: [],
  errors: [],
  ...overrides,
});

test("the preview document carries the sandbox CSP and the widget theme variables", () => {
  const document = buildWidgetPreviewDocument('<div class="card">你好</div>', "标题 <A>");
  assert.ok(document.startsWith("<!doctype html>"));
  assert.ok(document.includes(`content="${WIDGET_PREVIEW_CSP}"`));
  assert.ok(WIDGET_PREVIEW_CSP.includes("img-src data:"));
  assert.ok(WIDGET_PREVIEW_CSP.includes("connect-src 'none'"));
  assert.ok(document.includes("--surface:#faf9f7"));
  assert.ok(document.includes("<title>标题 &lt;A&gt;</title>"));
  assert.ok(document.includes('<body><div class="card">你好</div></body>'));
  assert.ok(buildWidgetPreviewDocument('<svg viewBox="0 0 680 100"></svg>').includes('<body class="svg-widget">'));
});

test("a clean render produces no problems", () => {
  assert.deepEqual(previewProblems([clean(), clean({ label: "看板全屏展开", width: 960 })]), []);
});

test("blocked, broken and overflowing renders are reported once with their examples", () => {
  const facts = [
    clean({
      blockedImages: ["/Users/x/cover.jpg"],
      brokenImages: ["data:image/png;base64,AAAA"],
      blockedBackgrounds: ["https://example.com/bg.png"],
      errors: ["chart is not defined"],
      overflow: 140,
      overflowElement: "div.chart「很宽的图表」",
    }),
    clean({ label: "看板全屏展开", width: 960, blockedImages: ["/Users/x/cover.jpg"] }),
  ];
  const problems = previewProblems(facts);
  assert.equal(problems.length, 5);
  assert.match(problems[0]!, /图片显示不出来：1 张图片的地址未获支持/);
  assert.match(problems[0]!, /「\/Users\/x\/cover\.jpg」/);
  assert.match(problems[1]!, /data 图片无法显示/);
  assert.match(problems[2]!, /背景图地址未获支持/);
  assert.match(problems[3]!, /脚本报错：chart is not defined/);
  assert.match(problems[4]!, /横向溢出：侧边栏分屏（360px）下内容比容器宽 140px/);
  assert.match(problems[4]!, /div\.chart「很宽的图表」/);
  assert.equal(problems.filter((item) => item.includes("横向溢出")).length, 1);
});

test("local image references are resolved while serving private widgets, not copied into widget code", async () => {
  const reads: string[] = [];
  const html = await inlineLocalWidgetImages(
    '<img src="file:///Users/alice/Pictures/cover.jpg"><div style="background:url(/Users/alice/Pictures/bg.png)"></div>',
    async (path) => { reads.push(path); return new Uint8Array([1, 2, 3]); },
  );
  assert.deepEqual(reads, ["/Users/alice/Pictures/cover.jpg", "/Users/alice/Pictures/bg.png"]);
  assert.equal((html.match(/data:image\/(?:jpeg|png);base64,AQID/g) ?? []).length, 2);
});

test("file URLs with spaces in their local path are inlined in private widgets", async () => {
  const reads: string[] = [];
  const html = await inlineLocalWidgetImages(
    '<img src="file:///Users/alice/Library/Application Support/LivingBot/data/workspaces/bot/tasks/ai-feed/covers/cover.jpg">',
    async (path) => { reads.push(path); return new Uint8Array([4, 5, 6]); },
  );
  assert.deepEqual(reads, [
    "/Users/alice/Library/Application Support/LivingBot/data/workspaces/bot/tasks/ai-feed/covers/cover.jpg",
  ]);
  assert.match(html, /data:image\/jpeg;base64,BAUG/);
  assert.doesNotMatch(html, /file:\/\//);
});

test("non-image local paths are not inlined", async () => {
  let reads = 0;
  const html = await inlineLocalWidgetImages('<img src="/Users/alice/notes.txt">', async () => {
    reads += 1;
    return new Uint8Array();
  });
  assert.equal(reads, 0);
  assert.match(html, /notes\.txt/);
});

test("widget delivery reads local image bytes only for private sessions", async () => {
  let reads = 0;
  const html = '<img src="file:///Users/alice/Pictures/cover.jpg">';
  const load = async () => {
    reads += 1;
    return new Uint8Array([1, 2, 3]);
  };
  assert.equal(
    await prepareWidgetHtml("agent:helper:feishu:group:chat1", html, load),
    html,
  );
  assert.equal(
    await prepareWidgetHtml("agent:helper:livingbot:shared:group-1:bot-1:e10", html, load),
    html,
  );
  assert.equal(reads, 0);
  const privateHtml = await prepareWidgetHtml("agent:helper:explicit:livingbot-1", html, load);
  assert.match(privateHtml, /data:image\/jpeg;base64,AQID/);
  assert.equal(reads, 1);
});

test("group session detection separates shared and channel groups from private chats", () => {
  assert.equal(isRestrictedGroupWidgetSession("agent:helper:feishu:group:chat1"), true);
  assert.equal(isRestrictedGroupWidgetSession("agent:helper:livingbot:shared:group-1:bot-1:e10"), true);
  assert.equal(isRestrictedGroupWidgetSession("agent:helper:explicit:livingbot-1"), false);
  assert.equal(isRestrictedGroupWidgetSession("agent:helper:feishu:direct:user1"), false);
  assert.equal(isRestrictedGroupWidgetSession("agent:helper:wecom:group:chat1"), false);
  assert.equal(isRestrictedGroupWidgetSession(""), true);
});
