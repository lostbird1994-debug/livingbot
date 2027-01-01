import { afterEach, describe, expect, it, vi } from "vitest";

const localConnectionMock = vi.hoisted(() => vi.fn());

vi.mock("./local-workbench", () => ({
  localConnected: () => true,
  localConnection: localConnectionMock,
  useLocalInventoryUpdates: () => undefined,
}));

import {
  GoalApiError,
  formatCny,
  goalStatusLabel,
  localGoals,
  metricCurrentText,
  metricProgress,
  metricTargetText,
  taskStatusDetail,
} from "./local-goals";
import type { GoalMetricSummary } from "./local-goals";

function metric(overrides: Partial<GoalMetricSummary> = {}): GoalMetricSummary {
  return {
    id: "m1",
    name: "订单数",
    unit: "单",
    direction: "gte",
    target: 100,
    measure: "read column: orders",
    satisfied: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  localConnectionMock.mockReset();
});

describe("formatting helpers", () => {
  it("formats yuan amounts with two decimals", () => {
    expect(formatCny(0)).toBe("¥0.00");
    expect(formatCny(12.3)).toBe("¥12.30");
    expect(formatCny(Number.NaN)).toBe("¥0.00");
  });

  it("renders targets for every direction", () => {
    expect(metricTargetText(metric({ direction: "gte", target: 100, unit: "单" }))).toBe("≥ 100单");
    expect(metricTargetText(metric({ direction: "lte", target: 5, unit: "%" }))).toBe("≤ 5%");
    expect(metricTargetText(metric({ direction: "eq", target: 3, unit: "个" }))).toBe("= 3个");
    expect(metricTargetText(metric({ direction: "range", target: [1, 2], unit: "天" }))).toBe(
      "1–2天",
    );
  });

  it("estimates progress for single-value targets and clamps to 0–100", () => {
    expect(metricProgress(metric({ currentValue: undefined }))).toBe(0);
    expect(metricProgress(metric({ currentValue: 50 }))).toBe(50);
    expect(metricProgress(metric({ currentValue: 500 }))).toBe(100);
    expect(metricProgress(metric({ target: 0, currentValue: 0 }))).toBe(100);
    expect(metricProgress(metric({ target: 0, currentValue: 2 }))).toBe(100);
    expect(
      metricProgress(metric({ direction: "lte", target: 5, unit: "%", currentValue: 4 })),
    ).toBe(100);
    expect(
      metricProgress(metric({ direction: "lte", target: 5, unit: "%", currentValue: 10 })),
    ).toBe(50);
    expect(metricProgress(metric({ direction: "eq", target: 4, currentValue: 2 }))).toBe(50);
    expect(metricProgress(metric({ direction: "eq", target: 4, currentValue: 4 }))).toBe(100);
  });

  it("estimates progress for range targets", () => {
    const range = { direction: "range" as const, target: [10, 20] as [number, number] };
    expect(metricProgress(metric({ ...range, currentValue: 15 }))).toBe(100);
    expect(metricProgress(metric({ ...range, currentValue: 8 }))).toBe(80);
    expect(metricProgress(metric({ ...range, currentValue: 30 }))).toBe(0);
  });

  it("shows measured value with unit, or 未测 when never measured", () => {
    expect(metricCurrentText(metric({ currentValue: undefined }))).toBe("未测");
    expect(metricCurrentText(metric({ currentValue: 42 }))).toBe("42单");
  });

  it("explains a blocked task by its suspension reason", () => {
    expect(taskStatusDetail({ status: "blocked", suspendedOn: "budget" } as never)).toBe(
      "预算用完",
    );
    expect(taskStatusDetail({ status: "blocked", suspendedOn: "unpriced" } as never)).toBe(
      "未计价兜底上限",
    );
    expect(taskStatusDetail({ status: "authorized" } as never)).toBe("执行中");
  });

  it("labels goal statuses in Chinese", () => {
    expect(goalStatusLabel("aligning")).toBe("对齐中");
    expect(goalStatusLabel("aborted")).toBe("已终止");
  });
});

describe("GoalApiError", () => {
  it("carries status, code and the minimum top-up amount", () => {
    const error = new GoalApiError(409, {
      error: "低于最低可行额",
      code: "topup_below_minimum",
      minimumTopUpCny: 3.5,
    });
    expect(error.message).toBe("低于最低可行额");
    expect(error.status).toBe(409);
    expect(error.code).toBe("topup_below_minimum");
    expect(error.minimumTopUpCny).toBe(3.5);
  });

  it("falls back to a generic message and no code without a payload", () => {
    const error = new GoalApiError(500);
    expect(error.message).toContain("500");
    expect(error.code).toBeUndefined();
    expect(error.minimumTopUpCny).toBeUndefined();
  });
});

describe("localGoals client", () => {
  function stubFetch(status: number, body: unknown) {
    localConnectionMock.mockResolvedValue({
      origin: "http://127.0.0.1:9999",
      token: "tok-1",
    });
    const fetchMock = vi.fn(async () => {
      const text = body === undefined ? "" : JSON.stringify(body);
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
        json: async () => body,
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends the bearer token and JSON body to the goal route", async () => {
    const fetchMock = stubFetch(200, { task: { id: "t1" } });
    await localGoals.topUp("g 1", "t1", { amountCny: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:9999/api/goals/g%201/tasks/t1/topup");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok-1");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ amountCny: 5 });
  });

  it("throws a GoalApiError carrying the server code", async () => {
    stubFetch(409, {
      error: "追加金额低于最低可行额",
      code: "topup_below_minimum",
      minimumTopUpCny: 2,
    });
    const caught = await localGoals.topUp("g1", "t1", { amountCny: 1 }).catch((e) => e);
    expect(caught).toBeInstanceOf(GoalApiError);
    expect((caught as GoalApiError).code).toBe("topup_below_minimum");
    expect((caught as GoalApiError).minimumTopUpCny).toBe(2);
  });

  it("returns undefined for empty successful responses", async () => {
    stubFetch(204, undefined);
    await expect(localGoals.pause("g1")).resolves.toBeUndefined();
  });
});
