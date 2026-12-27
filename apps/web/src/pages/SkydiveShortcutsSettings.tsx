import { SettingsGroup, SettingsRow } from "../components/SettingsRows";

const SHORTCUTS: { keys: string; description: string }[] = [
  { keys: "⌃Space", description: "暂停 / 恢复 7×24 实时语音聆听" },
  { keys: "⌥Space", description: "显示 / 隐藏悬浮助手条" },
  { keys: "⌥D", description: "切换屏幕涂鸦模式" },
  { keys: "Esc", description: "清除屏幕涂鸦 / 停止当前任务" },
  { keys: "Esc × 2", description: "立即暂停语音和看屏" },
];

/** MiniSkydive's global shortcuts: fixed bindings the companion app registers itself. */
export function SkydiveShortcutsSettings() {
  return (
    <SettingsGroup title="快捷键">
      {SHORTCUTS.map((shortcut) => (
        <SettingsRow
          key={shortcut.keys}
          label={shortcut.description}
          control={
            <kbd className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
              {shortcut.keys}
            </kbd>
          }
        />
      ))}
    </SettingsGroup>
  );
}
