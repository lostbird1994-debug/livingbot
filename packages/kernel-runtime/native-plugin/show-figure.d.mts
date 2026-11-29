export declare const SHOW_FIGURE_FENCE: string;
export declare const THEME_VARIABLES: Set<string>;
export type FigureDraft = {
  title: string;
  description: string;
  code: string;
  format: "svg" | "html";
  loadingMessages: string[];
};
export declare function markupIssue(code: string, format: "svg" | "html"): string | undefined;
export declare function loadingMessages(value: unknown): string[];
export declare function prepareFigure(args: Record<string, unknown>): { error: string } | { figure: FigureDraft };
export declare function figureFence(visual: {
  title: string;
  description: string;
  ref: string;
  messages?: string[];
}): string;
export declare function registerShowFigure(
  api: { registerTool: (tool: unknown, options: { name: string; workspaceAccess: boolean }) => void },
  endpoint: URL,
  token: string,
): void;
