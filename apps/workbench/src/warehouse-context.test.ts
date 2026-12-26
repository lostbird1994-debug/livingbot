import assert from "node:assert/strict";
import { test } from "node:test";
import type { Conversation } from "../../../packages/workbench/src/contracts.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import { contextSourcesGuidance, conversationContextSources } from "./warehouse-context.ts";

function conversation(overrides: Partial<Conversation>): Conversation {
  return { id: "c1", kind: "private", title: "", botIds: ["b1"], createdAt: 1, ...overrides };
}

test("context sources guidance names pinned sources and skips removed or foreign ones", async () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const warehouse = new WarehouseService(store);
    const notes = await warehouse.addSource({
      kind: "local_dir",
      locator: "/synthetic/notes",
      name: "随手记",
    });
    const web = await warehouse.addSource({
      kind: "web",
      locator: "https://example.com/docs",
      name: "手册",
    });
    store.put("warehouseOrganizes", {
      id: notes.id,
      sourceId: notes.id,
      status: "ok",
      active: {
        title: "项目笔记",
        tags: [],
        pitch: "每周会议纪要",
        guide: "很长的说明书",
        highlights: [],
        botIds: [],
      },
    });
    const chosen = conversation({ contextSourceIds: [web.id, notes.id, "src_gone"] });

    const guidance = contextSourcesGuidance(warehouse, chosen);
    assert.match(guidance, /《手册》（网页）：https:\/\/example\.com\/docs/);
    assert.match(guidance, /《项目笔记》（文件夹）：\/synthetic\/notes——每周会议纪要/);
    assert.match(guidance, /warehouse_map/);
    // Light context only: the guide stays in the warehouse, and removed ids are skipped.
    assert.doesNotMatch(guidance, /很长的说明书/);
    assert.doesNotMatch(guidance, /src_gone/);
    // Only private chats carry composer context; groups and empty selections stay silent.
    assert.equal(
      contextSourcesGuidance(warehouse, conversation({ kind: "group", contextSourceIds: [notes.id] })),
      "",
    );
    assert.equal(contextSourcesGuidance(warehouse, conversation({})), "");
    assert.equal(contextSourcesGuidance(undefined, chosen), "");

    warehouse.removeSource(web.id);
    assert.deepEqual(
      conversationContextSources(warehouse, chosen).map((source) => source.id),
      [notes.id],
    );
  } finally {
    store.close();
  }
});
