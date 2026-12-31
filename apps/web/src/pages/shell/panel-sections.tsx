import type { LucideIcon } from "lucide-react";
import {
  CalendarClock,
  FolderOpen,
  Layers,
  LayoutDashboard,
  ListTodo,
  Package,
  Sparkles,
} from "lucide-react";
import type { PanelSection } from "../../lib/right-panel-state";

/** One name and one glyph per section, shared by the tab strip and the home grid. */
export const SECTION_META: Record<PanelSection, { label: string; Icon: LucideIcon }> = {
  board: { label: "看板", Icon: LayoutDashboard },
  computer: { label: "文件", Icon: FolderOpen },
  loaded: { label: "上下文", Icon: Layers },
  skills: { label: "技能", Icon: Sparkles },
  routines: { label: "定时", Icon: CalendarClock },
  todos: { label: "待办", Icon: ListTodo },
  artifacts: { label: "产出", Icon: Package },
};
