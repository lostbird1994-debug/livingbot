// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { cardStatus, nodeNote, projectFacts, statsLine } from "./format";
import { classifyLinkInput } from "./link-input";
import type { WarehouseSource } from "./types";

function source(overrides: Partial<WarehouseSource> = {}): WarehouseSource {
  return {
    id: "s1",
    name: "合同",
    kind: "local_dir",
    locator: "/tmp/合同",
    botIds: [],
    status: "ok",
    missed: 0,
    stats: { folders: 2, files: 10 },
    meta: {},
    createdAt: "2026-12-20T00:00:00.000Z",
    lastScannedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

describe("cardStatus", () => {
  it("puts scanning and missing above partial, and falls back to updated", () => {
    expect(cardStatus(source({ status: "scanning" }))).toBe("scanning");
    expect(cardStatus(source({ status: "missing", missed: 3 }))).toBe("missing");
    expect(cardStatus(source({ status: "partial", missed: 2 }))).toBe("partial");
    expect(cardStatus(source({ status: "partial", missed: 0 }))).toBe("updated");
    expect(cardStatus(source({ status: "ok" }))).toBe("updated");
  });

  it("lets a running or failed project show its runtime state before partial", () => {
    const partialProject = source({ kind: "project", status: "partial", missed: 1 });
    expect(cardStatus({ ...partialProject, runtime: { state: "running", port: 5173 } })).toBe(
      "running",
    );
    expect(cardStatus({ ...partialProject, runtime: { state: "starting" } })).toBe("starting");
    expect(cardStatus({ ...partialProject, runtime: { state: "failed", error: "boom" } })).toBe(
      "failed",
    );
    expect(cardStatus(partialProject)).toBe("partial");
  });
});

describe("facts and notes", () => {
  it("formats stats per source kind", () => {
    expect(statsLine(source())).toBe("2 个文件夹 · 10 个文件");
    expect(statsLine(source({ kind: "files", paths: ["/a", "/b"], stats: {} }))).toBe("2 个文件");
    expect(
      statsLine(source({ kind: "feishu_bitable", stats: { tables: 3, rows: 128, fields: 9 } })),
    ).toBe("3 张表 · 128 行 · 9 个字段");
  });

  it("builds the four fixed project fact rows", () => {
    const rows = projectFacts(
      source({
        kind: "project",
        locator: "/code/demo",
        stats: { files: 126 },
        meta: {
          branch: "main",
          dirtyCount: 2,
          startCommand: "pnpm dev",
          port: 5173,
          lastCommit: { subject: "补了说明", at: "2026-12-20T00:00:00.000Z" },
          dirs: ["src/", "gateway/"],
          markers: [".git", "package.json"],
        },
      }),
      Date.parse("2026-12-20T03:00:00.000Z"),
    );
    expect(rows.map((row) => `${row.name} ${row.sum}`.trim())).toEqual([
      "main 2 处未提交",
      "pnpm dev 跑在 5173 端口",
      "补了说明 3 小时前",
      "src/ gateway/ 126 个文件",
    ]);
  });

  it("derives tree notes from scripts, row counts, folders and links", () => {
    expect(
      nodeNote({
        path: "package.json",
        parent: "",
        kind: "file",
        title: "package.json",
        meta: { scripts: ["dev", "build"] },
      }),
    ).toBe("脚本：dev / build");
    expect(
      nodeNote({ path: "t/", parent: "", kind: "table", title: "t", meta: { rows: 12 } }),
    ).toBe("12 条记录");
    expect(
      nodeNote({ path: "a/", parent: "", kind: "folder", title: "a", meta: { files: 4 } }),
    ).toBe("4 个文件");
    expect(
      nodeNote({
        path: "l1",
        parent: "",
        kind: "link",
        title: "文档",
        meta: { url: "https://example.com/docs" },
      }),
    ).toBe("https://example.com/docs");
  });
});

describe("classifyLinkInput", () => {
  it("recognises Feishu bitables and docs, rejects local addresses and other Feishu pages", () => {
    expect(classifyLinkInput("https://acme.feishu.cn/base/abc")).toMatchObject({
      ok: true,
      kind: "feishu_bitable",
    });
    expect(classifyLinkInput("https://acme.feishu.cn/docx/abc")).toMatchObject({
      ok: true,
      kind: "feishu_doc",
    });
    expect(classifyLinkInput("https://example.com/notes")).toMatchObject({
      ok: true,
      kind: "web",
      name: "example.com",
    });
    expect(classifyLinkInput("https://hon-flex.feishuapp.com/app/app_17kyfgqgunm")).toEqual({
      ok: true,
      kind: "miaoda",
      name: "hon-flex.feishuapp.com",
    });
    expect(classifyLinkInput("http://127.0.0.1:8080")).toEqual({
      ok: false,
      error: "这个地址是本机或内网地址，收不进来",
    });
    expect(classifyLinkInput("http://192.168.1.1/panel")).toEqual({
      ok: false,
      error: "这个地址是本机或内网地址，收不进来",
    });
    expect(classifyLinkInput("")).toEqual({ ok: false, error: "链接是空的" });
  });
});
