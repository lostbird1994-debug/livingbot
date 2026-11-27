import { describe, expect, it } from "vitest";
import { validateWidgetCode, WIDGET_THEME_VARIABLES } from "./widget-code.js";

const diagram = `<svg viewBox="0 0 680 120" xmlns="http://www.w3.org/2000/svg">
  <rect x="24" y="24" width="200" height="64" rx="8" fill="var(--color-background-secondary)" stroke="var(--color-border-primary)"/>
  <text x="40" y="60" fill="var(--color-text-primary)">Trigger</text>
</svg>`;

describe("validateWidgetCode", () => {
  it("accepts a diagram drawn with the renderer's own theme variables", () => {
    expect(validateWidgetCode(diagram, "svg")).toBeUndefined();
    for (const name of WIDGET_THEME_VARIABLES)
      expect(validateWidgetCode(`<p style="color:var(--${name})">x</p>`, "html")).toBeUndefined();
  });

  it("names a variable the renderer does not define, which would paint black", () => {
    const error = validateWidgetCode(
      diagram.replace("var(--color-text-primary)", "var(--color-text-main)"),
      "svg",
    );
    expect(error).toContain("--color-text-main");
    expect(error).toContain("black");
  });

  it("accepts a variable the fragment declares or gives a fallback", () => {
    expect(validateWidgetCode(`<style>:root{--lane:#888}</style><p style="color:var(--lane)">x</p>`, "html"))
      .toBeUndefined();
    expect(validateWidgetCode(`<p style="background:var(--card, #fff)">x</p>`, "html")).toBeUndefined();
  });

  it("keeps rejecting wrappers, storage, fixed layout and a malformed SVG", () => {
    expect(validateWidgetCode("<!doctype html><p>x</p>", "html")).toContain("fragment");
    expect(validateWidgetCode("<p>localStorage</p>", "html")).toContain("storage");
    expect(validateWidgetCode("<p style='position:fixed'>x</p>", "html")).toContain("in-flow");
    expect(validateWidgetCode('<svg viewBox="0 0 100 50"></svg>', "svg")).toContain("680");
    expect(validateWidgetCode('<svg viewBox="0 0 680 50"></svg><svg viewBox="0 0 680 50"></svg>', "svg"))
      .toContain("680");
  });
});
