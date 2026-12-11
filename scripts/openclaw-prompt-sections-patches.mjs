import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { applyRuntimePatchPlans } from "./openclaw-runtime-patches.mjs";
import {
  IDENTITY,
  LIVINGBOT_SPEC,
  OPTIONAL_SECTIONS,
  PROMPT_TARGET_VERSION,
  REQUIRED_SECTIONS,
  SHAPE_SOURCE,
  SPEC_MAX_CHARS,
} from "./prompts/livingbot-system-prompt.mjs";

// LivingBot's own prompt body replaces the kernel's static one. Only the two
// segments that must be generated at runtime (skill roster, runtime line) are
// kept from the kernel; everything else static comes from our spec file.
// The tail anchor line is never edited, only preceded, so re-running the patch
// is a no-op and stripping our block restores the file byte for byte.

const HELPER_START = "// LivingBot: prompt-sections helper start";
const HELPER_END = "// LivingBot: prompt-sections helper end";
const BLOCK_START = "// LivingBot: prompt-sections start";
const BLOCK_END = "// LivingBot: prompt-sections end";
const TAIL = "\treturn blindWorkspace(joinPromptLines($), e);";

function countOccurrences(source, needle) {
  return source.split(needle).length - 1;
}

function cutMarked(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) return source;
  const end = source.indexOf(endMarker, start);
  if (end < 0) throw new Error(`LivingBot prompt marker is unbalanced: ${startMarker}`);
  let from = start;
  while (from > 0 && (source[from - 1] === "\t" || source[from - 1] === " ")) from--;
  let to = end + endMarker.length;
  while (source[to] === " " || source[to] === "\r") to++;
  while (source[to] === "\n") to++;
  return source.slice(0, from) + source.slice(to);
}

export function promptSectionsHash() {
  return createHash("sha256")
    .update(
      [
        PROMPT_TARGET_VERSION,
        REQUIRED_SECTIONS.join(","),
        OPTIONAL_SECTIONS.join(","),
        LIVINGBOT_SPEC,
        SHAPE_SOURCE,
      ].join("\u0000"),
    )
    .digest("hex")
    .slice(0, 8);
}

function helperBlock() {
  return [
    HELPER_START,
    `// LivingBot: prompt-sections ${PROMPT_TARGET_VERSION}#${promptSectionsHash()}`,
    "// Edit scripts/prompts/livingbot-system-prompt.mjs instead of this block.",
    `const livingbotSpec = ${JSON.stringify(LIVINGBOT_SPEC)};`,
    SHAPE_SOURCE,
    HELPER_END,
    "",
  ].join("\n");
}

function composeBlock() {
  return [
    `\t${BLOCK_START}`,
    "\tlet livingbotComposed;",
    "\ttry {",
    `\t\tlivingbotComposed = livingbotShape($, ${JSON.stringify(REQUIRED_SECTIONS)}, ${JSON.stringify(OPTIONAL_SECTIONS)}, livingbotSpec);`,
    "\t} catch (livingbotError) {",
    '\t\tconsole.warn("[livingbot] prompt sections unavailable; using the kernel prompt:", livingbotError?.message ?? livingbotError);',
    "\t}",
    "\tif (livingbotComposed) {",
    "\t\t$.length = 0;",
    "\t\t$.push(livingbotComposed);",
    "\t}",
    `\t${BLOCK_END}`,
    "",
  ].join("\n");
}

export function planPromptSectionSource(source) {
  if (LIVINGBOT_SPEC.length > SPEC_MAX_CHARS)
    throw new Error(
      `LivingBot spec is ${LIVINGBOT_SPEC.length} chars, over the ${SPEC_MAX_CHARS} limit`,
    );

  let next = cutMarked(source, HELPER_START, HELPER_END);
  next = cutMarked(next, BLOCK_START, BLOCK_END);

  const identity = countOccurrences(next, IDENTITY.from);
  if (identity === 1) next = next.replace(IDENTITY.from, IDENTITY.to);
  else if (identity > 1) throw new Error("LivingBot identity anchor is ambiguous; nothing changed");
  else if (countOccurrences(next, IDENTITY.to) !== 1)
    throw new Error("LivingBot identity anchor is missing; nothing changed");

  if (countOccurrences(next, TAIL) !== 1)
    throw new Error("LivingBot prompt tail anchor is missing or ambiguous; nothing changed");
  next = next.replace(TAIL, composeBlock() + TAIL);

  return helperBlock() + "\n" + next;
}

export async function planPromptSectionPatches(runtime, { allowInstalled = false } = {}) {
  if (!allowInstalled && /(^|\/)Applications\/[^/]+\.app(\/|$)/.test(runtime))
    throw new Error(
      "Refusing to patch an installed bundle; quit the app and pass --allow-installed",
    );
  const meta = JSON.parse(await readFile(join(runtime, "package.json"), "utf8"));
  if (meta.version !== PROMPT_TARGET_VERSION)
    throw new Error(
      `Kernel is ${meta.version}; this spec targets ${PROMPT_TARGET_VERSION}. Nothing changed.`,
    );

  const dist = join(runtime, "dist");
  const candidates = [];
  for (const name of (await readdir(dist)).filter((name) =>
    /^system-prompt-[^/]*\.mjs$/.test(name),
  )) {
    const file = join(dist, name);
    const before = await readFile(file, "utf8");
    if (before.includes(TAIL) && (before.includes(IDENTITY.from) || before.includes(IDENTITY.to)))
      candidates.push({ file, before });
  }
  if (candidates.length !== 1)
    throw new Error(`Expected one system prompt module; found ${candidates.length}`);
  const [target] = candidates;
  return [{ ...target, after: planPromptSectionSource(target.before) }];
}

export async function applyPromptSectionPatches(
  runtime,
  backupRoot = join(homedir(), ".openclaw/backups"),
  options,
) {
  return applyRuntimePatchPlans(
    await planPromptSectionPatches(runtime, options),
    backupRoot,
    "prompt-sections",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const allowInstalled = args.includes("--allow-installed");
  const rest = args.filter((arg) => arg !== "--allow-installed");
  if (rest.length && (rest.length !== 2 || rest[0] !== "--runtime"))
    throw new Error("Usage: script [--runtime /absolute/path/to/openclaw] [--allow-installed]");
  const require = createRequire(
    new URL("../packages/kernel-runtime/package.json", import.meta.url),
  );
  const runtime = rest.length
    ? resolve(rest[1])
    : resolve(dirname(require.resolve("openclaw/plugin-sdk/gateway-runtime")), "../..");
  console.log(
    JSON.stringify(
      await applyPromptSectionPatches(runtime, undefined, { allowInstalled }),
      null,
      2,
    ),
  );
}
