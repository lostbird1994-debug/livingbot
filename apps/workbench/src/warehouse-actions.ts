import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type LocalAction = "open" | "reveal" | "editor" | "terminal";

async function open(args: string[]): Promise<void> {
  await run("/usr/bin/open", args, { timeout: 10_000 });
}

/**
 * Hand a local path to macOS. Every argument goes through an argv array — never a shell —
 * so a path from a scanned map cannot inject a command.
 */
export async function openLocalAction(path: string, action: LocalAction): Promise<void> {
  if (action === "reveal") {
    await open(["-R", path]);
    return;
  }
  if (action === "open") {
    await open([path]);
    return;
  }
  if (action === "terminal") {
    try {
      await open(["-a", "Terminal", path]);
    } catch {
      throw new Error("打不开终端，请确认系统里有「终端」应用");
    }
    return;
  }
  try {
    await open(["-a", "Visual Studio Code", path]);
  } catch {
    try {
      await open(["-b", "com.microsoft.VSCode", path]);
    } catch {
      throw new Error("没找到编辑器，可以先装 VS Code 或在访达里打开");
    }
  }
}
