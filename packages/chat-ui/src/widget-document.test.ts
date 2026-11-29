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
  it("styles the guide's coloured node classes instead of leaving them black", () => {
    const light = widgetDocument(visual, webTokensForAppearance("light"), "light", "channel");
    expect(light).toContain(".c-blue{fill:#E6F1FB;stroke:#185FA5}");
    expect(light).toContain(".c-blue .th,.c-blue .t{fill:#0C447C}");
    expect(light).toContain(".c-gray{fill:#F1EFE8;stroke:#5F5E5A}");
    expect(light).toContain(".node{cursor:pointer}");
    const dark = widgetDocument(visual, webTokensForAppearance("dark"), "dark", "channel");
    expect(dark).toContain(".c-blue{fill:#0C447C;stroke:#B5D4F4}");
    expect(dark).toContain(".c-amber{fill:#633806;stroke:#FAC775}");
  });

  it("defines every theme variable the widget contract publishes", () => {
    const document = widgetDocument(visual, webTokensForAppearance("light"), "light", "channel");
    for (const name of WIDGET_THEME_VARIABLES) expect(document).toContain(`--${name}:`);
  });
});
