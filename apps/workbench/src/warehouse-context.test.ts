import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import {
  authorizedSourcesGuidance,
  contextSourceRefs,
  contextSourcesForIds,
  contextSourcesGuidance,
} from "./warehouse-context.ts";

test("context sources guidance names the turn's picked sources and skips removed or foreign ones", async () => {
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
    const guidance = contextSourcesGuidance(warehouse, [web.id, notes.id, "src_gone"]);
    assert.match(guidance, /《手册》（网页）：https:\/\/example\.com\/docs/);
    assert.match(guidance, /《项目笔记》（文件夹）：\/synthetic\/notes——每周会议纪要/);
    assert.match(guidance, /warehouse_map/);
    // Light context only: the guide stays in the warehouse, and removed ids are skipped.
    assert.doesNotMatch(guidance, /很长的说明书/);
    assert.doesNotMatch(guidance, /src_gone/);
    // No picks, no warehouse, or no surviving source stays silent.
    assert.equal(contextSourcesGuidance(warehouse, []), "");
    assert.equal(contextSourcesGuidance(warehouse, undefined), "");
    assert.equal(contextSourcesGuidance(undefined, [notes.id]), "");

    warehouse.removeSource(web.id);
    assert.deepEqual(
      contextSourcesForIds(warehouse, [web.id, notes.id, "src_gone"]).map((source) => source.id),
      [notes.id],
    );
  } finally {
    store.close();
  }
});

test("quoted source refs carry the display title and kind for the message bubble", async () => {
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
        pitch: "",
        guide: "",
        highlights: [],
        botIds: [],
      },
    });
    assert.deepEqual(contextSourceRefs(warehouse, [notes.id, web.id, notes.id, "src_gone"]), [
      { id: notes.id, title: "项目笔记", kind: "local_dir" },
      { id: web.id, title: "手册", kind: "web" },
    ]);
    assert.deepEqual(contextSourceRefs(warehouse, []), []);
    assert.deepEqual(contextSourceRefs(undefined, [notes.id]), []);
  } finally {
    store.close();
  }
});

test("authorized source list names granted sources, caps at twelve, and stays empty with none", async () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const warehouse = new WarehouseService(store);
    assert.equal(authorizedSourcesGuidance(warehouse, "b1"), "");
    assert.equal(authorizedSourcesGuidance(undefined, "b1"), "");
    const notes = await warehouse.addSource({
      kind: "local_dir",
      locator: "/synthetic/notes",
      name: "随手记",
      botIds: ["b1"],
    });
    store.put("warehouseOrganizes", {
      id: notes.id,
      sourceId: notes.id,
      status: "ok",
      active: {
        title: "项目笔记",
        tags: [],
        pitch: "",
        guide: "",
        highlights: [],
        botIds: [],
      },
    });
    // A source granted to another Bot never leaks into this one's list.
    await warehouse.addSource({
      kind: "web",
      locator: "https://example.com/docs",
      name: "手册",
      botIds: ["b2"],
    });
    const one = authorizedSourcesGuidance(warehouse, "b1");
    assert.match(one, /当前授权给你的资料仓库来源（共 1 个）：\n- 《项目笔记》（文件夹）/);
    assert.match(one, /warehouse_map/);
    assert.match(one, /warehouse_open/);
    assert.doesNotMatch(one, /手册/);
    assert.doesNotMatch(one, /未列出/);
    for (let index = 0; index < 13; index += 1) {
      await warehouse.addSource({
        kind: "local_dir",
        locator: `/synthetic/more-${index}`,
        name: `资料${index}`,
        botIds: ["b1"],
      });
    }
    const many = authorizedSourcesGuidance(warehouse, "b1");
    assert.match(many, /（共 14 个）/);
    assert.equal((many.match(/^- 《/gm) ?? []).length, 12);
    assert.match(many, /另外 2 个未列出，用 warehouse_list 看完整清单/);
  } finally {
    store.close();
  }
});
