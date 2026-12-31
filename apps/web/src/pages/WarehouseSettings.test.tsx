// @vitest-environment jsdom

import { toast } from "@livingbot/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WarehouseSettings } from "./WarehouseSettings";
import { writeWarehouseViewMode } from "./warehouse/view-mode";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  listSources: vi.fn(),
  readIntegrations: vi.fn(),
  sourceMap: vi.fn(),
  readWarehouseSettings: vi.fn(),
  saveWarehouseSettings: vi.fn(),
  warehouseRequest: vi.fn(),
}));

vi.mock("./warehouse/api", () => api);

vi.mock("@livingbot/ui-web", () => {
  const Switch = ({
    checked,
    onCheckedChange,
    disabled,
    ...props
  }: {
    checked: boolean;
    onCheckedChange: (next: boolean) => void;
    disabled?: boolean;
    "aria-label"?: string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={props["aria-label"]}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
    />
  );
  const NativeSelect = ({
    value,
    onChange,
    children,
    ...props
  }: {
    value: string;
    onChange: (event: { target: { value: string } }) => void;
    children: ReactNode;
    "aria-label"?: string;
  }) => (
    <select
      aria-label={props["aria-label"]}
      value={value}
      onChange={(event) => onChange({ target: { value: event.target.value } })}
    >
      {children}
    </select>
  );
  const NativeSelectOption = (props: { value: string; children: ReactNode }) => (
    <option value={props.value}>{props.children}</option>
  );
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  return { NativeSelect, NativeSelectOption, Switch, toast };
});

const mounted: { root: Root; container: HTMLElement; client: QueryClient }[] = [];

function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  const entry = { root, container, client };
  mounted.push(entry);
  return entry;
}

async function flush(times = 3) {
  for (let index = 0; index < times; index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  window.localStorage.clear();
  let autoScanOnAdd = true;
  api.readWarehouseSettings.mockReset().mockImplementation(async () => ({
    curatorBotId: "b1",
    bots: [],
    autoScanOnAdd,
  }));
  api.saveWarehouseSettings
    .mockReset()
    .mockImplementation(async (patch: { autoScanOnAdd?: boolean }) => {
      if (typeof patch.autoScanOnAdd === "boolean") autoScanOnAdd = patch.autoScanOnAdd;
      return { curatorBotId: "b1", bots: [], autoScanOnAdd };
    });
  api.listSources.mockReset().mockResolvedValue([]);
  api.readIntegrations.mockReset().mockResolvedValue({});
  api.sourceMap
    .mockReset()
    .mockResolvedValue({ sourceId: "s1", nodes: [], total: 0, truncated: false });
  api.warehouseRequest.mockReset();
  vi.mocked(toast.success).mockClear();
});

afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    await act(async () => entry.root.unmount());
    entry.container.remove();
    entry.client.clear();
  }
});

describe("WarehouseSettings", () => {
  it("自动扫描开关读取并保存设置，不放在资料仓库工具栏里", async () => {
    const view = render(<WarehouseSettings />);
    await flush();
    const toggle = view.container.querySelector(
      'button[role="switch"][aria-label="自动扫描新资料"]',
    ) as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      toggle.click();
    });
    await flush();
    expect(api.saveWarehouseSettings).toHaveBeenCalledWith({ autoScanOnAdd: false });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toast.success).toHaveBeenCalledWith("新加入的来源不会自动扫描，需要时点刷新");
  });

  it("显示方式下拉立即写入共享设置，其它地方改也会同步回来", async () => {
    const view = render(<WarehouseSettings />);
    await flush();
    const select = view.container.querySelector(
      'select[aria-label="资料仓库的显示方式"]',
    ) as HTMLSelectElement;
    expect(select).toBeTruthy();
    expect(select.value).toBe("detail");
    expect([...select.options].map((option) => option.textContent)).toEqual(["详细", "精简"]);

    await act(async () => {
      select.value = "compact";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(window.localStorage.getItem("lb-warehouse-view")).toBe("compact");
    expect(select.value).toBe("compact");

    await act(async () => {
      writeWarehouseViewMode("detail");
    });
    expect(select.value).toBe("detail");
  });

  it("设置读取失败时给出错误提示", async () => {
    api.readWarehouseSettings.mockRejectedValue(new Error("连不上工作台"));
    const view = render(<WarehouseSettings />);
    await flush();
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("资料仓库设置读取失败");
  });
});
