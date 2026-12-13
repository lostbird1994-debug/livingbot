/**
 * Word, Excel and PowerPoint files are zip containers of XML, so the page cannot draw them and
 * answers with a download instead. The app already carries the editor engine a Bot uses to read
 * and write those files — the optional local-office package the kernel starts as its
 * `local_office` MCP server — and that engine serves a read-only editor page on loopback that
 * the page can frame. One engine, two uses: the Bot edits the file, the page shows it.
 *
 * The package is discovered from the kernel config, so this whole path disappears until someone
 * installs local office. Everything here is lazy: nothing spawns until a document is previewed.
 */
const { createHash } = require("node:crypto");
const { readFile, mkdir, writeFile } = require("node:fs/promises");
const { basename, dirname, join } = require("node:path");

/** The kernel starts the MCP server with this flag naming the engine package. */
const ENGINE_FLAG = "--engine-package";

/**
 * The engine package named by the kernel's `local_office` server, or null when that server is
 * not configured. Pure so it can be read without a kernel or an engine.
 */
function enginePackageFromConfig(config) {
  const args = config?.mcp?.servers?.local_office?.args;
  if (!Array.isArray(args)) return null;
  const index = args.indexOf(ENGINE_FLAG);
  const value = index < 0 ? undefined : args[index + 1];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A file name the engine can open: one path segment, no control characters, extension kept. */
function safeFileName(name) {
  const base = basename(String(name).replace(/\\/g, "/"));
  const cleaned = [...base]
    .filter((char) => char.codePointAt(0) > 0x1f)
    .join("")
    .trim();
  const safe = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "document";
  return safe.length > 120 ? safe.slice(-120) : safe;
}

/**
 * One copy per distinct content, named after it: reopening the same document reuses the file on
 * disk instead of writing a second copy.
 */
function previewCopyPath(directory, name, bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  return join(directory, digest, safeFileName(name));
}

function createOfficePreview({ dataRoot, enginePackage = null, logger = console }) {
  const directory = join(dataRoot, "temporary", "office-preview");
  let started;

  async function packageDirectory() {
    if (enginePackage) return enginePackage;
    try {
      const config = JSON.parse(
        await readFile(join(dataRoot, "data", "kernel-config.json"), "utf8"),
      );
      return enginePackageFromConfig(config);
    } catch {
      // No kernel config yet (first run) or an unreadable one: no engine to borrow.
      return null;
    }
  }

  /** Starts the engine once; a start that fails is retried on the next preview. */
  function engine() {
    started ??= (async () => {
      const packageDir = await packageDirectory();
      if (!packageDir) return null;
      let TencentDocsService;
      try {
        ({ TencentDocsService } = require(
          join(packageDir, "lib", "common", "tencent-docs-service.js"),
        ));
      } catch (error) {
        logger.warn("Local office engine is not loadable:", error);
        return null;
      }
      const service = new TencentDocsService({
        logDir: join(dataRoot, "logs"),
        corsOrigins: [],
        logger: {
          info() {},
          warn() {},
          error: (message) => logger.error("Office preview engine:", message),
          debug() {},
        },
      });
      // No binary for this platform: report the package as unusable instead of a dead URL.
      if (!(await service.canEnsureStart())) return null;
      await service.ensureStarted();
      return service;
    })().catch((error) => {
      logger.error("Office preview engine failed to start:", error);
      started = undefined;
      return null;
    });
    return started;
  }

  /**
   * A loopback page that renders `bytes`, or null when this computer has no engine. Throws only
   * for a file the engine refuses, which the page answers with its own download offer.
   */
  async function preview(name, bytes) {
    const service = await engine();
    if (!service) return null;
    const file = previewCopyPath(directory, name, bytes);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    return service.getPreviewUrl(file, { mode: "readonly" });
  }

  async function dispose() {
    const service = await started?.catch(() => null);
    started = undefined;
    await service?.dispose();
  }

  return { preview, dispose };
}

module.exports = { createOfficePreview, enginePackageFromConfig, previewCopyPath, safeFileName };
