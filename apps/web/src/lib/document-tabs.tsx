import { createContext, useCallback, useContext, useState } from "react";
import type { ArtifactTarget } from "./artifact-open";

/** A file the shell shows beside the chat. `mimeType` decides how the panel renders it. */
export type OpenDocument = { name: string; target: ArtifactTarget; mimeType?: string } & (
  | { kind: "artifact"; artifactId: string }
  | { kind: "message"; messageId: string; path: string }
  | { kind: "workspace"; botId: string; path: string }
);
export type DocumentTab = OpenDocument & { id: string };

const OpenDocumentContext = createContext<((document: OpenDocument) => void) | null>(null);
export const DocumentTabsProvider = OpenDocumentContext.Provider;
export const useOpenDocument = () => useContext(OpenDocumentContext);

export function isMarkdownFile(name: string, mimeType?: string) {
  return /\.md$/i.test(name) || mimeType?.split(";", 1)[0]?.trim() === "text/markdown";
}

/** File tabs live only in this chat and never create or change an agent task. */
export function useDocumentTabs(scope: string) {
  const [state, setState] = useState<{
    scope: string;
    opened: DocumentTab[];
    selected: string | null;
  }>({ scope, opened: [], selected: null });
  const current = state.scope === scope ? state : { scope, opened: [], selected: null };
  const open = useCallback(
    (document: OpenDocument) => {
      const source =
        document.kind === "artifact"
          ? document.artifactId
          : document.kind === "message"
            ? [document.messageId, document.path]
            : [document.botId, document.path];
      const id = JSON.stringify([document.target, document.kind, source]);
      setState((previous) => {
        const opened = previous.scope === scope ? previous.opened : [];
        return {
          scope,
          opened: opened.some((tab) => tab.id === id) ? opened : [...opened, { ...document, id }],
          selected: id,
        };
      });
    },
    [scope],
  );
  const select = useCallback(
    (id: string | null) => {
      setState((previous) =>
        previous.scope === scope
          ? { ...previous, selected: id }
          : { scope, opened: [], selected: null },
      );
    },
    [scope],
  );
  const close = useCallback(
    (id: string) => {
      setState((previous) => {
        if (previous.scope !== scope) return previous;
        const opened = previous.opened.filter((tab) => tab.id !== id);
        return {
          ...previous,
          opened,
          // Closing the shown tab leaves its neighbour showing, so the panel never sits empty.
          selected: previous.selected === id ? (opened.at(-1)?.id ?? null) : previous.selected,
        };
      });
    },
    [scope],
  );
  const closeAll = useCallback(() => {
    setState((previous) =>
      previous.scope === scope ? { ...previous, opened: [], selected: null } : previous,
    );
  }, [scope]);
  return {
    opened: current.opened,
    selected: current.opened.find((tab) => tab.id === current.selected),
    open,
    select,
    close,
    closeAll,
  };
}
