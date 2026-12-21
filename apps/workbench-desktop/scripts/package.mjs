import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  readFile,
  mkdir,
  mkdtemp,
  writeFile,
  chmod,
  access,
  rename,
  readdir,
  realpath,
} from "node:fs/promises";
import { join, resolve, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { applyCronResultPatches } from "../../../scripts/patch-openclaw-cron-results.mjs";
import { applySilentSkillNoticePatch } from "../../../scripts/openclaw-silent-skill-notice.mjs";
import { applyModelBudgetPatches } from "../../../scripts/openclaw-model-budget-patches.mjs";
import { applyMemoryCorpusPatches } from "../../../scripts/openclaw-memory-corpus-patches.mjs";
import { applyPromptSectionPatches } from "../../../scripts/openclaw-prompt-sections-patches.mjs";

// Fresh staging only: repeated packaging never removes or replaces a previous build.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const [
  archive,
  checksums,
  kernelModules,
  nodeBinary = process.execPath,
  memoryAssets,
  qwenAudioAssets,
] = process.argv.slice(2).map((value) => resolve(value));
if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  !archive ||
  !checksums ||
  !kernelModules
) {
  throw new Error(
    "Usage on macOS arm64: package.mjs <Electron zip> <official SHASUMS256.txt> <initialized kernel node_modules> [node] [memory assets] [qwen-audio assets]",
  );
}
const expected = (await readFile(checksums, "utf8"))
  .split("\n")
  .find((line) => line.trim().endsWith("electron-v45.0.0-darwin-arm64.zip"))
  ?.split(/\s+/)[0];
const actual = createHash("sha256")
  .update(await readFile(archive))
  .digest("hex");
