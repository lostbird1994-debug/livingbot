import { formatCron } from "@livingbot/core";
import { afterEach, describe, expect, it } from "vitest";
import { cronLabels } from "./cron";
import { resetI18nForTests } from "./i18n";

afterEach(() => resetI18nForTests());

describe("cronLabels", () => {
  it("translates schedules into 简体中文", () => {
    resetI18nForTests("zh-CN");
    const labels = cronLabels();
    expect(formatCron("0 8 * * 1-5", labels)).toBe("工作日 8:00");
    expect(formatCron("*/5 * * * *", labels)).toBe("每5分钟");
    expect(formatCron("43 */2 * * *", labels)).toBe("每2小时43分");
  });
});
