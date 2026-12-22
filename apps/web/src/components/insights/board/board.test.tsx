// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarList } from "./BarList";
import { Badge, BoardCard, BoardNotes, SubBar } from "./Card";
import { BoardSkeleton, EmptyState, TabError } from "./EmptyState";
import { HeatMap } from "./HeatMap";
import { LineChart } from "./LineChart";
import { LegendChips, Segmented } from "./Segmented";
import { Sparkline } from "./Sparkline";
import { StackedBars } from "./StackedBars";
import { StatStrip } from "./StatStrip";
import { resolveBoardTheme, seriesColor, toolCategoryColor, watchBoardTheme } from "./theme";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
  });
  return container;
}

describe("board theme", () => {
  it("follows the app appearance and reacts when it changes", async () => {
    delete document.documentElement.dataset.theme;
    const seen: string[] = [];
    const stop = watchBoardTheme((theme) => seen.push(theme));
    try {
      expect(seen).toEqual(["dark"]);
      expect(resolveBoardTheme()).toBe("dark");
      document.documentElement.dataset.theme = "light";
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(seen.at(-1)).toBe("light");
      expect(resolveBoardTheme()).toBe("light");
      document.documentElement.dataset.theme = "porcelain";
      expect(resolveBoardTheme()).toBe("light");
      document.documentElement.dataset.theme = "indigo";
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(seen.at(-1)).toBe("dark");
      expect(resolveBoardTheme()).toBe("dark");
    } finally {
      stop();
      delete document.documentElement.dataset.theme;
    }
    expect(seriesColor(0)).toBe("var(--board-series-1)");
    expect(seriesColor(5)).toBe("var(--board-series-1)");
    expect(toolCategoryColor("connector")).toBe("var(--board-series-2)");
  });
});

describe("StatStrip", () => {
  it("renders every stat with optional sub text and delta colour", async () => {
    const el = await render(
      <StatStrip
        items={[
          {
            key: "runs",
            label: "运行次数",
            value: "2,492",
            valueTitle: "2,492 次运行",
            sub: "完成 2,241",
            delta: { text: "较上期 ↑ 12%", direction: "up", tone: "good" },
          },
          { key: "rate", label: "成功率", value: "91.2%" },
        ]}
      />,
    );
    const cells = el.querySelectorAll(".grid > div");
    expect(cells).toHaveLength(2);
    expect(cells[0]?.textContent).toContain("运行次数");
    expect(cells[0]?.textContent).toContain("2,492");
    expect(cells[0]?.textContent).toContain("完成 2,241");
    expect(cells[0]?.querySelector('[title="2,492 次运行"]')).not.toBeNull();
    const delta = cells[0]?.querySelector(".tabular-nums:last-child") as HTMLElement | null;
    expect(delta?.style.color).toBe("var(--board-success)");
    expect(cells[1]?.textContent).toBe("成功率91.2%");
  });
});

