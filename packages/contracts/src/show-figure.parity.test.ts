import { describe, expect, it } from "vitest";
import { figureFence, markupIssue, THEME_VARIABLES } from "../../kernel-runtime/native-plugin/show-figure.mjs";
import { parseInlineVisual } from "./inline-visual.js";
import { validateWidgetCode, WIDGET_THEME_VARIABLES } from "./widget-code.js";

const svg = '<svg viewBox="0 0 680 120"><rect fill="var(--color-text-primary)"/></svg>';
const cases: [string, "svg" | "html"][] = [
  [svg, "svg"],
  ['<svg viewBox="0 0 680 120"><rect fill="var(--nope)"/></svg>', "svg"],
  ['<svg viewBox="0 0 680 120"><rect fill="var(--color-text-primary, #000)"/></svg>', "svg"],
  ['<svg viewBox="0 0 680 120"><rect style="--lane:#888;fill:var(--lane)"/></svg>', "svg"],
  ["<p>x</p>", "html"],
  ["<!doctype html><p>x</p>", "html"],
  ["<p>localStorage</p>", "html"],
  ["<p style='position:fixed'>x</p>", "html"],
  ['<svg viewBox="0 0 100 50"></svg>', "svg"],
];

describe("desktop show_figure tool", () => {
  it("applies the same markup rules as the shared contract", () => {
    for (const [code, format] of cases)
      expect(Boolean(markupIssue(code, format)), code).toBe(Boolean(validateWidgetCode(code, format)));
  });

  it("publishes the same theme variables the contract does", () => {
    expect([...THEME_VARIABLES].sort()).toEqual([...WIDGET_THEME_VARIABLES].sort());
  });

  it("hands the model a reference the reply renderer resolves", () => {
    const markdown = figureFence({
      title: "流程", description: "流程", ref: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab", messages: ["绘制中"],
    });
    const body = markdown.split("\n").slice(1, -1).join("\n");
    const parsed = parseInlineVisual(body);
    expect(parsed?.kind).toBe("figure");
    expect(markdown).not.toContain(svg);
  });
});
