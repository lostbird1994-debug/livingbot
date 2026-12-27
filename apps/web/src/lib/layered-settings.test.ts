// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import {
  clearLayerSetting,
  hydrateBotSpaces,
  hydrateLayeredSettings,
  readBotSetting,
  readGroupSetting,
  scopedOverride,
  setSettingsScope,
  spaceIdForBot,
  writeLayerSetting,
} from "./layered-settings";

beforeEach(() => {
  localStorage.clear();
  hydrateLayeredSettings({}, async () => undefined);
  hydrateBotSpaces({});
  setSettingsScope({});
});

it("resolves overrides Bot → group → global and restores following", () => {
  const writes: Record<string, unknown>[] = [];
  hydrateLayeredSettings(
    {
      "livingbot.groupSettings": { g1: { conclusionFirst: false, showToolActivity: true } },
      "livingbot.botSettings": { b1: { conclusionFirst: true } },
    },
    async (patch) => {
      writes.push(patch);
    },
  );
  hydrateBotSpaces({ b1: "g1", b2: "g1", b3: "local" });
  expect(spaceIdForBot("b1")).toBe("g1");

  // The Bot's own value wins over its group.
  setSettingsScope({ botId: "b1", spaceId: "g1" });
  expect(scopedOverride<boolean>("conclusionFirst")).toBe(true);
  expect(scopedOverride<boolean>("showToolActivity")).toBe(true);
  // Nothing at any layer leaves it to the global preference.
  expect(scopedOverride<boolean>("chatAvatar")).toBeUndefined();

  // A sibling with no own value follows the group.
  setSettingsScope({ botId: "b2", spaceId: "g1" });
  expect(scopedOverride<boolean>("conclusionFirst")).toBe(false);

  // Writing an own override saves the Bot map and applies immediately.
  writeLayerSetting({ kind: "bot", botId: "b2" }, "conclusionFirst", true);
  expect(scopedOverride<boolean>("conclusionFirst")).toBe(true);
  expect(readBotSetting<boolean>("b2", "conclusionFirst")).toBe(true);
  expect(writes.at(-1)).toEqual({
    "livingbot.botSettings": {
      b1: { conclusionFirst: true },
      b2: { conclusionFirst: true },
    },
  });

  // Clearing the Bot override follows the group again.
  clearLayerSetting({ kind: "bot", botId: "b2" }, "conclusionFirst");
  expect(scopedOverride<boolean>("conclusionFirst")).toBe(false);
  expect(writes.at(-1)).toEqual({
    "livingbot.botSettings": { b1: { conclusionFirst: true } },
  });

  // Clearing the group override falls back to the global preference.
  clearLayerSetting({ kind: "group", spaceId: "g1" }, "conclusionFirst");
  expect(scopedOverride<boolean>("conclusionFirst")).toBeUndefined();
  expect(readGroupSetting<boolean>("g1", "showToolActivity")).toBe(true);
  expect(writes.at(-1)).toEqual({
    "livingbot.groupSettings": { g1: { showToolActivity: true } },
  });
});

it("keeps groups independent and drops empty records", () => {
  const writes: Record<string, unknown>[] = [];
  hydrateLayeredSettings({}, async (patch) => {
    writes.push(patch);
  });
  hydrateBotSpaces({ b1: "g1", b2: "g2" });
  setSettingsScope({ botId: "b1", spaceId: "g1" });
  writeLayerSetting({ kind: "bot", botId: "b1" }, "model", {
    credentialId: "local:alpha",
    modelId: "model-a",
  });
  setSettingsScope({ botId: "b2", spaceId: "g2" });
  expect(scopedOverride("model")).toBeUndefined();
  clearLayerSetting({ kind: "bot", botId: "b1" }, "model");
  expect(writes.at(-1)).toEqual({ "livingbot.botSettings": {} });
});
