// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { VoiceTaskCard } from "./VoiceTaskCard";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values),
  }),
}));
vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: () => null,
}));
vi.mock("@livingbot/ui-web", () => ({
  cn: (...classes: unknown[]) => classes.filter(Boolean).join(" "),
  Button: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
  Collapsible: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CollapsibleContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CollapsibleTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../ai/primitives", () => ({
  BuiCard: ({ children, ...props }: { children: ReactNode }) => <div {...props}>{children}</div>,
}));
const { localVoiceFetch } = vi.hoisted(() => ({
  localVoiceFetch: vi.fn(async () => new Response("{}", { status: 200 })),
}));
vi.mock("../../lib/local-workbench", () => ({ localVoiceFetch }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  localVoiceFetch.mockClear();
});

it("sends card actions through the authenticated local fetch", async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <VoiceTaskCard
        botId="bot-1"
        block={{
          kind: "voice_task",
          taskId: "task_39",
          title: "查询报销单",
          status: "running",
          durationSeconds: 12,
        }}
      />,
    );
  });
  const stop = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Stop"),
  );
  expect(stop).toBeTruthy();
  await act(async () => {
    stop!.click();
  });
  expect(localVoiceFetch).toHaveBeenCalledWith(
    "/api/voice/tasks/task_39/cancel",
    expect.objectContaining({ method: "POST" }),
  );
});

it("shows the refusal reason a failed action returns instead of its status code", async () => {
  localVoiceFetch.mockResolvedValueOnce(
    new Response(
      JSON.stringify({ ok: false, message: "暂时连不上 MiniSkydive，稍后再试一次" }),
      { status: 409 },
    ),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <VoiceTaskCard
        botId="bot-1"
        block={{
          kind: "voice_task",
          taskId: "task_39",
          title: "查询报销单",
          status: "running",
          durationSeconds: 12,
        }}
      />,
    );
  });
  const stop = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Stop"),
  );
  await act(async () => {
    stop!.click();
  });
  expect(container.textContent).toContain("暂时连不上 MiniSkydive");
  expect(container.textContent).not.toContain("409");
});
