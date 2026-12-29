// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));
const navigation = vi.hoisted(() => ({
  current: {
    id: "local",
    name: "未分组",
    bots: [],
    groups: [],
    externalConversations: [],
    botSections: [],
  },
  spaces: [
    {
      id: "local",
      name: "未分组",
      bots: [{ id: "bot-a", name: "Ada", spaceId: "local", color: "#000" }],
      groups: [],
      externalConversations: [],
      botSections: [],
    },
    {
      id: "space-b",
      name: "Beta",
      bots: [{ id: "bot-b", name: "Grace", spaceId: "space-b", color: "#000" }],
      groups: [],
      externalConversations: [],
      botSections: [],
    },
  ],
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    spaces: {
      list: {
        queryOptions: () => ({ queryKey: ["spaces"], queryFn: async () => navigation }),
      },
    },
    routines: {
      list: {
        queryKey: (options?: { input?: { botId?: string } }) => [
          "routines",
          options?.input?.botId ?? null,
        ],
      },
    },
  }),
}));
vi.mock("../lib/space-rpc", () => ({
  useSpaceRpc: () => ({ routines: { list: api.list, update: api.update } }),
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({ variant: _variant, ...props }: ComponentProps<"button"> & { variant?: string }) => (
    <button type="button" {...props} />
  ),
  NativeSelect: ({ size: _size, ...props }: ComponentProps<"select"> & { size?: string }) => (
    <select {...props} />
  ),
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
  SectionHeading: (props: ComponentProps<"h3">) => <h3 {...props} />,
  Spinner: (props: ComponentProps<"span">) => <span {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    onCheckedChange: (next: boolean) => void;
    "aria-label": string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));

import { GlobalDailyMaintenanceSettings } from "./GlobalDailyMaintenanceSettings";

afterEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

async function mount(spaceId?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.list.mockImplementation(async ({ botId }: { botId: string }) => [
    {
      id: `${botId}-daily-review`,
      builtinKind: "daily-review",
      active: true,
      crons: ["0 18 * * *"],
      timezone: "Asia/Shanghai",
    },
  ]);
  api.update.mockResolvedValue({});
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <GlobalDailyMaintenanceSettings {...(spaceId ? { spaceId } : {})} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return {
    container,
    switchNamed: (name: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!,
    close: async () => {
      await act(async () => root.unmount());
      client.clear();
    },
  };
}

it("applies a global default to bots in every space", async () => {
  const view = await mount();
  try {
    await act(async () => view.switchNamed("Enabled").click());
    expect(api.list.mock.calls.map(([input]) => input)).toEqual(
      expect.arrayContaining([{ botId: "bot-a" }, { botId: "bot-b" }]),
    );
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.update.mock.calls.map(([input]) => input.routineId)).toEqual(
      expect.arrayContaining(["bot-a-daily-review", "bot-b-daily-review"]),
    );
  } finally {
    await view.close();
  }
});

it("limits a group's default to that group's bots", async () => {
  const view = await mount("space-b");
  try {
    await act(async () => view.switchNamed("Enabled").click());
    expect(api.list.mock.calls.map(([input]) => input)).toEqual([{ botId: "bot-b" }]);
    expect(api.update.mock.calls.map(([input]) => input.routineId)).toEqual([
      "bot-b-daily-review",
    ]);
  } finally {
    await view.close();
  }
});
