const { join } = require("node:path");

function resolveWebRoot({ isPackaged, dataRoot, resourcesPath, existsSync }) {
  const bundledWeb = join(resourcesPath, "web");
  if (isPackaged) return bundledWeb;

  const overrideWeb = join(dataRoot, "web");
  return existsSync(join(overrideWeb, "index.html")) ? overrideWeb : bundledWeb;
}

module.exports = { resolveWebRoot };
