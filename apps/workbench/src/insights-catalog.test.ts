import assert from "node:assert/strict";
import test from "node:test";
import { buildInsightsCatalog, mcpServersOf } from "./insights-catalog.ts";

function ability(input: {
  kind: "tool" | "method" | "service";
  name: string;
  nativeName: string;
  source?: string;
  access?: Record<string, { enabled: boolean; ready?: boolean; reason?: string }>;
  sharedAccess?: { enabled: boolean; ready?: boolean; reason?: string };
}) {
  return {
    id: `native:${input.kind}:${input.nativeName}`,
    kind: input.kind,
    name: input.name,
    source: input.source ?? "openclaw-bundled",
    configuration: {
      native: {
        nativeName: input.nativeName,
        nativeKind: input.kind === "method" ? "skill" : input.kind,
      },
      ...(input.sharedAccess ? { sharedAccess: input.sharedAccess } : {}),
    },
    access: input.access ?? {},
  } as never;
}

test("catalog dedupes skills and tools and keeps display aliases", () => {
  const catalog = buildInsightsCatalog(
    [
      ability({ kind: "method", name: "invoice", nativeName: "invoice", source: "workspace" }),
      ability({ kind: "method", name: "invoice", nativeName: "invoice", source: "managed" }),
      ability({ kind: "method", name: "plain", nativeName: "plain" }),
      ability({ kind: "tool", name: "浏览文件夹", nativeName: "ls" }),
      ability({ kind: "tool", name: "别名被忽略", nativeName: "ls" }),
      ability({ kind: "tool", name: "点击", nativeName: "miniskydive__click" }),
    ],
    {},
  );
  assert.deepEqual(
    catalog.skills.map((skill) => [skill.name, skill.source]),
    [
      ["invoice", "workspace"],
      ["plain", "openclaw-bundled"],
    ],
  );
  assert.equal(catalog.tools.length, 2);
  assert.deepEqual(catalog.toolByKey.get("ls"), {
    tool: "ls",
    alias: "浏览文件夹",
    category: "builtin",
    connector: null,
    source: "openclaw-bundled",
  });
  assert.deepEqual(catalog.toolByKey.get("miniskydive__click"), {
    tool: "miniskydive__click",
    alias: "点击",
    category: "connector",
    connector: "miniskydive",
    source: "openclaw-bundled",
  });
});

test("catalog maps MCP connectors to service state and config switches", () => {
  const catalog = buildInsightsCatalog(
    [
      ability({
        kind: "service",
        name: "MiniSkydive 电脑操控",
        nativeName: "MiniSkydive 电脑操控",
        access: { b1: { enabled: true, ready: true } },
      }),
      ability({
        kind: "service",
        name: "腾讯IMA",
        nativeName: "腾讯IMA",
        access: { b1: { enabled: true, ready: false, reason: "等待授权" } },
      }),
      ability({
        kind: "service",
        name: "local_office",
        nativeName: "local_office",
        access: { b1: { enabled: false, ready: false } },
      }),
    ],
    {
      miniskydive: { enabled: true },
      腾讯IMA: {},
      local_office: { enabled: true },
      "QQ 邮箱": { enabled: false },
      fresh: { enabled: true },
    },
  );
  const byId = new Map(catalog.connectors.map((connector) => [connector.id, connector]));
  assert.equal(catalog.connectors.length, 5);
  assert.deepEqual(
    [...catalog.connectors.map((connector) => connector.id)].sort(),
    ["QQ 邮箱", "fresh", "local_office", "miniskydive", "腾讯IMA"].sort(),
  );
  const sky = byId.get("miniskydive")!;
  assert.equal(sky.name, "MiniSkydive 电脑操控");
  assert.equal(sky.state, "connected");
  assert.equal(sky.connected, true);
  assert.equal(sky.enabled, true);
  assert.equal(sky.reason, undefined);
  const ima = byId.get("腾讯IMA")!;
  assert.equal(ima.state, "configured");
  assert.equal(ima.connected, false);
  assert.equal(ima.reason, "等待授权");
  const office = byId.get("local_office")!;
  assert.equal(office.state, "disabled");
  assert.equal(office.enabled, false);
  const mail = byId.get("QQ 邮箱")!;
  assert.equal(mail.state, "disabled");
  assert.equal(mail.name, "QQ 邮箱");
  const fresh = byId.get("fresh")!;
  assert.equal(fresh.state, "unknown");
  assert.equal(fresh.enabled, true);
  assert.equal(catalog.connectorById.get("miniskydive")?.state, "connected");
});

test("catalog treats shared service state and config switches as connector truth", () => {
  const catalog = buildInsightsCatalog(
    [
      ability({
        kind: "service",
        name: "QQ 邮箱",
        nativeName: "QQ 邮箱",
        access: { b1: { enabled: true, ready: false, reason: "已配置，尚未连接" } },
      }),
      ability({
        kind: "service",
        name: "QQ 邮箱",
        nativeName: "QQ 邮箱",
        sharedAccess: { enabled: true, ready: true },
      }),
      ability({
        kind: "service",
        name: "MiniSkydive 电脑操控",
        nativeName: "MiniSkydive 电脑操控",
        sharedAccess: { enabled: true, ready: true },
      }),
      ability({
        kind: "service",
        name: "miniskydive",
        nativeName: "miniskydive",
        sharedAccess: { enabled: true, ready: true },
      }),
      ability({
        kind: "service",
        name: "local_office",
        nativeName: "local_office",
        access: { b1: { enabled: true, ready: true } },
      }),
    ],
    {
      "QQ 邮箱": { enabled: true },
      miniskydive: { enabled: true },
      local_office: { enabled: false },
    },
  );
  const byId = new Map(catalog.connectors.map((connector) => [connector.id, connector]));
  const mail = byId.get("QQ 邮箱")!;
  assert.equal(mail.state, "connected");
  assert.equal(mail.connected, true);
  assert.equal(mail.enabled, true);
  assert.equal(mail.reason, undefined);
  const sky = byId.get("miniskydive")!;
  assert.equal(sky.name, "MiniSkydive 电脑操控");
  assert.equal(sky.state, "connected");
  const office = byId.get("local_office")!;
  assert.equal(office.state, "disabled");
  assert.equal(office.enabled, false);
  assert.equal(office.connected, false);
});

test("mcpServersOf tolerates missing or malformed config", () => {
  assert.deepEqual(mcpServersOf(null), {});
  assert.deepEqual(mcpServersOf({ mcp: { servers: [] } }), {});
  assert.deepEqual(mcpServersOf({ mcp: { servers: { a: { enabled: true } } } }), {
    a: { enabled: true },
  });
});
