import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { skydiveAppPath } from "./skydive.ts";

test("returns null when MiniSkydive is not installed", async () => {
  const home = await mkdtemp(join(tmpdir(), "skydive-home-"));
  const previous = process.env.LIVINGBOT_SKYDIVE_APP;
  delete process.env.LIVINGBOT_SKYDIVE_APP;
  try {
    assert.equal(await skydiveAppPath(home), null);
  } finally {
    if (previous !== undefined) process.env.LIVINGBOT_SKYDIVE_APP = previous;
  }
});

test("finds the desktop build under the home folder", { skip: process.platform !== "darwin" }, async () => {
  const home = await mkdtemp(join(tmpdir(), "skydive-home-"));
  const app = join(home, "Desktop/MiniSkydive/app/build/MiniSkydive.app");
  await mkdir(join(app, "Contents"), { recursive: true });
  await writeFile(join(app, "Contents/Info.plist"), "");
  const previous = process.env.LIVINGBOT_SKYDIVE_APP;
  delete process.env.LIVINGBOT_SKYDIVE_APP;
  try {
    assert.equal(await skydiveAppPath(home), app);
  } finally {
    if (previous !== undefined) process.env.LIVINGBOT_SKYDIVE_APP = previous;
  }
});
