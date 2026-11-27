import type { WidgetVisual } from "@livingbot/contracts";
import { WIDGET_THEME_VARIABLES } from "@livingbot/contracts";
import { webTokensForAppearance } from "@livingbot/ui-tokens";
import { describe, expect, it } from "vitest";
import { widgetDocument } from "./widget-document";

const visual: WidgetVisual = {
  version: 1,
  kind: "widget",
  title: "Flow",
  description: "A flow",
  format: "svg",
  code: '<svg viewBox="0 0 680 100" xmlns="http://www.w3.org/2000/svg"></svg>',
};

describe("widgetDocument", () => {
  it("defines every theme variable the widget contract publishes", () => {
    const document = widgetDocument(visual, webTokensForAppearance("light"), "light", "channel");
    for (const name of WIDGET_THEME_VARIABLES) expect(document).toContain(`--${name}:`);
  });
});
