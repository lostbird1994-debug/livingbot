import { describe, expect, it } from "vitest";
import {
  readSpaceRules,
  SHARED_RULES_PREFERENCE,
  SPACE_RULES_MAX_LENGTH,
  SPACE_RULES_PREFERENCE,
  sharedRulesSection,
  spaceRulesSection,
  withSpaceRules,
} from "./shared-rules.js";

describe("shared rules", () => {
  it("keeps the account section unchanged", () => {
    const section = sharedRulesSection({ [SHARED_RULES_PREFERENCE]: "  金额必须给算式  " });
    expect(section).toContain("## 共享规则");
    expect(section).toContain("金额必须给算式");
    expect(sharedRulesSection(undefined)).toBe("");
  });
});

describe("workspace rules", () => {
  it("reads a workspace's own text and drops the blanks", () => {
    const rules = readSpaceRules({
      [SPACE_RULES_PREFERENCE]: JSON.stringify({ "space-1": " 只读  ", "space-2": "   ", "": "x" }),
    });
    expect(rules).toEqual({ "space-1": "只读" });
  });

  it("treats unreadable storage as no rules instead of failing a turn", () => {
    expect(readSpaceRules(undefined)).toEqual({});
    expect(readSpaceRules({ [SPACE_RULES_PREFERENCE]: "not json" })).toEqual({});
    expect(readSpaceRules({ [SPACE_RULES_PREFERENCE]: "[]" })).toEqual({});
    expect(readSpaceRules({ [SPACE_RULES_PREFERENCE]: 4 })).toEqual({});
  });

  it("caps what it reads so a stored document cannot crowd out a turn", () => {
    const rules = readSpaceRules({
      [SPACE_RULES_PREFERENCE]: JSON.stringify({
        "space-1": "x".repeat(SPACE_RULES_MAX_LENGTH + 50),
      }),
    });
    expect(rules["space-1"]).toHaveLength(SPACE_RULES_MAX_LENGTH);
  });

  it("names the workspace in the section so a turn knows which rules it carries", () => {
    expect(spaceRulesSection("客户项目", "报价必须双人复核")).toBe(
      "## 本工作区规则（客户项目，只对这个工作区的 Bot 生效，与共享规则同时有效）\n报价必须双人复核",
    );
    expect(spaceRulesSection("客户项目", "   ")).toBe("");
    expect(spaceRulesSection("  ", "有内容")).toContain("（当前工作区，");
  });

  it("adds and removes one workspace without touching the others", () => {
    const start = { "space-1": "a" };
    const added = withSpaceRules(start, "space-2", " b ");
    expect(added).toEqual({ "space-1": "a", "space-2": "b" });
    expect(start).toEqual({ "space-1": "a" });
    expect(withSpaceRules(added, "space-2", "  ")).toEqual({ "space-1": "a" });
  });
});
