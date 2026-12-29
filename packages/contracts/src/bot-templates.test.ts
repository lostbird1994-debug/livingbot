import { describe, expect, it } from "vitest";
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATE_SKILLS,
  BOT_TEMPLATES,
  botTemplate,
  botTemplateGroups,
  botTemplateMatches,
  botTemplateSkillText,
  freeBotName,
} from "./bot-templates.js";

describe("built-in bot templates", () => {
  it("ships all 24 templates in six categories", () => {
    expect(BOT_TEMPLATES).toHaveLength(24);
    expect(new Set(BOT_TEMPLATES.map((template) => template.id)).size).toBe(24);
    for (const category of BOT_TEMPLATE_CATEGORIES) {
      expect(BOT_TEMPLATES.some((template) => template.category === category)).toBe(true);
    }
  });

  it("gives every template a name, a line, an identity and two example lines", () => {
    for (const template of BOT_TEMPLATES) {
      expect(template.name.trim()).toBeTruthy();
      expect(template.line.trim()).toBeTruthy();
      expect(template.watches.trim()).toBeTruthy();
      expect(template.does.trim()).toBeTruthy();
      expect(template.reports.trim()).toBeTruthy();
      expect(template.example).toHaveLength(2);
      expect(template.firstChat.trim()).toBeTruthy();
      expect(template.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it("only uses known skills, which all carry a SKILL.md text and a summary line", () => {
    const known = new Set<string>(BOT_TEMPLATE_SKILLS);
    for (const template of BOT_TEMPLATES) {
      for (const skill of template.skills) expect(known.has(skill)).toBe(true);
    }
    for (const skill of BOT_TEMPLATE_SKILLS) {
      const text = botTemplateSkillText(skill);
      expect(text).toContain(`name: ${skill}`);
      expect(text).toContain("description:");
      expect(text).toContain("# ");
    }
  });

  it("finds templates by id and by Chinese or English words", () => {
    expect(botTemplate("pr-review")?.category).toBe("coding");
    expect(botTemplate("missing")).toBeNull();
    expect(botTemplateMatches(botTemplate("pr-review")!, "审阅")).toBe(true);
    expect(botTemplateMatches(botTemplate("email-digest")!, "google")).toBe(true);
    expect(botTemplateMatches(botTemplate("pr-review")!, "邮件")).toBe(false);
    expect(botTemplateGroups(() => true)).toHaveLength(BOT_TEMPLATE_CATEGORIES.length);
  });

  it("numbers a bot name that is already taken", () => {
    expect(freeBotName("审阅助手", [])).toBe("审阅助手");
    expect(freeBotName("审阅助手", ["审阅助手"])).toBe("审阅助手 2");
    expect(freeBotName("审阅助手", ["审阅助手", "审阅助手 2"])).toBe("审阅助手 3");
  });
});
