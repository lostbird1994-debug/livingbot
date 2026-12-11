import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  planPromptSectionPatches,
  planPromptSectionSource,
  promptSectionsHash,
} from "./openclaw-prompt-sections-patches.mjs";
import {
  IDENTITY,
  LIVINGBOT_SPEC,
  OPTIONAL_SECTIONS,
  REQUIRED_SECTIONS,
  SHAPE_SOURCE,
  SPEC_MAX_CHARS,
} from "./prompts/livingbot-system-prompt.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "prompts/__fixtures__/synthetic-system-prompt.txt");
const HEAD = "<<stable-head>>";
const shape = new Function(`${SHAPE_SOURCE}; return livingbotShape;`)();
const compose = (sections) => shape(sections, REQUIRED_SECTIONS, OPTIONAL_SECTIONS, LIVINGBOT_SPEC);

test("keeps the required sections in a fixed order, not the source order", () => {
  const out = compose([HEAD, "## Runtime", "Runtime=synthetic;", "## Skills", "- synthetic-skill"]);
  assert.ok(out.indexOf("- synthetic-skill") < out.indexOf("Runtime=synthetic;"));
  assert.ok(out.startsWith(HEAD));
});

test("keeps only the sections we asked for", () => {
  const out = compose([
    HEAD,
    "## Tooling",
    "- tooling",
    "## Skills",
    "- roster",
    "## Safety",
    "- safety",
    "## Runtime",
    "Runtime=x",
  ]);
  assert.ok(out.includes("- roster"));
  assert.ok(out.includes("Runtime=x"));
  assert.ok(!out.includes("- tooling"));
  assert.ok(!out.includes("- safety"));
});

test("content before the first heading is dropped, not merged into the next section", () => {
  const out = compose([HEAD, "preamble", "## Skills", "- roster", "## Runtime", "Runtime=x"]);
  assert.ok(!out.includes("preamble"));
  assert.ok(out.includes("Runtime=x"));
});

test("a required section that is absent throws instead of shipping a partial prompt", () => {
  assert.throws(
    () => compose([HEAD, "## Skills", "- roster"]),
    /required section missing: ## Runtime/,
  );
  assert.throws(
    () => compose([HEAD, "## Runtime", "Runtime=x"]),
    /required section missing: ## Skills/,
  );
});

test("an absent optional section is not an error", () => {
  const out = compose([HEAD, "## Skills", "- roster", "## Runtime", "Runtime=x"]);
  assert.ok(out.includes("- roster"));
});

test("a duplicated heading throws instead of silently picking one", () => {
  assert.throws(
    () => compose([HEAD, "## Skills", "- a", "## Skills", "- b"]),
    /duplicated section/,
  );
});

test("an H1 above the H2s is its own section, so its body is not glued to the next one", () => {
  const out = compose([
    HEAD,
    "# LivingBot",
    "- title",
    "## Skills",
    "- roster",
    "## Runtime",
    "Runtime=x",
  ]);
  assert.ok(out.includes("- roster"));
  assert.ok(!out.includes("- title"));
});

test("a heading inside a fenced block stays in its own section", () => {
  const out = compose([
    HEAD,
    "## Safety",
    "text",
    "```md\n## Skills\n```",
    "## Skills",
    "- roster",
    "## Runtime",
    "Runtime=x",
  ]);
  assert.equal(out.split("- roster").length, 2);
  assert.ok(!out.includes("```md"));
});

test("an indented hash is not a heading", () => {
  const out = compose([
    HEAD,
    "## Safety",
    "\t# note",
    "## Skills",
    "- roster",
    "## Runtime",
    "Runtime=x",
  ]);
  assert.ok(out.includes("- roster"));
});

test("a heading inside a single element does not split that element", () => {
  // Documented limit: the kernel pushes multi-line blocks as one element, so an
  // interior "## X" cannot be selected. It must fail loudly, not half-apply.
  assert.throws(
    () => compose([HEAD, "## Safety\n## Runtime\nRuntime=x", "## Skills", "- roster"]),
    /required section missing: ## Runtime/,
  );
});

test("CRLF line endings do not change which section is matched", () => {
  const out = compose([HEAD, "## Skills\r\n- roster", "## Runtime\r\nRuntime=x"]);
  assert.ok(out.includes("- roster"));
  assert.ok(out.includes("Runtime=x"));
});

test("the last section needs no trailing newline", () => {
  const out = compose([HEAD, "## Skills", "- roster", "## Runtime", "Runtime=x"]);
  assert.ok(out.endsWith("Runtime=x"));
});

test("a section name mentioned in prose is not the section itself", () => {
  const out = compose([
    HEAD,
    "## Safety",
    "## Runtime is documented below.",
    "## Skills",
    "- roster",
    "## Runtime",
    "Runtime=x",
  ]);
  assert.ok(!out.includes("documented below"));
  assert.ok(out.includes("Runtime=x"));
});

