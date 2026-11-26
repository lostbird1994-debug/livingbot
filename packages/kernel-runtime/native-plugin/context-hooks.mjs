import { getGlobalHookRunner } from "openclaw/plugin-sdk/plugin-runtime";

/** Preview the live registry's ordinary private-chat injections without a run. */
export function registerContextHooks(api) {
  api.registerGatewayMethod(
    "livingbot.context.hooks",
    async ({ params, respond }) => {
      try {
        const { agentId, sessionKey } = params;
        if (
          !api.runtime.config.current().agents?.entries?.[agentId] ||
          typeof sessionKey !== "string" ||
          !sessionKey.startsWith(`agent:${agentId}:explicit:livingbot-`)
        )
          throw new Error("A registered Bot's private-chat context is required");
        const runner = getGlobalHookRunner();
        const result = runner?.hasHooks("before_prompt_build")
          ? await runner.runBeforePromptBuild(
              { prompt: "", messages: [] },
              {
                agentId,
                sessionKey,
                runId: "livingbot-context-preview",
                messageProvider: "webchat",
              },
            )
          : {};
        respond(true, result ?? {});
      } catch (error) {
        respond(false, undefined, { code: "UNAVAILABLE", message: error.message });
      }
    },
    { scope: "operator.write" },
  );
}
