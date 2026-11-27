// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copy-text";

function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

function execCommand(result: boolean) {
  const command = vi.fn(() => result);
  Object.defineProperty(document, "execCommand", { value: command, configurable: true });
  return command;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

describe("copyText", () => {
  it("writes through the clipboard API when it is granted", async () => {
    const writeText = vi.fn(async () => {});
    clipboard(writeText);
    const command = execCommand(true);

    await copyText("/workspace/tasks/t-1/report.xlsx");

    expect(writeText).toHaveBeenCalledExactlyOnceWith("/workspace/tasks/t-1/report.xlsx");
    expect(command).not.toHaveBeenCalled();
  });

  it("copies the selection when the host refuses the clipboard grant", async () => {
    clipboard(async () => {
      throw new Error("Write permission denied.");
    });
    const command = execCommand(true);

    await copyText("/workspace/tasks/t-1/report.xlsx");

    expect(command).toHaveBeenCalledExactlyOnceWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("reports a failure instead of claiming the path was copied", async () => {
    clipboard(async () => {
      throw new Error("Write permission denied.");
    });
    execCommand(false);

    await expect(copyText("/workspace/tasks/t-1/report.xlsx")).rejects.toThrow("复制失败");
    expect(document.querySelector("textarea")).toBeNull();
  });
});
