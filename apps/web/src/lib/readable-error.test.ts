import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vitest";
import { organizeErrorText } from "../pages/warehouse/format";
import { readableError, readableStatusText } from "./readable-error";

const ZH = {
  "This conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.":
    "此对话对模型来说太长了。重试无济于事。请开始新的聊天或缩短你的消息。",
  "This source couldn't be organized. Try again.": "这次没整理成，可以再试一次",
  "Temporarily disconnected. It will retry automatically.": "暂时没连上，稍后会自动再试",
  "Organizing didn't finish. Try again.": "整理没有完成，可以再试一次",
  "The task stopped. Check its results before retrying.": "任务已停止，重试前先看看结果。",
  "Something went wrong. Try again.": "出了点问题。请重试。",
  "The task didn't finish.": "工作未完成。",
};

afterEach(() => {
  i18n.activate("en");
});

describe("readableError", () => {
  it("turns kernel context overflow wording into the localized summary", () => {
    i18n.load("zh-CN", ZH);
    i18n.activate("zh-CN");
    const raw =
      "Context overflow: prompt too large for the model. Try /reset (or /new) to start a fresh session, or use a larger-context model.";
    expect(readableError(raw)).toBe(
      "此对话对模型来说太长了。重试无济于事。请开始新的聊天或缩短你的消息。",
    );
  });

  it("uses the English summary in the English UI", () => {
    i18n.activate("en");
    expect(readableError("Context overflow: prompt too large for the model (precheck).")).toBe(
      "This conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
    );
  });

  it("keeps human-written Chinese copy and replaces unknown raw English", () => {
    i18n.load("zh-CN", ZH);
    i18n.activate("zh-CN");
    expect(readableError("找不到原件，请重新定位")).toBe("找不到原件，请重新定位");
    expect(readableError("spawn pnpm ENOENT")).toBe("出了点问题。请重试。");
  });
});

describe("readableStatusText", () => {
  it("rewrites the failed-turn status in the active UI language", () => {
    const raw =
      "工作未完成。\n\nContext overflow: prompt too large for the model. Try /reset (or /new) to start a fresh session, or use a larger-context model.";
    i18n.load("zh-CN", ZH);
    i18n.activate("zh-CN");
    expect(readableStatusText(raw)).toBe(
      "工作未完成。\n\n此对话对模型来说太长了。重试无济于事。请开始新的聊天或缩短你的消息。",
    );
    i18n.load("en", {});
    i18n.activate("en");
    expect(readableStatusText(raw)).toBe(
      "The task didn't finish.\n\nThis conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
    );
  });

  it("leaves ordinary bot text alone", () => {
    i18n.activate("en");
    expect(readableStatusText("Here is the report.")).toBe("Here is the report.");
  });

  it("keeps a notice in front of the failed-turn status", () => {
    i18n.load("en", {});
    i18n.activate("en");
    expect(
      readableStatusText(
        "Model switched to local (timeout). 工作未完成。 Context overflow: prompt too large for the model. Try",
      ),
    ).toBe(
      "Model switched to local (timeout). The task didn't finish.\n\nThis conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
    );
  });
});

describe("organizeErrorText", () => {
  it("shows Chinese copy in Chinese and English copy in English", () => {
    i18n.load("zh-CN", ZH);
    i18n.activate("zh-CN");
    expect(organizeErrorText("gateway not connected")).toBe("暂时没连上，稍后会自动再试");
    expect(organizeErrorText("Context overflow: prompt too large for the model.")).toContain(
      "此对话对模型来说太长了",
    );
    i18n.load("en", {});
    i18n.activate("en");
    expect(organizeErrorText("gateway not connected")).toBe(
      "Temporarily disconnected. It will retry automatically.",
    );
    expect(organizeErrorText("Context overflow: prompt too large for the model.")).toBe(
      "This conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
    );
    expect(
      organizeErrorText(
        "派给「超级管理员」整理失败：spawn pnpm ENOENT",
      ),
    ).toBe("Something went wrong. Try again.");
  });
});
