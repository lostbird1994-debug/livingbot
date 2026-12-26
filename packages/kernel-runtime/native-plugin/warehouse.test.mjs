import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { registerWarehouse } from "./warehouse.mjs";

function fakeApi() {
  const tools = new Map();
  return {
    tools,
    registerTool(definition) {
      const first = definition.create({
        agentId: "a",
        sessionKey: "s",
        runId: "r",
        assertInvocationCurrent() {},
      });
      tools.set(first.name, definition);
    },
  };
}

test("registers five tools and refuses a missing invocation context", () => {
  const api = fakeApi();
  registerWarehouse(api, new URL("http://127.0.0.1:1234/api/kernel/conversation-context"), "t");
  assert.deepEqual([...api.tools.keys()].sort(), [
    "warehouse_list",
    "warehouse_map",
    "warehouse_open",
    "warehouse_propose",
    "warehouse_sample",
  ]);
  for (const definition of api.tools.values()) {
    assert.equal(definition.create({ agentId: "a" }), null);
    assert.equal(definition.create({}), null);
  }
  const list = api.tools.get("warehouse_list").create({
    agentId: "a",
    sessionKey: "s",
    runId: "r",
    assertInvocationCurrent() {},
  });
  assert.equal(list.name, "warehouse_list");
  assert.deepEqual(list.parameters.required ?? [], []);
  const open = api.tools.get("warehouse_open").create({
    agentId: "a",
    sessionKey: "s",
    runId: "r",
    assertInvocationCurrent() {},
  });
  assert.deepEqual(open.parameters.required, ["source", "ref"]);
  const propose = api.tools.get("warehouse_propose").create({
    agentId: "a",
    sessionKey: "s",
    runId: "r",
    assertInvocationCurrent() {},
  });
  assert.deepEqual(propose.parameters.required, ["source", "pitch", "guide"]);
});

test("forwards calls with identity fields and surfaces server errors", async () => {
  const seen = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      seen.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(raw) });
      const body = JSON.parse(raw);
      if (body.source === "missing") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "没有这个来源，或者还没授权给你" }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ sources: [] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const api = fakeApi();
    registerWarehouse(
      api,
      new URL(`http://127.0.0.1:${port}/api/kernel/conversation-context`),
      "tool-token",
    );
    const context = {
      agentId: "agent-1",
      sessionKey: "agent:x:explicit:livingbot-c1",
      runId: "run-9",
      assertInvocationCurrent() {},
    };
    const list = api.tools.get("warehouse_list").create(context);
    const listed = await list.execute("call-1", {});
    assert.deepEqual(listed.details, { sources: [] });
    assert.equal(seen[0].url, "/api/kernel/warehouse");
    assert.equal(seen[0].auth, "Bearer tool-token");
    assert.deepEqual(
      { ...seen[0].body },
      {
        operation: "list",
        toolCallId: "call-1",
        agentId: "agent-1",
        sessionKey: context.sessionKey,
        runId: "run-9",
      },
    );

    const map = api.tools.get("warehouse_map").create(context);
    await assert.rejects(
      () => map.execute("call-2", { source: "missing" }),
      /没有这个来源，或者还没授权给你/,
    );
    assert.equal(seen[1].body.operation, "map");
    assert.equal(seen[1].body.source, "missing");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