if (!expected || actual !== expected) throw new Error("Official Electron checksum does not match");
const kernelPackage = JSON.parse(
  await readFile(join(kernelModules, "openclaw/package.json"), "utf8"),
);
if (kernelPackage.version !== "2026.11.5") throw new Error("Unexpected kernel version");
for (const marker of [".openclaw-lifecycle-pending", "dist/openclaw-install-guard"]) {
  if (
    await access(join(kernelModules, "openclaw", marker)).then(
      () => true,
      () => false,
    )
  ) {
    throw new Error("Initialize the kernel installation before packaging");
  }
}
await mkdir(join(root, "local/releases"), { recursive: true });
const stage = await mkdtemp(join(root, "local/releases/desktop-"));
execFileSync("/usr/bin/ditto", ["-x", "-k", archive, stage]);
const app = join(stage, "LivingBot 2.app");
await rename(join(stage, "Electron.app"), app);
const contents = join(app, "Contents");
const resources = join(contents, "Resources");
const runtime = join(resources, "runtime");
await mkdir(join(resources, "app"), { recursive: true });
await mkdir(join(resources, "bin"), { recursive: true });
await cp(nodeBinary, join(resources, "bin/node"));
await chmod(join(resources, "bin/node"), 0o755);
await mkdir(runtime, { recursive: true });
await writeFile(join(runtime, "package.json"), '{"type":"module","private":true}\n');
for (const name of ["workbench", "workbench-desktop"]) {
  await cp(join(root, "apps", name, "src"), join(runtime, "apps", name, "src"), {
    recursive: true,
    filter: (path) => !/\.(test|integration)\.[cm]?[jt]sx?$/.test(path),
  });
}
for (const name of ["kernel-runtime", "workbench"]) {
  await cp(join(root, "packages", name, "src"), join(runtime, "packages", name, "src"), {
    recursive: true,
    filter: (path) => !/\.test\.ts$/.test(path),
  });
}
// Native model settings reuse the same defaults and header validation as web.
await mkdir(join(runtime, "packages/contracts/src"), { recursive: true });
for (const name of ["model-defaults.ts", "model-headers.ts", "shared-rules.ts", "widget-code.ts"]) {
  await cp(
    join(root, "packages/contracts/src", name),
    join(runtime, "packages/contracts/src", name),
  );
}
// Voice connection secret helpers are shared by the local voice RPC and the bundled adapters.
await mkdir(join(runtime, "packages/adapters/src"), { recursive: true });
await cp(
  join(root, "packages/adapters/src/voice-secret.ts"),
  join(runtime, "packages/adapters/src/voice-secret.ts"),
);
// Voice connection secret helpers are shared by the local voice RPC and the bundled adapters.
await mkdir(join(runtime, "packages/adapters/src"), { recursive: true });
await cp(
  join(root, "packages/adapters/src/voice-secret.ts"),
  join(runtime, "packages/adapters/src/voice-secret.ts"),
);
// Written the same way in both products; each of these files import nothing of their own.
await mkdir(join(runtime, "packages/core/src"), { recursive: true });
for (const name of ["turn-title.ts", "local-file-reference.ts"]) {
  await cp(join(root, "packages/core/src", name), join(runtime, "packages/core/src", name));
}
await cp(
  join(root, "packages/kernel-runtime/native-plugin"),
  join(runtime, "packages/kernel-runtime/native-plugin"),
  {
    recursive: true,
    filter: (path) => !/\.test\.[cm]?js$/.test(path),
  },
);
const visualGuidance = join(root, "local/runtime-resources/visual-guidelines.json");
if (
  await access(visualGuidance).then(
    () => true,
    () => false,
  )
) {
  const destination = join(runtime, "packages/kernel-runtime/native-plugin/resources");
  await mkdir(destination, { recursive: true });
  await cp(visualGuidance, join(destination, "visual-guidelines.json"));
}
await cp(kernelModules, join(runtime, "node_modules"), { recursive: true, verbatimSymlinks: true });
// The official embedding runtime and model travel with the application so a
// plain installation can answer semantically without any manual step.
if (memoryAssets) {
  // Copy the bytes, never a link: an alias that points at the build machine would
  // both escape the bundle and break strict signature verification.
  await cp(memoryAssets, join(resources, "local-memory"), { recursive: true, dereference: true });
  await access(join(resources, "local-memory/tools/llama.cpp"));
  await access(join(resources, "local-memory/models/llama.cpp"));
}
if (qwenAudioAssets) {
  // This is the local real-time voice Gateway used by the native desktop shell.
  // Copy it into the bundle so the packaged backend never depends on the source app.
  await cp(qwenAudioAssets, join(resources, "qwen-audio"), {
    recursive: true,
    verbatimSymlinks: true,
    filter: async (source) => {
      try {
        await realpath(source);
        return true;
      } catch (error) {
        if (error?.code === "ENOENT") return false;
        throw error;
      }
    },
  });
  await access(join(resources, "qwen-audio/server/src/index.mjs"));
  await access(join(resources, "qwen-audio/node_modules"));
}
// No file inside the bundle may resolve outside it.
const escaping = [];
const walkBundle = async (dir) => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await realpath(path).catch(() => undefined);
      if (!target || !target.startsWith(resources + sep)) escaping.push(path);
    } else if (entry.isDirectory()) await walkBundle(path);
  }
};
await walkBundle(resources);
if (escaping.length)
  throw new Error(`Bundle contains ${escaping.length} escaping links, e.g. ${escaping[0]}`);
