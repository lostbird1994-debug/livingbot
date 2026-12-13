import type { LucideIcon } from "lucide-react";
import { Fish, FolderOpen, Layers, ListChecks, Sparkles } from "lucide-react";
import type { PanelSection } from "../../lib/right-panel-state";

/** One name and one glyph per section, shared by the tab strip and the home grid. */
export const SECTION_META: Record<PanelSection, { label: string; Icon: LucideIcon }> = {
  computer: { label: "文件", Icon: FolderOpen },
  loaded: { label: "上下文", Icon: Layers },
  skills: { label: "技能", Icon: Sparkles },
  routines: { label: "任务", Icon: ListChecks },
  whale: { label: "养鱼", Icon: Fish },
};
