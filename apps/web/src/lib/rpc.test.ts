import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  localConnection: vi.fn(),
  localRpc: vi.fn(),
  localThreadSubscription: vi.fn(),
}));

vi.mock("./local-workbench", () => local);

import {
  clearSpaceSelection,
  createSpaceRpc,
  rpc,
  rpcForSpace,
  selectedSpaceId,
  selectSpace,
} from "./rpc.js";

beforeEach(() => {
  local.localRpc.mockReset();
  local.localRpc.mockResolvedValue(null);
  local.localConnection.mockResolvedValue({ origin: "http://127.0.0.1:1234", token: "t" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("local service transport", () => {
  it("answers procedures from the local service", async () => {
    local.localRpc.mockResolvedValue({ id: "user-1" });
    await expect(rpc.me()).resolves.toEqual({ id: "user-1" });
    expect(local.localRpc.mock.calls[0]?.[0]).toBe("me");
  });

  it("reports procedures the local service cannot answer", async () => {
    local.localRpc.mockRejectedValue(new Error("未实现"));
    await expect(rpc.me()).rejects.toMatchObject({
      status: 501,
      code: "LOCAL_UNSUPPORTED",
      message: "未实现",
    });
  });
});

describe("space selection storage", () => {
  it("reports localStorage write failures without throwing", () => {
    const localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {
        throw new Error("quota exceeded");
      },
    };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);

    expect(selectSpace("space-support")).toBe(false);
    expect(() => clearSpaceSelection()).not.toThrow();
    expect(selectedSpaceId()).toBeNull();
  });

  it("treats an already-persisted selection as success when writes fail", () => {
    const localStorage = {
      getItem: (key: string) => (key === "livingbot:space-id" ? "space-support" : null),
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: vi.fn(),
    };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);

    expect(selectSpace("space-support")).toBe(true);
    expect(selectSpace("space-other")).toBe(false);
  });

  it("reports when a space selection was persisted", () => {
    const setItem = vi.fn();
    const localStorage = { getItem: () => null, setItem, removeItem: vi.fn() };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);

    expect(selectSpace("space-support")).toBe(true);
    expect(setItem).toHaveBeenCalledWith("livingbot:space-id", "space-support");
  });
});

describe("shell RPC space isolation", () => {
  it.each(["space-a", null])(
    "keeps async follow-up requests in the original space %s after selection changes",
    async (originalSpace) => {
      let selected = originalSpace;
      vi.stubGlobal("window", {
        location: { origin: "https://example.test", pathname: "/app" },
        localStorage: { getItem: () => selected },
      });
      const shellRpc = createSpaceRpc(selectedSpaceId());
      await shellRpc.me();
      selected = "space-b";
      // For example, an upload continues after reading a file or awaiting another RPC.
      await shellRpc.artifacts.create({
        botId: "bot-a",
        name: "example.txt",
        mimeType: "text/plain",
        contentBase64: "ZXhhbXBsZQ==",
      });
      await rpc.me();
      const spaces = local.localRpc.mock.calls.map((call) => call[2]);
      expect(spaces).toEqual([originalSpace, originalSpace, "space-b"]);
    },
  );

  it.each([createSpaceRpc, rpcForSpace])(
    "honours a space a call names explicitly with %s",
    async (clientForSpace) => {
      vi.stubGlobal("window", {
        location: { origin: "https://example.test", pathname: "/app" },
        localStorage: { getItem: () => "space-a" },
      });
      const shellRpc = clientForSpace("space-a");
      await shellRpc.me(undefined, { context: { spaceId: "space-b" } });
      await shellRpc.me(undefined, { context: { spaceId: null } });
      await shellRpc.me();
      const spaces = local.localRpc.mock.calls.map((call) => call[2]);
      expect(spaces).toEqual(["space-b", null, "space-a"]);
    },
  );
});

describe("space-bound clients", () => {
  function stubSelection(selected: string) {
    const localStorage = {
      getItem: (key: string) => (key === "livingbot:space-id" ? selected : null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    const sent: Array<string | null | undefined> = [];
    local.localRpc.mockImplementation(async (_procedure: string, _input: unknown, spaceId?: string | null) => {
      sent.push(spaceId);
      return null;
    });
    vi.stubGlobal("window", {
      localStorage,
      location: { origin: "http://test", pathname: "/app" },
    });
    vi.stubGlobal("localStorage", localStorage);
    return sent;
  }

  it("sends its own space whichever space is selected", async () => {
    const sent = stubSelection("space-selected");
    await rpcForSpace("space-other").usage.thread({ botId: "bot-1" });
    await rpc.usage.thread({ botId: "bot-1" });
    expect(sent).toEqual(["space-other", "space-selected"]);
  });

  it("reuses one client per space", () => {
    expect(rpcForSpace("space-a")).toBe(rpcForSpace("space-a"));
    expect(rpcForSpace("space-a")).not.toBe(rpcForSpace("space-b"));
  });
});
