import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasAliases, registerWidgetRouting, widgetToolCall } from "./widget-routing.mjs";

const svg = '<svg viewBox="0 0 680 120"><rect width="10" height="10" fill="var(--color-text-primary)"/></svg>';

test("an inline widget is sent to show_figure, a pinned dashboard is not", () => {
  const inline = widgetToolCall({ toolName: "show_widget", params: { widget_code: svg } });
  assert.equal(inline.block, true);
  assert.match(inline.blockReason, /show_figure/);
  assert.equal(widgetToolCall({ toolName: "show_widget", params: { widget_code: svg, pin: true } })?.block, undefined);
  assert.equal(widgetToolCall({ toolName: "read_file", params: {} }), undefined);
});

test("a pinned dashboard gets the colour names its canvas defines", () => {
  const allowed = widgetToolCall({ toolName: "show_widget", params: { widget_code: svg, pin: true } });
  const code = allowed.params.widget_code;
  assert.ok(code.includes("--color-text-primary:var(--text-strong)"));
  assert.deepEqual([...new Set([...code.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]))]
    .filter((name) => !["surface", "card", "elevated", "text", "text-strong", "muted", "border",
      "border-strong", "accent", "ok", "warn", "danger", "info", "font-body", "font-mono"].includes(name) &&
      !code.includes(`--${name}:`)), []);
});

test("the dispatch wrapper follows the same rule", () => {
  const blocked = widgetToolCall({ toolName: "dispatch_action", params: { id: "show_widget", args: { widget_code: svg } } });
  assert.equal(blocked.block, true);
  const allowed = widgetToolCall({ toolName: "dispatch_action", params: { id: "show_widget", args: { widget_code: svg, pin: true } } });
  assert.ok(allowed.params.args.widget_code.includes("--color-text-primary:var(--text-strong)"));
  assert.equal(widgetToolCall({ toolName: "dispatch_action", params: { id: "livingbot_deliver_file", args: {} } }), undefined);
});

test("markup that already uses the canvas palette is left alone", () => {
  const code = '<svg viewBox="0 0 680 120"><rect fill="var(--text)"/></svg>';
  assert.equal(canvasAliases(code), code);
});

test("the hook is registered once on the tool boundary", () => {
  const events = [];
  registerWidgetRouting({ on: (name, handler) => events.push([name, handler]) });
  assert.deepEqual(events.map(([name]) => name), ["before_tool_call"]);
  assert.equal(events[0][1]({ toolName: "show_widget", params: { widget_code: svg } }).block, true);
});
