/**
 * A pinned widget is seen by the person at the width of the board: a split side panel or the
 * expanded full-width view. Before a widget tool result reaches the model, the host renders the
 * source in the sandbox document shell at both widths, screenshots it, and appends the findings
 * and both screenshots to that tool result, so the model sees the real rendering in the same
 * turn, before it tells the user the widget is done.
 */

const PREVIEW_PATH = "/api/kernel/widget-preview-check";
const MAX_SOURCE_CHARS = 1_500_000;
const PREVIEW_TIMEOUT_MS = 12_000;
const PREVIEW_RUNTIME = "openclaw";

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

/**
 * The source of a widget that will land on the session board, from either tool spelling.
 * Hook events carry the call as `params`; tool result middleware events carry it as `args`.
 */
export function pinnedWidgetPreview(event) {
  if (!event || typeof event !== "object") return undefined;
  const params = record(event.params) ?? record(event.args) ?? {};
  let args;
  if (event.toolName === "show_widget") args = params;
  else if (event.toolName === "dispatch_action" && params.id === "show_widget") args = record(params.args);
  if (!args || args.pin !== true) return undefined;
  const html = typeof args.widget_code === "string" ? args.widget_code : "";
  if (!html.trim() || html.length > MAX_SOURCE_CHARS) return undefined;
  const title = typeof args.title === "string" ? args.title.slice(0, 200) : "";
  return { title, html };
}

/** The plain-language note that travels with the two screenshots. */
export function previewReportText(result) {
  if (!result || !Array.isArray(result.shots) || result.shots.length === 0) return undefined;
  const lines = [
    "【看板组件自检】系统已按应用里的真实渲染环境（浅色主题、组件沙箱限制）自动截图，按顺序附在下面：",
  ];
  for (const [index, shot] of result.shots.entries()) {
    const truncated = shot.truncated ? "，组件较长，只截取了顶部" : "";
    lines.push(`${index + 1}. ${shot.label}（${shot.width}px）${truncated}`);
  }
  const problems = Array.isArray(result.problems)
    ? result.problems.filter((item) => typeof item === "string" && item.trim())
    : [];
  if (problems.length > 0) {
    lines.push("", "发现的问题（用户看到的就是这些截图）：");
    for (const problem of problems) lines.push(`- ${problem}`);
    lines.push(
      "先修好这些问题，再重新调用 show_widget（pin: true，同 name/title 会原地更新），重新看自检截图确认后再交付；不要向用户交付有问题的版本。",
    );
  } else {
    lines.push(
      "",
      "自动检查没有发现坏图、横向溢出或脚本报错。请自己看上面两张截图，确认排版和内容满意后再交付；不满意就改好重新调用 show_widget。",
    );
  }
  return lines.join("\n");
}

export function previewImages(result) {
  if (!result || !Array.isArray(result.shots)) return [];
  return result.shots
    .filter((shot) => typeof shot?.data === "string" && shot.data.length > 0)
    .map((shot) => ({
      type: "image",
      data: shot.data,
      mimeType: typeof shot.mimeType === "string" && shot.mimeType ? shot.mimeType : "image/jpeg",
    }));
}

/** The tool result content with the findings and screenshots appended; undefined when nothing to add. */
export function withPreviewContent(result, content) {
  const text = previewReportText(result);
  if (!text) return undefined;
  const images = previewImages(result);
  if (images.length === 0) return undefined;
  const existing =
    typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  return [...existing, { type: "text", text }, ...images];
}

export function registerWidgetPreview(api, target, token) {
  if (typeof api.registerAgentToolResultMiddleware !== "function") return;
  api.registerAgentToolResultMiddleware(
    async (event, context) => {
      try {
        if (context?.runtime !== PREVIEW_RUNTIME || event?.isError === true) return undefined;
        const source = pinnedWidgetPreview(event);
        if (!source) return undefined;
        const response = await fetch(new URL(PREVIEW_PATH, target), {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ ...source, sessionKey: context.sessionKey }),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return undefined;
        }
        const content = withPreviewContent(await response.json(), event.result?.content);
        if (!content) return undefined;
        return { result: { ...event.result, content } };
      } catch {
        // Rendering the preview is best-effort: a missing browser must never block a widget.
        return undefined;
      }
    },
    { runtimes: [PREVIEW_RUNTIME] },
  );
}
