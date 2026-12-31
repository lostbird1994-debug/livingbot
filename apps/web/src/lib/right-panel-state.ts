/** The bot sections the panel can show as tabs. */
export type PanelSection =
  | "board"
  | "computer"
  | "loaded"
  | "skills"
  | "routines"
  | "todos"
  | "artifacts";

export const PANEL_SECTIONS: readonly PanelSection[] = [
  "board",
  "computer",
  "loaded",
  "skills",
  "routines",
  "todos",
  "artifacts",
];

export function isPanelSection(panel: Panel | null | undefined): panel is PanelSection {
  return panel !== null && PANEL_SECTIONS.includes(panel as PanelSection);
}

export type Panel =
  | "home"
  | "document"
  | "web"
  | PanelSection
  | "routine"
  | "create-group"
  | "group-settings"
  | "import-agent"
  | null;

/** The open tab set travels with the panel: which sections are open, and which tab is shown. */
export type RightPanelState = {
  panel: Panel;
  routineId?: string;
  openSections?: PanelSection[];
};

/** Panels that are safe to remember across reloads. */
const durablePanels: readonly Panel[] = [
  "home",
  "board",
  "computer",
  "routines",
  "todos",
  "artifacts",
  "loaded",
  "skills",
  "routine",
  "group-settings",
  null,
];

export function rightPanelStorageKey(
  userId: string,
  spaceId: string,
  kind: "bot" | "group",
  targetId: string,
): string {
  return `livingbot:right-panel-state:${userId}:${spaceId}:${kind}:${targetId}`;
}

function readOpenSections(value: Record<string, unknown>): PanelSection[] {
  if (!Array.isArray(value.openSections)) return [];
  return value.openSections.filter((entry): entry is PanelSection =>
    PANEL_SECTIONS.includes(entry as PanelSection),
  );
}

export function readRightPanelState(key: string): RightPanelState {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      !value ||
      typeof value !== "object" ||
      !("panel" in value) ||
      !durablePanels.includes(value.panel as Panel)
    )
      return { panel: null };
    const panel = value.panel as Panel;
    const openSections = readOpenSections(value as Record<string, unknown>);
    return {
      panel,
      // A saved section is always an open tab, even if an older record omitted it.
      openSections:
        isPanelSection(panel) && !openSections.includes(panel)
          ? [...openSections, panel]
          : openSections,
      ...(value.panel === "routine" &&
      "routineId" in value &&
      typeof value.routineId === "string" &&
      value.routineId
        ? { routineId: value.routineId }
        : {}),
    };
  } catch {
    return { panel: null };
  }
}

export function writeRightPanelState(
  key: string,
  panel: Panel,
  routineId?: string,
  openSections: PanelSection[] = [],
) {
  // Keep the last durable preference while a transient panel is open. Open files belong to
  // this visit only, so restoring them after a reload would show an empty panel.
  if (panel === "create-group" || panel === "import-agent" || panel === "document") return;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        panel,
        openSections,
        ...(panel === "routine" && routineId ? { routineId } : {}),
      }),
    );
  } catch {
    // Restricted storage must not prevent opening or closing the panel.
  }
}
