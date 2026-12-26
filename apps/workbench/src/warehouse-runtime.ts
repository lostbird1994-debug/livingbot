import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { connect } from "node:net";

export type RuntimeState = "stopped" | "starting" | "running" | "failed";

export type RuntimeView = {
  state: RuntimeState;
  port?: number;
  error?: string;
  startedAt?: number;
  /** Last few log lines, useful when startup fails. */
  logs?: string[];
};

type Run = {
  child: ChildProcess;
  state: "starting" | "running" | "failed";
  port?: number;
  startedAt: number;
  logs: string[];
  error?: string;
  pid: number;
};

const MAX_LOGS = 200;
const START_TIMEOUT_MS = 60_000;
const PORT_PATTERNS = [
  /https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})/i,
  /Local:\s+https?:\/\/\S+:(\d{2,5})/i,
  /listening on[^\d]*(\d{2,5})/i,
];

/** Only a single plain command; chained shell operators or substitutions are refused. */
export function assertStartCommand(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) throw new Error("这个项目没找到启动命令");
  if (/[;&|`$()<>\n\r]/.test(trimmed)) {
    throw new Error("启动命令看起来不对劲，已拒绝执行");
  }
  return trimmed;
}

function probePort(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Runs each project's start command as its own process group so stopping reaches the dev
 * server's children too. Nothing here is persisted: a restart of the app forgets every run.
 */
export class WarehouseRuntime {
  private readonly runs = new Map<string, Run>();
  private readonly pollers = new Map<string, NodeJS.Timeout>();
  private readonly exits = new Map<string, NodeJS.Timeout>();

  view(id: string): RuntimeView {
    const run = this.runs.get(id);
    if (!run) return { state: "stopped" };
    return {
      state: run.state,
      ...(run.port ? { port: run.port } : {}),
      ...(run.error ? { error: run.error } : {}),
      startedAt: run.startedAt,
      ...(run.state === "failed" ? { logs: run.logs.slice(-8) } : {}),
    };
  }

  tryView(id: string): RuntimeView | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    return this.view(id);
  }

  async start(id: string, cwd: string, command: string, knownPort?: number): Promise<RuntimeView> {
    const existing = this.runs.get(id);
    if (existing && existing.state !== "failed") return this.view(id);
    if (existing) this.runs.delete(id);
    const safeCommand = assertStartCommand(command);

    const child = spawn("/bin/zsh", ["-lc", safeCommand], {
      cwd,
      env: { ...process.env, FORCE_COLOR: "0", BROWSER: "none" },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const run: Run = {
      child,
      state: "starting",
      port: knownPort,
      startedAt: Date.now(),
      logs: [],
      pid: child.pid ?? 0,
    };
    this.runs.set(id, run);

    const onLine = (line: string) => {
      const text = line.trim();
      if (!text) return;
      run.logs.push(text);
      if (run.logs.length > MAX_LOGS) run.logs.splice(0, run.logs.length - MAX_LOGS);
      if (!run.port) {
        for (const pattern of PORT_PATTERNS) {
          const match = pattern.exec(text);
          if (match) {
            run.port = Number(match[1]);
            break;
          }
        }
      }
    };
    let bufferedOut = "";
    let bufferedErr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      bufferedOut += chunk.toString("utf8");
      const lines = bufferedOut.split(/\r?\n/);
      bufferedOut = lines.pop() ?? "";
      for (const line of lines) onLine(line);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      bufferedErr += chunk.toString("utf8");
      const lines = bufferedErr.split(/\r?\n/);
      bufferedErr = lines.pop() ?? "";
      for (const line of lines) onLine(line);
    });

    child.once("exit", (code, signal) => {
      if (bufferedOut.trim()) onLine(bufferedOut);
      if (bufferedErr.trim()) onLine(bufferedErr);
      if (this.runs.get(id) !== run) return;
      this.clearPollers(id);
      const wasRunning = run.state === "running";
      if (wasRunning) {
        // The process ended on its own after having been reachable: it is simply stopped now.
        this.runs.delete(id);
        return;
      }
      run.state = "failed";
      run.error =
        code !== null ? `启动失败（退出码 ${code}）` : `启动失败（信号 ${signal ?? "unknown"}）`;
    });

    const deadline = Date.now() + START_TIMEOUT_MS;
    const poll = async () => {
      if (this.runs.get(id) !== run) return;
      if (run.port && (await probePort(run.port))) {
        if (this.runs.get(id) === run && run.state === "starting") run.state = "running";
        return;
      }
      if (Date.now() > deadline) {
        if (run.state === "starting") {
          run.state = "failed";
          run.error = "启动超时（60 秒内没有监听到端口）";
        }
        this.clearPollers(id);
        return;
      }
      const timer = setTimeout(() => void poll(), 300);
      this.pollers.set(id, timer);
    };
    void poll();
    return this.view(id);
  }

  async stop(id: string): Promise<RuntimeView> {
    const run = this.runs.get(id);
    if (!run) return { state: "stopped" };
    this.clearPollers(id);
    this.runs.delete(id);
    if (run.pid > 0) {
      try {
        process.kill(-run.pid, "SIGTERM");
      } catch {
        try {
          run.child.kill("SIGTERM");
        } catch {
          // Already gone.
        }
      }
      const timer = setTimeout(() => {
        this.exits.delete(id);
        try {
          process.kill(-run.pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }, 3000);
      timer.unref?.();
      this.exits.set(id, timer);
      run.child.once("exit", () => {
        const pending = this.exits.get(id);
        if (pending) clearTimeout(pending);
        this.exits.delete(id);
      });
    }
    return { state: "stopped" };
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.runs.keys()]) await this.stop(id);
  }

  private clearPollers(id: string): void {
    const poller = this.pollers.get(id);
    if (poller) clearTimeout(poller);
    this.pollers.delete(id);
  }
}