await applyCronResultPatches(
  join(runtime, "node_modules/openclaw"),
  join(stage, "kernel-patch-backups"),
);
await applySilentSkillNoticePatch(
  join(runtime, "node_modules/openclaw"),
  join(stage, "kernel-patch-backups"),
);
await applyModelBudgetPatches(
  join(runtime, "node_modules/openclaw"),
  join(stage, "kernel-patch-backups"),
);
await applyMemoryCorpusPatches(
  join(runtime, "node_modules/openclaw"),
  join(stage, "kernel-patch-backups"),
);
// Our prompt body replaces the kernel's static one; only dynamic segments survive.
await applyPromptSectionPatches(
  join(runtime, "node_modules/openclaw"),
  join(stage, "kernel-patch-backups"),
);
// The selected product frontend (the upgraded 1.0 shell), not the replacement UI.
await cp(join(root, "apps/web/dist"), join(resources, "web"), {
  recursive: true,
  filter: (path) => !path.endsWith(".map"),
});
await cp(join(root, "apps/workbench-desktop/src/main.cjs"), join(resources, "app/main.cjs"));
// The shell's own files, including the voice panel's local page and both preload bridges.
for (const name of [
  "preload.cjs",
  "renderer-diagnostics.cjs",
  "notifications.cjs",
  "notice-preload.cjs",
  "office-preview.cjs",
  "system-speech.cjs",
  "voice-mode.cjs",
  "voice-preload.cjs",
  "voice.html",
  "voice.css",
  "voice.js",
]) {
  await cp(join(root, "apps/workbench-desktop/src", name), join(resources, "app", name));
}
await cp(join(root, "packages/ui-tokens/src/tokens.css"), join(resources, "app/tokens.css"));
// Screen Recording is granted to the app itself, and only CoreGraphics can raise macOS's
// dialog from inside the app's process. Electron exposes no call for it, so a tiny addon does.
const nodeHeaders = [
  join(dirname(process.execPath), "../include/node"),
  "/opt/homebrew/include/node",
  "/usr/local/include/node",
].find((dir) => existsSync(join(dir, "node_api.h")));
if (!nodeHeaders) throw new Error("Node headers (node_api.h) are needed to build the screen permission addon");
await mkdir(join(resources, "app/native"), { recursive: true });
execFileSync("/usr/bin/clang", [
  "-bundle",
  "-undefined",
  "dynamic_lookup",
  "-fPIC",
  "-O2",
  "-I",
  nodeHeaders,
  "-framework",
  "CoreGraphics",
  "-o",
  join(resources, "app/native/screen_permission.node"),
  join(root, "apps/workbench-desktop/native/screen-permission.c"),
]);
await writeFile(
  join(resources, "app/package.json"),
  JSON.stringify({
    name: "livingbot-2",
    version: "2.0.0-dev.1",
    main: "main.cjs",
    productName: "LivingBot 2",
  }),
);
// The initialized installation is self-contained. Never link to the development worktree.
await access(join(runtime, "node_modules/openclaw/openclaw.mjs"));
const iconset = join(stage, "LivingBot.iconset");
await mkdir(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    execFileSync(
      "/usr/bin/sips",
      [
        "-z",
        String(size * scale),
        String(size * scale),
        join(root, "apps/desktop/assets/icon-macos.png"),
        "--out",
        join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`),
      ],
      { stdio: "pipe" },
    );
  }
}
execFileSync("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", join(resources, "LivingBot.icns")]);
await rename(join(contents, "MacOS/Electron"), join(contents, "MacOS/LivingBot 2"));
for (const [key, value] of Object.entries({
  CFBundleIdentifier: "app.livingbot.v2",
  CFBundleName: "LivingBot 2",
  CFBundleDisplayName: "LivingBot 2",
  CFBundleShortVersionString: "2.0.0",
  CFBundleVersion: "2.0.0",
  CFBundleExecutable: "LivingBot 2",
  CFBundleIconFile: "LivingBot.icns",
}))
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    `Set :${key} ${value}`,
    join(contents, "Info.plist"),
  ]);
// macOS reads these when it asks for Accessibility and Screen Recording on the app's behalf.
for (const [key, value] of Object.entries({
  NSAccessibilityUsageDescription:
    "LivingBot uses Accessibility to click and type on your Mac when you ask it to.",
  NSScreenCaptureUsageDescription:
    "LivingBot takes screenshots of your screen when you ask it to.",
})) {
  try {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Delete :${key}`, join(contents, "Info.plist")], {
      stdio: "ignore",
    });
  } catch {
    // The stock Electron plist does not carry the key yet.
  }
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    `Add :${key} string ${value}`,
    join(contents, "Info.plist"),
  ]);
}
for (const helper of (await readdir(join(contents, "Frameworks"))).filter((name) =>
  name.endsWith(".app"),
)) {
  const plist = join(contents, "Frameworks", helper, "Contents/Info.plist");
  const suffix = helper
    .replace(/\.app$/, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase();
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    `Set :CFBundleIdentifier app.livingbot.v2.${suffix}`,
    plist,
  ]);
}
// A stable signing identity keeps macOS TCC grants (screen recording, microphone)
// across rebuilds: an ad-hoc signature's designated requirement is its CDHash,
// which changes on every re-sign, so macOS treats each rebuild as a new app and
// asks for permissions again. Shared with in-place re-signing via sign-app.sh.
execFileSync(
  "/bin/bash",
  [join(root, "apps/workbench-desktop/scripts/sign-app.sh"), app],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const zip = join(stage, "LivingBot-2.0.0-dev.1-macos-arm64.zip");
execFileSync("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
await writeFile(
  join(stage, "build.json"),
  JSON.stringify(
    {
      version: "2.0.0-dev.1",
      electron: "45.0.0",
      kernel: kernelPackage.version,
      electronSha256: actual,
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);
// Preserve prior candidates. Cleanup must be an explicit, recoverable Trash move;
// this packaging path must never permanently remove release material.
console.log(JSON.stringify({ app, zip, stage }));
