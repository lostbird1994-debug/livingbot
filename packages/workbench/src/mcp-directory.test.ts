import assert from "node:assert/strict";
import test from "node:test";
import { externalConnectionDirectory, safeServerNames } from "./mcp-directory.ts";

test("a Chinese server name keeps its readable form and states the safe id prefix", () => {
  const directory = externalConnectionDirectory({
    mcp: { servers: { "QQ 邮箱": { transport: "streamable-http", enabled: true } } },
  });
  // The user's own name is what a Chinese request matches, so it must survive verbatim.
  assert.match(directory, /- QQ 邮箱：mcp:QQ---:/);
  assert.match(directory, /形如 mcp:QQ---:QQ---__工具名/);
  assert.match(directory, /中文搜不到/);
});

test("a disabled connection is not offered", () => {
  const directory = externalConnectionDirectory({
    mcp: { servers: { "QQ 邮箱": { enabled: false }, local_office: { enabled: true } } },
  });
  assert.doesNotMatch(directory, /QQ 邮箱/);
  assert.match(directory, /- local_office：mcp:local_office:/);
});

test("no configured connection adds nothing to the prompt", () => {
  assert.equal(externalConnectionDirectory({}), "");
  assert.equal(externalConnectionDirectory({ mcp: { servers: {} } }), "");
  assert.equal(externalConnectionDirectory({ mcp: { servers: { docs: { enabled: false } } } }), "");
});

test("a name that cannot start an id gets the kernel's prefix", () => {
  // The kernel prefixes a leading non-letter rather than failing the id.
  assert.equal(safeServerNames(["腾讯IMA"]).get("腾讯IMA"), "mcp---IMA");
  assert.equal(safeServerNames(["docs"]).get("docs"), "docs");
});

test("colliding safe names are suffixed in declaration order, as natively", () => {
  const names = safeServerNames(["邮箱 一", "邮箱 二"]);
  assert.equal(names.get("邮箱 一"), "mcp-----");
  assert.equal(names.get("邮箱 二"), "mcp------2");
  const directory = externalConnectionDirectory({
    mcp: { servers: { "邮箱 一": {}, "邮箱 二": {} } },
  });
  assert.match(directory, /- 邮箱 一：mcp:mcp-----:/);
  assert.match(directory, /- 邮箱 二：mcp:mcp------2:/);
});
