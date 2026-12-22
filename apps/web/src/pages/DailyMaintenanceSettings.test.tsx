// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
}));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    routines: {
      list: {
        queryKey: () => ["routines"],
        queryOptions: (options: Record<string, unknown>) => ({
          ...options,
          queryKey: ["routines"],
          queryFn: api.list,
        }),
      },
    },
  }),
}));
vi.mock("../lib/space-rpc", () => ({
  useSpaceRpc: () => ({ routines: { update: api.update } }),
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

import { DailyMaintenanceSettings } from "./DailyMaintenanceSettings";

const routine = (kind: string, active: boolean, cron: string) => ({
  id: kind,
  builtinKind: kind,
  active,
  crons: [cron],
  timezone: "Asia/Shanghai",
});

afterEach(() => vi.clearAllMocks());

async function mount(routines?: ReturnType<typeof routine>[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.list.mockResolvedValue(
    routines ?? [
      routine("daily-review", true, "0 18 * * *"),
      routine("memory-organization", false, "10 18 * * *"),
      routine("workspace-organization", true, "20 18 * * *"),
    ],
  );
  api.update.mockResolvedValue({});
  const container = document.createElement("div");
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <DailyMaintenanceSettings botId="bot" />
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

it("shows each item's own state and toggles one routine at a time", async () => {
  const view = await mount();
  try {
    expect(view.container.querySelector('[data-testid="daily-maintenance-settings"]')).not.toBeNull();
    expect(view.switchNamed("Enabled").getAttribute("aria-checked")).toBe("true");
    expect(view.switchNamed("Review conversations").getAttribute("aria-checked")).toBe("true");
    expect(view.switchNamed("Tidy memory").getAttribute("aria-checked")).toBe("false");
    expect(view.switchNamed("Tidy workspace").getAttribute("aria-checked")).toBe("true");
    await act(async () => view.switchNamed("Tidy memory").click());
    expect(api.update).toHaveBeenCalledWith({
      routineId: "memory-organization",
      active: true,
    });
  } finally {
    await view.close();
  }
});

it("shows only the maintenance routines this Bot has", async () => {
  const view = await mount([routine("daily-review", true, "0 18 * * *")]);
  try {
    expect(view.container.textContent).toContain("Includes 1 item");
    expect(view.switchNamed("Review conversations")).not.toBeNull();
    expect(view.container.querySelector('button[aria-label="Tidy memory"]')).toBeNull();
    expect(view.switchNamed("Enabled").getAttribute("aria-checked")).toBe("true");
  } finally {
    await view.close();
  }
});

it("switches the whole set together and keeps the three runs ten minutes apart", async () => {
  const view = await mount();
  try {
    await act(async () => view.switchNamed("Enabled").click());
    expect(api.update.mock.calls.map(([input]) => input)).toEqual([
      { routineId: "daily-review", active: false },
      { routineId: "memory-organization", active: false },
      { routineId: "workspace-organization", active: false },
    ]);
    api.update.mockClear();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const select = view.container.querySelector("select")!;
    expect(select.value).toBe(String(18 * 60));
    await act(async () => {
      select.value = String(20 * 60);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api.update.mock.calls.map(([input]) => input)).toEqual([
      { routineId: "daily-review", crons: ["0 20 * * *"] },
      { routineId: "memory-organization", crons: ["10 20 * * *"] },
      { routineId: "workspace-organization", crons: ["20 20 * * *"] },
    ]);
  } finally {
    await view.close();
  }
});
