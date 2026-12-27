#!/usr/bin/env node
/**
 * Rebuild apps/workbench/src/voice-adapters.mjs from the retained voice adapter sources.
 *
 * The workbench loads the bundled voice adapters dynamically (`import("./voice-adapters.mjs")`),
 * so the bundle must not require any external runtime dependency beyond Node builtins.
 *
 *   node scripts/build-voice-adapters.mjs
 */
import { build } from "esbuild";
import { access, mkdir, mkdtemp, rename, writeFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire, isBuiltin } from "node:module";

// Resolve from this checkout even when launched from a different directory.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const localRequire = createRequire(import.meta.url);
const adapterManifest = JSON.parse(await readFile("packages/adapters/package.json", "utf8"));
const undici = localRequire.resolve(
  `../node_modules/.pnpm/undici@${adapterManifest.dependencies.undici}/node_modules/undici`,
);
const ws = localRequire.resolve(
  `../node_modules/.pnpm/ws@${adapterManifest.dependencies.ws}/node_modules/ws`,
);
let recovery;
async function retain(path, name) {
  try {
    await access(path);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  recovery ??= await mkdtemp(join(homedir(), ".Trash/LivingBot-voice-build-"));
  await rename(path, join(recovery, name));
}

const aliases = {
  "@livingbot/core": resolve("scripts/voice-build/core.ts"),
  "@livingbot/contracts": resolve("scripts/voice-build/contracts.ts"),
  "@livingbot/adapter-kit": resolve("packages/adapter-kit/src/voice-errors.ts"),
  "@livingbot/logging": resolve("scripts/voice-build/logging.ts"),
  undici,
  ws,
};
const voice = await build({
  entryPoints: ["scripts/voice-build/entry.ts"],
  outfile: "apps/workbench/src/voice-adapters.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  banner: {
    js: "import { createRequire as voiceCreateRequire } from 'node:module'; const require = voiceCreateRequire(import.meta.url);",
  },
  // Use ws's built-in JS/Node implementations, without optional native addons.
  define: {
    "process.env.WS_NO_BUFFER_UTIL": '"1"',
    "process.env.WS_NO_UTF_8_VALIDATE": '"1"',
  },
  target: "node26",
  packages: "bundle",
  alias: aliases,
  write: false,
  metafile: true,
  plugins: [
    {
      name: "voice-unused-hosted-dependencies",
      setup(plugin) {
        // These imports belong to unused model/runtime exports. Keep the real speech fetch
        // and security logger, and fail below if any external binding survives tree shaking.
        plugin.onResolve({ filter: /^@earendil-works\/pi-ai(?:\/|$)/ }, ({ path }) => ({
          path,
          external: true,
          sideEffects: false,
        }));
      },
    },
  ],
  logLevel: "warning",
});
for (const output of Object.values(voice.metafile.outputs)) {
  for (const dependency of output.imports) {
    if (dependency.external && !isBuiltin(dependency.path)) {
      throw new Error(`Unexpected runtime dependency: ${dependency.path}`);
    }
  }
}
// The bundle must build without unresolved runtime dependencies before any
// previous deliverable is moved. Build failures leave previous outputs intact.
await retain("apps/workbench/src/voice-adapters.mjs", "voice-adapters.mjs");
for (const output of voice.outputFiles) {
  await mkdir(dirname(output.path), { recursive: true });
  await writeFile(output.path, output.contents);
}
console.log(JSON.stringify({ built: true, recovery }));
