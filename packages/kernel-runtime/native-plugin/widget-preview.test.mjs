import assert from "node:assert/strict";
import test from "node:test";
import {
  pinnedWidgetPreview,
  previewImages,
  previewReportText,
  registerWidgetPreview,
  withPreviewContent,
} from "./widget-preview.mjs";

const token = "synthetic-native-token-at-least-32-characters";
const target = new URL("http://127.0.0.1:1234/api/kernel/conversation-context");

const render = {
  ok: false,
  problems: ["图片显示不出来：1 张图片的地址不是 data:（…）"],
  shots: [
    { width: 360, label: "侧边栏分屏", mimeType: "image/jpeg", data: "YWE=", height: 420, truncated: false },
    { width: 960, label: "看板全屏展开", mimeType: "image/jpeg", data: "YmI=", height: 420, truncated: false },
  ],
};

function setup({ fail = false, status = 200, result = render, omits = false } = {}) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    if (fail) throw new Error("renderer down");
    return new Response(JSON.stringify(result), { status });
  };
  const registered = [];
  const api = omits
    ? {}
    : {
        registerAgentToolResultMiddleware(handler, options) {
          registered.push({ handler, options });
        },
      };
  registerWidgetPreview(api, target, token);
  return {
    calls,
    registered,
    handler: registered[0]?.handler,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function widgetEvent(overrides = {}) {
  return {
    toolCallId: "call-1",
    toolName: "dispatch_action",
    args: { id: "show_widget", args: { title: "封面", name: "covers", pin: true, widget_code: "<div>封面</div>" } },
    result: { content: [{ type: "text", text: '{"kind":"canvas"}' }], details: { kind: "canvas" } },
    ...overrides,
  };
}

const context = { runtime: "openclaw", sessionKey: "agent:helper:explicit:livingbot-1" };

test("only a pinned widget that has a source is prepared for rendering", () => {
  const html = '<div class="card">hi</div>';
  assert.deepEqual(
    pinnedWidgetPreview({ toolName: "dispatch_action", params: { id: "show_widget", args: { title: "看板", widget_code: html, pin: true } } }),
    { title: "看板", html },
  );
  assert.deepEqual(
    pinnedWidgetPreview({ toolName: "dispatch_action", args: { id: "show_widget", args: { title: "看板", widget_code: html, pin: true } } }),
    { title: "看板", html },
  );
  assert.deepEqual(
    pinnedWidgetPreview({ toolName: "show_widget", params: { title: "看板", widget_code: html, pin: true } }),
    { title: "看板", html },
  );
  assert.equal(pinnedWidgetPreview({ toolName: "show_widget", args: { widget_code: html } }), undefined);
  assert.equal(
    pinnedWidgetPreview({ toolName: "dispatch_action", args: { id: "show_widget", args: { title: "报表", pin: true, report: { blocks: [] } } } }),
    undefined,
  );
  assert.equal(pinnedWidgetPreview({ toolName: "dispatch_action", args: { id: "livingbot_scratchpad", args: {} } }), undefined);
  assert.equal(pinnedWidgetPreview({ toolName: "show_widget", args: { widget_code: "  ", pin: true } }), undefined);
  assert.equal(pinnedWidgetPreview(undefined), undefined);
});

test("the report names both board widths and the problems to fix", () => {
  const text = previewReportText(render);
  assert.match(text, /【看板组件自检】/);
  assert.match(text, /1\. 侧边栏分屏（360px）/);
  assert.match(text, /2\. 看板全屏展开（960px）/);
  assert.match(text, /图片显示不出来/);
  assert.match(text, /先修好这些问题/);
  assert.match(text, /不要向用户交付有问题的版本/);
  assert.match(previewReportText({ ok: true, problems: [], shots: render.shots }), /自动检查没有发现/);
  assert.equal(previewReportText({ ok: true, problems: [], shots: [] }), undefined);
  assert.deepEqual(previewImages(render), [
    { type: "image", data: "YWE=", mimeType: "image/jpeg" },
    { type: "image", data: "YmI=", mimeType: "image/jpeg" },
  ]);
  const content = withPreviewContent(render, [{ type: "text", text: '{"kind":"canvas"}' }]);
  assert.equal(content.length, 4);
  assert.equal(content[0].text, '{"kind":"canvas"}');
  assert.match(content[1].text, /【看板组件自检】/);
  assert.deepEqual(content[2], { type: "image", data: "YWE=", mimeType: "image/jpeg" });
  assert.deepEqual(content[3], { type: "image", data: "YmI=", mimeType: "image/jpeg" });
  assert.equal(withPreviewContent(render, "plain text")[0].text, "plain text");
  assert.equal(withPreviewContent({ ok: true, problems: [], shots: [] }, []), undefined);
});

test("a pinned widget result carries the screenshots before the model reads it", async () => {
  const f = setup();
  try {
    assert.equal(typeof f.handler, "function");
    assert.deepEqual(f.registered[0].options, { runtimes: ["openclaw"] });
    const rewritten = await f.handler(widgetEvent(), context);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, "http://127.0.0.1:1234/api/kernel/widget-preview-check");
    assert.equal(f.calls[0].headers.authorization, `Bearer ${token}`);
    assert.deepEqual(f.calls[0].body, {
      title: "封面", html: "<div>封面</div>", sessionKey: "agent:helper:explicit:livingbot-1",
    });
    assert.deepEqual(rewritten.result.details, { kind: "canvas" });
    const content = rewritten.result.content;
    assert.equal(content.length, 4);
    assert.equal(content[0].text, '{"kind":"canvas"}');
    assert.match(content[1].text, /【看板组件自检】/);
    assert.deepEqual(content[2], { type: "image", data: "YWE=", mimeType: "image/jpeg" });
    assert.deepEqual(content[3], { type: "image", data: "YmI=", mimeType: "image/jpeg" });
    // A direct show_widget call (the nested dispatch spelling) is handled the same way.
    const direct = await f.handler(
      { ...widgetEvent(), toolName: "show_widget", args: { title: "封面", pin: true, widget_code: "<div>封面</div>" } },
      context,
    );
    assert.equal(direct.result.content.length, 4);
  } finally {
    f.restore();
  }
});

test("inline, errored, foreign-runtime and unreachable checks leave the result untouched", async () => {
  const f = setup();
  try {
    const unpinned = widgetEvent({
      args: { id: "show_widget", args: { title: "行内", widget_code: "<div>x</div>" } },
    });
    assert.equal(await f.handler(unpinned, context), undefined);
    assert.equal(await f.handler(widgetEvent({ toolName: "read_file", args: {} }), context), undefined);
    assert.equal(await f.handler(widgetEvent({ isError: true }), context), undefined);
    assert.equal(await f.handler(widgetEvent(), { runtime: "codex" }), undefined);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
  const failing = setup({ status: 503 });
  try {
    assert.equal(await failing.handler(widgetEvent(), context), undefined);
    assert.equal(failing.calls.length, 1);
  } finally {
    failing.restore();
  }
  const offline = setup({ fail: true });
  try {
    assert.equal(await offline.handler(widgetEvent(), context), undefined);
  } finally {
    offline.restore();
  }
  const noShots = setup({ result: { ok: true, problems: [], shots: [] } });
  try {
    assert.equal(await noShots.handler(widgetEvent(), context), undefined);
  } finally {
    noShots.restore();
  }
  // An older kernel without the middleware registrar must not break plugin loading.
  assert.doesNotThrow(() => setup({ omits: true }));
});
