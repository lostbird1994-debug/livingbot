// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adoptConnection, forgetConnection } from "../lib/local-workbench";
import { SignInCard } from "./SignInCard";

let root: Root;
let container: HTMLDivElement;
let calls: string[];

function reply(body: unknown) {
  return { ok: true, json: async () => body } as Response;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  adoptConnection({ origin: "http://127.0.0.1:9999", token: "test-token" });
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path === "/api/authorizations")
        return reply([
          {
            name: "QQ 邮箱",
            authorization: "oauth",
            state: "sign-in-required",
            hasTokens: false,
            checkedAt: 1,
          },
        ]);
      if (path.endsWith("/start"))
        return reply({
          id: "attempt-1",
          name: "QQ 邮箱",
          state: "waiting",
          startedAt: 1,
          authorizationUrl: "https://example.test/authorize",
        });
      return reply({
        name: "QQ 邮箱",
        authorization: "oauth",
        state: "authorized",
        hasTokens: true,
        checkedAt: 2,
      });
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  forgetConnection();
});

function button(name: string) {
  return [...container.querySelectorAll("button")].find((item) => item.textContent === name);
}

it("shows the connection's real state, starts the sign-in and finishes with the code", async () => {
  const refreshed = vi.fn(async () => undefined);
  await act(async () => {
    root.render(<SignInCard name="QQ 邮箱" onRefresh={refreshed} />);
  });
  expect(container.textContent).toContain("需要你的账号授权");
  expect(container.textContent).toContain("会先暂停助手");

  await act(async () => button("登录")!.click());
  expect(calls).toContain("/api/authorizations/QQ%20%E9%82%AE%E7%AE%B1/start");
  expect(container.textContent).toContain("打开授权页面");
  const link = container.querySelector("a");
  expect(link?.getAttribute("href")).toBe("https://example.test/authorize");

  const input = container.querySelector('input[aria-label="授权码"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "fake-code",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("提交授权码")!.click());
  expect(calls).toContain("/api/authorizations/QQ%20%E9%82%AE%E7%AE%B1/code");
  expect(container.textContent).toContain("已登录");
  expect(refreshed).toHaveBeenCalled();
});

it("reports a refused sign-in instead of claiming success", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/authorizations") return reply([]);
      return reply({ error: "助手正在运行，请稍后再试" });
    }),
  );
  await act(async () => {
    root.render(<SignInCard name="QQ 邮箱" />);
  });
  expect(container.textContent).toContain("读不到这个连接");
});

it("still offers a way back in when the stored sign-in cannot connect", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path === "/api/authorizations")
        return reply([
          {
            name: "QQ 邮箱",
            authorization: "oauth",
            state: "authorized",
            hasTokens: true,
            checkedAt: 1,
            ready: false,
          },
        ]);
      return reply({
        id: "attempt-2",
        name: "QQ 邮箱",
        state: "waiting",
        startedAt: 2,
        authorizationUrl: "https://example.test/authorize",
      });
    }),
  );
  await act(async () => {
    root.render(<SignInCard name="QQ 邮箱" />);
  });
  // A stored grant that no longer connects must not read as a working sign-in.
  expect(container.textContent).toContain("已登录，但连不上");

  await act(async () => button("重新登录")!.click());
  expect(calls).toContain("/api/authorizations/QQ%20%E9%82%AE%E7%AE%B1/start");
  expect(container.textContent).toContain("打开授权页面");
});
