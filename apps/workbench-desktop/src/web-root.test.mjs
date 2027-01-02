import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { resolveWebRoot } = require("./web-root.cjs");

const roots = {
  dataRoot: "/profile",
  resourcesPath: "/LivingBot.app/Contents/Resources",
};

test("packaged desktop always uses its bundled web even when a profile override exists", () => {
  const selected = resolveWebRoot({
    ...roots,
    isPackaged: true,
    existsSync: () => true,
  });
  assert.equal(selected, "/LivingBot.app/Contents/Resources/web");
});

test("unpackaged desktop uses the profile web override when present", () => {
  const selected = resolveWebRoot({
    ...roots,
    isPackaged: false,
    existsSync: (path) => path === "/profile/web/index.html",
  });
  assert.equal(selected, "/profile/web");
});

test("unpackaged desktop falls back to bundled web without an override", () => {
  const selected = resolveWebRoot({
    ...roots,
    isPackaged: false,
    existsSync: () => false,
  });
  assert.equal(selected, "/LivingBot.app/Contents/Resources/web");
});
