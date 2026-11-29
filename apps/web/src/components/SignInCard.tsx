import { Button, Input } from "@livingbot/ui-web";
import { useEffect, useState } from "react";
import type { AuthorizationAttempt } from "../../../../packages/kernel-runtime/src/authorizations";
import { createLocalAbilitiesClient, localAbilityRequest } from "../lib/local-abilities";
import { localConnection } from "../lib/local-workbench";
import { BuiCard } from "./ai/primitives";

// Resolve the token for every call so a reconnect cannot retain an old one.
const client = createLocalAbilitiesClient(async (path, init) => {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return localAbilityRequest(connection)(path, init);
});

function reason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Account sign-in for one shared connection, in the conversation. Signing in
 * stops the kernel first, so this is the user's action after the reply, and the
 * card reports the native state rather than claiming success itself.
 */
export function SignInCard({ name, onRefresh }: { name: string; onRefresh?: () => Promise<void> }) {
  const [state, setState] = useState<"checking" | "signed-out" | "authorized" | "unavailable">(
    "checking",
  );
  const [attempt, setAttempt] = useState<AuthorizationAttempt>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    client
      .authorizations()
      .then((items) => {
        if (!live) return;
        const item = items.find((entry) => entry.name === name);
        setState(!item ? "unavailable" : item.state === "authorized" ? "authorized" : "signed-out");
      })
      .catch(() => {
        if (live) setState("unavailable");
      });
    return () => {
      live = false;
    };
  }, [name]);
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(false);
    }
  }
  async function signIn() {
    await act(async () => {
      const started = await client.startAuthorization(name);
      if (started.state === "authorized") {
        setState("authorized");
        await onRefresh?.();
        return;
      }
      setAttempt(started);
    });
  }
  async function submit() {
    await act(async () => {
      await client.completeAuthorization(name, code.trim());
      setAttempt(undefined);
      setCode("");
      setState("authorized");
      await onRefresh?.();
    });
  }
  async function check() {
    if (!attempt) return;
    await act(async () => {
      const next = await client.waitAuthorization(attempt.id);
      if (!next) return;
      setAttempt(next);
      if (next.state === "authorized") {
        setState("authorized");
        await onRefresh?.();
      } else if (next.state !== "waiting") {
        setError(next.reason ?? "登录还没有完成，请重新登录");
      }
    });
  }
  const waiting = attempt?.state === "waiting";
  return (
    <BuiCard role="group" aria-label={`登录 ${name}`} className="w-full max-w-[440px] px-4 py-3.5">
      <div className="flex items-center gap-3.5">
        <span className="grid size-10 place-items-center rounded-[10px] bg-muted text-[15px] text-foreground">
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-foreground">{name}</span>
          <span className="block truncate text-[13px] text-muted-foreground">
            {state === "authorized"
              ? "已登录"
              : state === "checking"
                ? "正在读取登录状态…"
                : state === "unavailable"
                  ? "读不到这个连接，请刷新后再试"
                  : "需要你的账号授权"}
          </span>
        </span>
        {state === "authorized" ? (
          <span className="text-[13px] text-success">已登录</span>
        ) : (
          <Button
            disabled={busy || waiting || state !== "signed-out"}
            onClick={() => void signIn()}
          >
            {busy && !waiting ? "登录中…" : "登录"}
          </Button>
        )}
      </div>
      {state === "signed-out" && !waiting ? (
        <p className="mt-2 text-xs text-muted-foreground">
          点「登录」会先暂停助手，再去浏览器里用你的账号授权。
        </p>
      ) : null}
      {waiting ? (
        <div className="mt-3 flex flex-col gap-2">
          {attempt?.authorizationUrl && /^https?:\/\//i.test(attempt.authorizationUrl) ? (
            <a
              href={attempt.authorizationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[13px] underline underline-offset-2"
            >
              打开授权页面
            </a>
          ) : null}
          <Input
            aria-label="授权码"
            placeholder="浏览器地址里的 code"
            value={code}
            autoComplete="off"
            onChange={(event) => setCode(event.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !code.trim()} onClick={() => void submit()}>
              提交授权码
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void check()}>
              我已授权
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </BuiCard>
  );
}
