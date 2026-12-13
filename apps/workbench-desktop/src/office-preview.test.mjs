import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { enginePackageFromConfig, previewCopyPath, safeFileName } from "./office-preview.cjs";

const enginePath = "/synthetic/optional/local-office/materials/engine";

test("reads the engine package the kernel names for local office", () => {
  const config = {
    mcp: {
      servers: {
        local_office: {
          transport: "stdio",
          command: "/synthetic/node",
          args: ["/synthetic/adapter.mjs", "--engine-package", enginePath, "--root", "/synthetic"],
        },
      },
    },
  };
  assert.equal(enginePackageFromConfig(config), enginePath);
});

test("reports no engine when local office is not configured", () => {
  assert.equal(enginePackageFromConfig({}), null);
  assert.equal(enginePackageFromConfig({ mcp: { servers: {} } }), null);
  assert.equal(enginePackageFromConfig({ mcp: { servers: { local_office: { args: [] } } } }), null);
  assert.equal(
    enginePackageFromConfig({ mcp: { servers: { local_office: { args: ["--engine-package"] } } } }),
    null,
  );
});

test("keeps the previewed file to one path segment with its extension", () => {
  assert.equal(safeFileName("经营简报-2026年11月.docx"), "经营简报-2026年11月.docx");
  assert.equal(safeFileName("../../etc/passwd"), "passwd");
  assert.equal(safeFileName("C:\\Users\\synthetic\\报表.xlsx"), "报表.xlsx");
  assert.equal(safeFileName(".."), "document");
  assert.equal(safeFileName("a\u0000b.docx"), "ab.docx");
  const long = `${"字".repeat(200)}.docx`;
  assert.equal(safeFileName(long).endsWith(".docx"), true);
  assert.equal(safeFileName(long).length, 120);
});

test("names the copy after its content, so the same file reuses one copy", () => {
  const directory = "/synthetic/data/temporary/office-preview";
  const bytes = new Uint8Array([1, 2, 3]);
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  assert.equal(
    previewCopyPath(directory, "简报.docx", bytes),
    join(directory, digest, "简报.docx"),
  );
  // A different name with the same content lands in the same folder, never over another file.
  assert.equal(
    previewCopyPath(directory, "另存为.docx", bytes),
    join(directory, digest, "另存为.docx"),
  );
  assert.notEqual(
    previewCopyPath(directory, "简报.docx", bytes).split("/")[5],
    previewCopyPath(directory, "简报.docx", new Uint8Array([9])).split("/")[5],
  );
});
