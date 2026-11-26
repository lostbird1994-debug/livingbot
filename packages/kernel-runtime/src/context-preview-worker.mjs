import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { buildContextPreview, commandRenderer } from "./context-preview-renderer.mjs";

process.once("message", async ({ kernelEntry, config, agentId, sessionKey, hookResult }) => {
  try {
    const require = createRequire(kernelEntry);
    const snapshots = await import(
      pathToFileURL(require.resolve("openclaw/plugin-sdk/runtime-config-snapshot")).href
    );
    snapshots.setRuntimeConfigSnapshot(config);
    const sdk = await import(
      pathToFileURL(require.resolve("openclaw/plugin-sdk/agent-harness-runtime")).href
    );
    const render = await commandRenderer(kernelEntry);
    // Use the live Gateway's hook result. Tool discovery in this isolated
    // process must not substitute its registry for the running application's.
    const result = await buildContextPreview({
      config,
      agentId,
      sessionKey,
      render,
      hookRunner: {
        hasHooks: () => true,
        runBeforePromptBuild: async () => hookResult,
      },
      temporalContext: sdk.buildTemporalContextText({
        configuredTimezone: config.agents?.defaults?.userTimezone,
        sessionStatusAvailable: true,
      }),
    });
    process.send({ result }, () => process.exit(0));
  } catch (error) {
    process.send({ error: error.message }, () => process.exit(1));
  }
});
