import type { FigureVisual, WidgetVisual } from "@livingbot/contracts";
import { useEffect, useState } from "react";
import { WidgetView } from "./widget.web";

type Loaded = Pick<WidgetVisual, "title" | "code" | "format" | "loadingMessages">;
type State = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; figure: Loaded };

type Fetcher = (ref: string) => Promise<Response>;

let requestFigure: Fetcher = (ref) =>
  fetch(`/api/figures/${encodeURIComponent(ref)}`, { headers: { accept: "application/json" } });

/** The host supplies its authenticated transport; a plain page falls back to same-origin fetch. */
export function setFigureFetcher(fetcher: Fetcher) {
  requestFigure = fetcher;
}

async function fetchFigure(ref: string): Promise<Loaded> {
  const response = await requestFigure(ref);
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as Loaded;
}

/**
 * The tool stores the figure and the reply carries only its reference, so the drawing never travels
 * through message text. A figure that cannot be fetched degrades to one readable line.
 */
export function FigureView({ visual, resolver = fetchFigure }: {
  visual: FigureVisual;
  resolver?: (ref: string) => Promise<Loaded>;
}) {
  const [state, setState] = useState<State>({ phase: "loading" });
  useEffect(() => {
    let current = true;
    resolver(visual.ref)
      .then((figure) => { if (current) setState({ phase: "ready", figure }); })
      .catch(() => { if (current) setState({ phase: "failed" }); });
    return () => { current = false; };
  }, [resolver, visual.ref]);

  if (state.phase === "ready")
    return (
      <WidgetView
        visual={{
          version: 1,
          kind: "widget",
          title: visual.title,
          description: visual.description,
          format: state.figure.format,
          code: state.figure.code,
          ...(state.figure.loadingMessages ? { loadingMessages: state.figure.loadingMessages } : {}),
        }}
      />
    );
  return (
    <p className="rk-figure-pending" role="status">
      {state.phase === "loading"
        ? `${visual.loadingMessages?.[0] ?? "正在绘制图示"}…`
        : "这张图暂时没能加载。"}
    </p>
  );
}
