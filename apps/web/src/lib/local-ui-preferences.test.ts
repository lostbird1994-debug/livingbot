// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
beforeEach(() => { vi.resetModules(); localStorage.clear(); });
it("restores durable settings across a new origin cache and never writes defaults over saved choices", async () => {
  const p = await import("./local-ui-preferences");
  const save = vi.fn().mockResolvedValue({}); const apply = vi.fn();
  p.hydrateLocalUiPreferences({ "livingbot.uiAppearance": "dark", "livingbot.showToolActivity": "on" }, save, apply, vi.fn());
  expect(apply).toHaveBeenCalledWith("livingbot.uiAppearance", "dark");
  expect(apply).toHaveBeenCalledWith("livingbot.showToolActivity", "on");
  expect(save).not.toHaveBeenCalled();
  p.persistLocalUiPreference("livingbot.showToolActivity", "off");
  p.persistLocalUiPreference("livingbot.showToolActivity", "on");
  await p.flushLocalUiPreferences();
  expect(save.mock.calls.map(([patch]) => patch)).toEqual([{ "livingbot.showToolActivity": "off" }, { "livingbot.showToolActivity": "on" }]);
});
it("a late bootstrap cannot overwrite a newer choice and failures are reported", async () => {
  const p = await import("./local-ui-preferences");
  const apply = vi.fn(); const failed = vi.fn(); const read = p.uiPreferenceRevision();
  p.persistLocalUiPreference("livingbot.uiAppearance", "dark");
  p.hydrateLocalUiPreferences({ "livingbot.uiAppearance": "light" }, vi.fn().mockRejectedValue(new Error("offline")), apply, failed, read);
  expect(apply).not.toHaveBeenCalled();
  await expect(p.flushLocalUiPreferences()).rejects.toThrow("offline");
  await Promise.resolve(); expect(failed).toHaveBeenCalled();
});
it("restores durable turn-title settings after the browser cache is empty", async () => {
  const p = await import("./local-ui-preferences");
  const rail = await import("./turn-rail-preference");
  const saved = { "livingbot.showTurnTitles": "off", "livingbot.turnTitleCount": "9" };
  const writer = vi.fn(async (patch) => Object.assign(saved, patch));
  p.hydrateLocalUiPreferences(saved, writer, (key, value) => {
    if (key === "livingbot.showTurnTitles") rail.setTurnTitlesEnabled(value === "on");
    if (key === "livingbot.turnTitleCount") rail.setTurnTitleCount(Number(value));
  }, vi.fn());
  expect(rail.getTurnTitlesEnabled()).toBe(false);
  expect(rail.getTurnTitleCount()).toBe(9);
  expect(writer).not.toHaveBeenCalled();
  rail.setTurnTitleCount(5);
  rail.setTurnTitlesEnabled(true);
  await p.flushLocalUiPreferences();
  expect(saved).toEqual({ "livingbot.showTurnTitles": "on", "livingbot.turnTitleCount": "5" });
});