describe("BarList", () => {
  it("shows an empty message when there are no rows", async () => {
    const el = await render(<BarList rows={[]} emptyText="暂无工具" />);
    expect(el.textContent).toContain("暂无工具");
  });

  it("renders value labels, shares, peak-relative bars and clickable rows", async () => {
    const onClick = vi.fn();
    const el = await render(
      <BarList
        rows={[
          { key: "a", label: "exec", value: 100, valueLabel: "100 次", share: 0.5, onClick },
          { key: "b", label: "process", value: 50, sublabel: "内置", share: 0.25, color: "red" },
        ]}
      />,
    );
    const buttons = el.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toContain("exec");
    expect(buttons[0]?.textContent).toContain("100 次");
    expect(buttons[0]?.textContent).toContain("50%");
    const bars = [...el.querySelectorAll("span[aria-hidden='true'] > span")] as HTMLElement[];
    expect(bars.map((bar) => bar.style.width)).toEqual(["50%", "25%"]);
    expect(bars[1]?.style.background).toBe("red");
    expect(el.textContent).toContain("内置");
    await act(async () => buttons[0]?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Segmented and LegendChips", () => {
  it("toggles options and legend entries", async () => {
    const onChange = vi.fn();
    const el = await render(
      <Segmented
        label="指标"
        value="tokens"
        options={[
          { key: "tokens", label: "Token" },
          { key: "runs", label: "运行" },
        ]}
        onChange={onChange}
      />,
    );
    const buttons = el.querySelectorAll("button");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => buttons[1]?.click());
    expect(onChange).toHaveBeenCalledWith("runs");

    const onToggle = vi.fn();
    await render(
      <LegendChips
        items={[
          { key: "chat", label: "普通对话", color: "red", detail: "60%" },
          { key: "routine", label: "例行任务", color: "blue" },
        ]}
        hidden={new Set(["routine"])}
        onToggle={onToggle}
      />,
    );
    const chips = container.querySelectorAll("button");
    expect(chips[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(chips[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(chips[1]?.className).toContain("line-through");
    await act(async () => chips[1]?.click());
    expect(onToggle).toHaveBeenCalledWith("routine");
  });
});

describe("charts", () => {
  it("StackedBars renders columns, previous line and selects buckets", async () => {
    const onSelect = vi.fn();
    const el = await render(
      <StackedBars
        ariaLabel="每日运行趋势"
        buckets={[
          { key: "d1", label: "12-20" },
          { key: "d2", label: "12-21" },
        ]}
        series={[
          { key: "completed", label: "完成", color: "green" },
          { key: "failed", label: "失败", color: "red" },
        ]}
        values={{ d1: { completed: 3, failed: 1 }, d2: { completed: 5 } }}
        previousTotals={[2, 4]}
        selectedKey="d1"
        onSelect={onSelect}
      />,
    );
    expect(el.querySelector("svg")).not.toBeNull();
    expect(el.querySelector('polyline[stroke-dasharray="4 4"]')).not.toBeNull();
    const hits = el.querySelectorAll('rect[role="button"]');
    expect(hits).toHaveLength(2);
    expect(hits[1]?.getAttribute("aria-label")).toContain("5");
    await act(async () =>
      (hits[0] as SVGRectElement).dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(onSelect).toHaveBeenCalledWith("d1");
    expect(el.querySelectorAll("rect[fill='green']").length).toBeGreaterThanOrEqual(2);
  });

  it("StackedBars shows an empty message when all values are zero", async () => {
    const el = await render(
      <StackedBars
        ariaLabel="空"
        buckets={[{ key: "d1", label: "12-20" }]}
        series={[{ key: "completed", label: "完成", color: "green" }]}
        values={{ d1: { completed: 0 } }}
      />,
    );
    expect(el.textContent).toContain("所选区间没有数据");
  });

  it("LineChart breaks lines on nulls and renders tooltip on hover", async () => {
    const el = await render(
      <LineChart
        ariaLabel="首响趋势"
        labels={["12-18", "12-19", "12-20", "12-21"]}
        series={[
          { key: "p50", label: "P50", color: "teal", values: [10, null, 20, 30] },
          { key: "prev", label: "上期", color: "grey", values: [8, 12, 18, 24], dashed: true },
        ]}
        formatValue={(value) => `${value}ms`}
      />,
    );
    expect(el.querySelectorAll("polyline")).toHaveLength(2);
    expect(el.querySelectorAll("circle").length).toBeGreaterThanOrEqual(1);
    expect(el.querySelector('polyline[stroke-dasharray="4 4"]')).not.toBeNull();
    const hits = el.querySelectorAll("[role='button']");
    expect(hits.length).toBeGreaterThan(0);
    await act(async () => {
      hits[1]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(el.textContent).toContain("12-19");
  });

  it("LineChart shows an empty message without positive values", async () => {
    const el = await render(
      <LineChart
        ariaLabel="空"
        labels={["12-20"]}
        series={[{ key: "a", label: "A", color: "red", values: [null] }]}
      />,
    );
    expect(el.textContent).toContain("所选区间没有数据");
  });

  it("HeatMap renders 365 cells, reports selection and shows custom tooltip", async () => {
    const onSelectDay = vi.fn();
    const el = await render(
      <HeatMap
        days={[
          { day: "2026-12-20", value: 10 },
          { day: "2026-12-21", value: 40 },
        ]}
        metricLabel="Token"
        valueFormat={(value) => `${value} 枚`}
        selectedDay="2026-12-20"
        onSelectDay={onSelectDay}
        renderTooltip={(day, value) => `${day} 用了 ${value}`}
      />,
    );
    const cells = el.querySelectorAll("button");
    expect(cells).toHaveLength(365);
    const last = cells[364] as HTMLButtonElement;
    expect(last.getAttribute("aria-label")).toBe("2026-12-21 Token 40 枚");
    expect(last.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      last.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(el.textContent).toContain("2026-12-21 用了 40");
    await act(async () => last.click());
    expect(onSelectDay).toHaveBeenCalledWith("2026-12-21");
  });

  it("HeatMap handles an empty day list", async () => {
    const el = await render(<HeatMap days={[]} metricLabel="运行" />);
    expect(el.textContent).toContain("暂无活动数据");
  });

  it("Sparkline returns nothing for empty series and draws a dot for one point", async () => {
    const el = await render(<Sparkline values={[]} />);
    expect(el.innerHTML).toBe("");
    await render(<Sparkline values={[4]} ariaLabel="趋势" />);
    expect(el.querySelector("circle")).not.toBeNull();
    expect(el.querySelector("svg")?.getAttribute("aria-label")).toBe("趋势");
  });
});

describe("cards and states", () => {
  it("renders cards, notes, badges and skeleton status", async () => {
    const el = await render(
      <div>
        <BoardCard title="卡片" subtitle="副标题" action={<button type="button">操作</button>}>
          <BoardNotes notes={["口径一", "口径二"]} />
          <Badge color="var(--board-success)">成功</Badge>
          <SubBar value={0.5} />
        </BoardCard>
        <BoardSkeleton />
        <EmptyState title="还没有数据" hint="换个时间范围试试" />
        <TabError message="加载失败" onRetry={() => {}} />
      </div>,
    );
    expect(el.textContent).toContain("卡片");
    expect(el.textContent).toContain("口径二");
    expect(el.textContent).toContain("成功");
    expect(el.querySelector('[role="status"]')?.textContent).toContain("正在加载运行数据");
    expect(el.textContent).toContain("还没有数据");
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("加载失败");
    expect(el.textContent).toContain("重试");
  });
});