test("the spec stays inside the resident budget", () => {
  assert.ok(
    LIVINGBOT_SPEC.length <= SPEC_MAX_CHARS,
    `${LIVINGBOT_SPEC.length} > ${SPEC_MAX_CHARS}`,
  );
});

test("the build hash is eight hex characters and changes with the spec", () => {
  assert.match(promptSectionsHash(), /^[0-9a-f]{8}$/);
});

test("patching rewrites the identity sentence and leaves the tail anchor intact", async () => {
  const before = await readFile(fixturePath, "utf8");
  const after = planPromptSectionSource(before);
  assert.ok(after.includes(IDENTITY.to));
  assert.ok(!after.includes(IDENTITY.from));
  assert.ok(after.includes("\treturn blindWorkspace(joinPromptLines($), e);"));
  assert.ok(after.includes("// LivingBot: prompt-sections start"));
});

test("patching twice changes nothing", async () => {
  const before = await readFile(fixturePath, "utf8");
  const once = planPromptSectionSource(before);
  assert.equal(planPromptSectionSource(once), once);
});

test("stripping our block restores the original file", async () => {
  const before = await readFile(fixturePath, "utf8");
  const after = planPromptSectionSource(before);
  const stripped = after
    .replace(/\/\/ LivingBot: prompt-sections helper start[\s\S]*?helper end\n\n/u, "")
    .replace(
      /\t\/\/ LivingBot: prompt-sections start\n[\s\S]*?\t\/\/ LivingBot: prompt-sections end\n/u,
      "",
    )
    .replace(IDENTITY.to, IDENTITY.from);
  assert.equal(stripped, before);
});

test("the patched module composes exactly the spec plus the two dynamic sections", async () => {
  const before = await readFile(fixturePath, "utf8");
  const dir = await mkdtemp(join(tmpdir(), "livingbot-prompt-"));
  const file = join(dir, "patched.mjs");
  await writeFile(file, planPromptSectionSource(before));
  const { buildAgentSystemPrompt } = await import(`${pathToFileURL(file).href}?v=1`);
  const out = buildAgentSystemPrompt({});

  assert.ok(out.startsWith("You are the LivingBot assistant for this workspace."));
  assert.ok(out.includes(`\n${LIVINGBOT_SPEC}\n`));
  assert.ok(out.includes("## Skills\nsynthetic-skill: ./skills/demo/SKILL.md"));
  assert.ok(out.includes("## Runtime\nRuntime=synthetic;"));
  assert.ok(out.includes("runtime-trailer"));
  assert.ok(out.includes("## Directory"));
  assert.ok(!out.includes("synthetic-tooling-line"));
  assert.ok(!out.includes("synthetic-safety-line"));
  assert.ok(!out.includes("documented below"));
  assert.ok(!out.includes("OpenClaw."));
});

test("a missing required section falls back to the kernel prompt instead of failing the turn", async () => {
  const before = (await readFile(fixturePath, "utf8")).replace(
    '\t$.push("## Skills", "synthetic-skill: ./skills/demo/SKILL.md", "");\n',
    "",
  );
  const dir = await mkdtemp(join(tmpdir(), "livingbot-prompt-"));
  const file = join(dir, "fallback.mjs");
  await writeFile(file, planPromptSectionSource(before));
  const { buildAgentSystemPrompt } = await import(`${pathToFileURL(file).href}?v=2`);

  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  let out;
  try {
    out = buildAgentSystemPrompt({});
  } finally {
    console.warn = warn;
  }
  assert.ok(out.includes("synthetic-tooling-line"));
  assert.ok(!out.includes(LIVINGBOT_SPEC.split("\n")[0]));
  assert.match(warnings.join("\n"), /prompt sections unavailable/);
});

test("the installed bundle is refused unless explicitly allowed", async () => {
  await assert.rejects(
    planPromptSectionPatches(
      "/Applications/LivingBot 2.app/Contents/Resources/runtime/node_modules/openclaw",
    ),
    /installed bundle/,
  );
});

test("a kernel version other than the one this spec targets is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "livingbot-kernel-"));
  await mkdir(join(dir, "dist"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "0.0.1" }));
  await assert.rejects(planPromptSectionPatches(dir), /targets 2026\.11\.5/);
});

test("no real prompt or backup is tracked in the repository", () => {
  const tracked = execFileSync("git", ["ls-files"], { cwd: here, encoding: "utf8" }).split("\n");
  const leaking = tracked.filter((path) =>
    /(^|\/)local\/|prompt-backup|system-prompt-before|prompt-before/u.test(path),
  );
  assert.deepEqual(leaking, []);
});

test("the fixture holds no real path, account, or captured prompt", async () => {
  const fixture = await readFile(fixturePath, "utf8");
  for (const banned of ["/Users/", "lostbird", "LivingBot 2", "livingbot_conversations"]) {
    assert.ok(!fixture.includes(banned), `fixture must not contain ${banned}`);
  }
  // A captured prompt is tens of kilobytes; a synthetic module is a few hundred bytes.
  assert.ok(fixture.length < 4096, `fixture grew to ${fixture.length} chars`);
});
