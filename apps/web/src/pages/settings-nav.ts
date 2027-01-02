import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  Bell,
  Brain,
  Cable,
  CalendarClock,
  CloudDownload,
  Cpu,
  CreditCard,
  Database,
  FolderLock,
  FolderOpen,
  Globe,
  Keyboard,
  KeyRound,
  LayoutGrid,
  MessageCircle,
  MessageSquareText,
  Monitor,
  Palette,
  Plug,
  Rocket,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles,
  UserRound,
  Volume2,
  Wallet,
  Wrench,
  Zap,
} from "lucide-react";
import type { ComponentType } from "react";
import type { SettingsSection } from "./shell-overlay";

/** The three independent settings panels the account menu opens. */
export type SettingsPanel = "global" | "workspace" | "bot";

export const SETTINGS_PANELS: readonly SettingsPanel[] = ["global", "workspace", "bot"];

export type SettingsNavItem = {
  id: SettingsSection;
  label: string;
  keywords?: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
};

/** The sections each panel shows, in nav order. */
const PANEL_SECTIONS: Record<SettingsPanel, readonly SettingsSection[]> = {
  global: [
    "general",
    "motion",
    "prompts",
    "models",
    "voice",
    "web-search",
    "warehouse",
    "confirmations",
    "vault",
    "messaging",
    "wallet",
    "computer",
    "billing",
    "updates",
  ],
  workspace: [
    "space",
    "space-rules",
    "space-chat",
    "space-models",
    "space-voice",
    "space-maintenance",
    "space-confirmations",
    "space-file-fence",
    "space-tools",
    "memory",
  ],
  bot: [
    "bot-role",
    "bot-appearance",
    "bot-notifications",
    "bot-model",
    "bot-memory",
    "bot-review",
    "bot-voice",
    "bot-tools",
    "bot-file-fence",
    "bot-channels",
  ],
};

const SECTION_PANEL = new Map<SettingsSection, SettingsPanel>(
  SETTINGS_PANELS.flatMap((panel) => PANEL_SECTIONS[panel].map((id) => [id, panel] as const)),
);

type NavGroupSpec = { label: string; sections: readonly SettingsSection[] };

const CAPABILITY_SECTIONS: readonly SettingsSection[] = [
  "bot-model",
  "bot-memory",
  "bot-review",
  "bot-voice",
  "bot-tools",
  "bot-channels",
];

/**
 * How a panel's sections group in the nav: preferences, what the app can do, what is risky.
 * The hosted build lists other account pages, so it groups them its own way. Labels are read
 * when the nav is built, so switching language relabels the groups on the next render.
 */
function navGroups(): Record<SettingsPanel, readonly NavGroupSpec[]> {
  return {
    global: [
      {
        label: t`Preferences`,
        sections: [
          "general",
          "motion",
          "chat",
          "notifications",
          "regional",
          "system",
          "rules",
          "prompts",
          "shortcuts",
        ],
      },
      {
        label: t`Capabilities`,
        sections: [
          "models",
          "voice",
          "web-search",
          "skydive",
          "warehouse",
          "maintenance",
          "memory",
          "administrator",
        ],
      },
      { label: t`Security`, sections: ["confirmations", "file-fence", "advanced"] },
    ],
    workspace: [
      {
        label: "分组",
        sections: [
          "space",
          "space-rules",
          "space-chat",
          "space-models",
          "space-voice",
          "space-maintenance",
          "space-confirmations",
          "space-file-fence",
          "space-tools",
          "memory",
        ],
      },
    ],
    bot: [
      { label: t`Identity`, sections: ["bot-role"] },
      { label: t`Preferences`, sections: ["bot-appearance", "bot-notifications"] },
      { label: t`Capabilities`, sections: CAPABILITY_SECTIONS },
      { label: t`Security`, sections: ["bot-file-fence"] },
    ],
  };
}

export type SettingsNavSection = { label: string; items: SettingsNavItem[] };

/** The panel a section belongs to; anything unmapped is account-wide. */
export function settingsPanelOf(section: SettingsSection, native = true): SettingsPanel {
  if (native && ["memory", "connections", "data"].includes(section)) return "global";
  // A workspace's own rules open under the workspace, so a link lands there instead of falling
  // back to the account panel and losing the target it was written for.
  if (section === "space-rules" || section.startsWith("space-")) return "workspace";
  return SECTION_PANEL.get(section) ?? "global";
}

/** The section each panel opens on when the account menu picks it. */
export const SETTINGS_PANEL_DEFAULT: Record<SettingsPanel, SettingsSection> = {
  global: "general",
  workspace: "space",
  bot: "bot-role",
};

/** The sections this deployment offers. A hidden section is not a nav item anywhere. */
export type SettingsAvailability = {
  messaging: boolean;
  wallet: boolean;
  computer: boolean;
  billing: boolean;
  updates: boolean;
  native?: boolean;
};

const NEEDS: Partial<Record<SettingsSection, keyof SettingsAvailability>> = {
  // The provider keys live in this machine's kernel config.
  "web-search": "native",
  messaging: "messaging",
  wallet: "wallet",
  computer: "computer",
  billing: "billing",
  updates: "updates",
};

const ICONS: Record<SettingsSection, SettingsNavItem["icon"]> = {
  general: Settings,
  motion: Zap,
  chat: MessageCircle,
  notifications: Bell,
  regional: Settings,
  system: Monitor,
  rules: ScrollText,
  prompts: MessageSquareText,
  shortcuts: Keyboard,
  advanced: Settings,
  connections: Plug,
  data: Database,
  space: LayoutGrid,
  models: Cpu,
  "space-models": Cpu,
  "space-rules": ScrollText,
  memory: Brain,
  voice: Volume2,
  "web-search": Globe,
  skydive: Rocket,
  warehouse: FolderOpen,
  maintenance: CalendarClock,
  administrator: Sparkles,
  "space-voice": Volume2,
  confirmations: ShieldCheck,
  "file-fence": FolderLock,
  "space-confirmations": ShieldCheck,
  "space-chat": MessageCircle,
  "space-maintenance": CalendarClock,
  "space-file-fence": FolderLock,
  "space-tools": Wrench,
  vault: KeyRound,
  "space-vault": KeyRound,
  messaging: MessageCircle,
  wallet: Wallet,
  computer: Monitor,
  billing: CreditCard,
  updates: CloudDownload,
  "bot-role": UserRound,
  "bot-appearance": Palette,
  "bot-notifications": Bell,
  "bot-model": Cpu,
  "bot-memory": Brain,
  "bot-review": Sparkles,
  "bot-voice": Volume2,
  "bot-tools": Wrench,
  "bot-file-fence": FolderLock,
  "bot-channels": Cable,
};

/** The names the three panels carry in the account menu and their headers. */
export function useSettingsPanelLabels(): Record<SettingsPanel, string> {
  const { t } = useLingui();
  return {
    global: t`Global settings`,
    workspace: "分组设置",
    bot: t`Bot settings`,
  };
}

/** One panel's nav items, in order, with the sections this deployment hides left out. */
export function useSettingsNavItems(
  panel: SettingsPanel,
  available: SettingsAvailability,
): SettingsNavItem[] {
  const { t } = useLingui();
  const labels: Record<SettingsSection, string> = {
    general: t`Appearance`,
    motion: "动效",
    chat: t`Chat`,
    notifications: t`Notifications`,
    regional: t`Language and region`,
    system: t`System`,
    rules: t`Shared rules`,
    prompts: t`Prompt library`,
    shortcuts: t`Keyboard shortcuts`,
    advanced: t`Advanced`,
    connections: t`Connections and accounts`,
    data: t`Data and import`,
    space: "概览",
    models: t`Models`,
    "space-models": "模型",
    "space-rules": "补充规则",
    "space-chat": "聊天",
    "space-maintenance": "每日维护",
    "space-file-fence": "文件访问围栏",
    "space-tools": "工具与连接",
    memory: t`Memory`,
    voice: t`Voice`,
    "web-search": t`Web search`,
    skydive: t`Mini Skydive`,
    warehouse: "资料仓库",
    maintenance: t`Daily maintenance`,
    administrator: t`Super admin`,
    "space-voice": "语音",
    confirmations: t`Approvals`,
    "file-fence": t`File access fence`,
    "space-confirmations": "审批",
    vault: t`Vault`,
    "space-vault": t`Vault`,
    messaging: t`Messaging`,
    wallet: t`Wallet`,
    computer: t`Computer`,
    billing: t`Billing`,
    updates: t`Updates`,
    "bot-role": t`Role and instructions`,
    "bot-appearance": t`Appearance · this device`,
    "bot-model": t`Model and thinking`,
    "bot-memory": t`Memory`,
    "bot-review": t`Daily maintenance`,
    "bot-notifications": t`Notifications`,
    "bot-voice": t`Voice`,
    "bot-tools": t`Tools and connections`,
    "bot-file-fence": t`File access fence`,
    "bot-channels": t`渠道`,
  };
  const sections: readonly SettingsSection[] =
    panel === "global"
      ? [
          "general",
          "motion",
          "chat",
          "notifications",
          "regional",
          "system",
          "rules",
          "prompts",
          "shortcuts",
          "models",
          "voice",
          "web-search",
          "skydive",
          "warehouse",
          "maintenance",
          "administrator",
          "confirmations",
          "file-fence",
          "memory",
          "advanced",
        ]
      : panel === "workspace"
        ? [
            "space",
            "space-rules",
            "space-chat",
            "space-models",
            "space-voice",
            "space-maintenance",
            "space-confirmations",
            "space-file-fence",
            "space-tools",
            "memory",
          ]
        : PANEL_SECTIONS.bot;
  // Search terms, never shown: both languages so the settings search answers either way.
  const keywords: Partial<Record<SettingsSection, string>> = {
    general: "外观 主题 深色 浅色 侧栏 密度 appearance theme density",
    motion: "动效 动画 速度 飞行 轨迹 弧线 信封 motion animation speed flight",
    chat: "聊天 回车 流式 思考 执行过程 图片 streaming thinking",
    notifications:
      "通知 完成后通知 系统通知 桌面通知 提醒 完成 notify notification notifications alert",
    regional: "语言 时区 地区 language timezone locale",
    system: "系统 链接 打开方式 文件 开机 启动 登录 system link open file login start",
    rules: "共享规则 全局规则 提示词 每个 Bot 都遵守 rules shared global prompt",
    prompts: "提示词库 提示词 快捷短语 片段 模板 prompt prompts library snippet",
    shortcuts: "快捷键 组合键 键盘 shortcut keyboard keys",
    models: "模型 服务地址 API 密钥 上下文 输出 token 思考强度 provider context reasoning model",
    voice: "语音 听写 麦克风 识别 朗读 声音 speech voice dictation tts stt",
    "web-search": "联网搜索 搜索 web search xai grok deepseek kimi minimax",
    skydive: "Mini Skydive 模型 语音控制 电脑 桌面胶囊 skydive model key",
    warehouse: "资料仓库 自动扫描 显示方式 详细 精简 来源 warehouse auto scan view",
    maintenance:
      "每日维护 每日整理 每日复盘 复盘 整理记忆 整理工作区 清理 工作区 maintenance tidy organize review",
    administrator: "超级管理员 自我进化 自动优化 空闲复盘 RSI super admin idle review",
    confirmations: "审批 确认 权限 授权 规则 approval permission",
    "file-fence": "文件访问围栏 围栏 文件权限 资料仓库 访问范围 审批 file fence sandbox permission",
    connections: "连接 账号 MCP OAuth 登录 工具 服务 connection login authorization",
    memory: "记忆 检索 搜索 来源 恢复 memory retrieval",
    space: "分组 概览 设置 group overview",
    "space-chat": "分组聊天 聊天背景 结论 流式 思考 头像 回车 小标题 chat background",
    "space-models": "分组模型 思考强度 model thinking",
    "space-voice": "分组语音 声音 朗读 提醒 voice",
    "space-maintenance": "分组每日维护 复盘 整理 记忆 maintenance review",
    "space-confirmations": "分组审批 确认 权限 approval",
    "space-file-fence": "分组文件访问围栏 围栏 文件权限 file fence",
    "space-tools": "分组工具 连接 tools connections",
    "space-rules": "规则 分组规则 补充规则 本分组 rules group",
    "bot-review":
      "每日整理 每日复盘 复盘 整理记忆 整理工作区 清理 工作区 review maintenance tidy organize workspace memory skill 自省 学习 沉淀 频率 时间",
    "bot-file-fence":
      "文件访问围栏 围栏 文件权限 资料仓库 访问范围 审批 单个 Bot file fence sandbox permission",
    "bot-appearance": "外观 聊天背景 壁纸 主题 appearance background wallpaper",
    "bot-notifications": "通知 完成后通知 系统通知 桌面通知 提醒 notify notification alert",
    "bot-channels":
      "渠道 连接 飞书 企业微信 微信 QQ 机器人 channel connect feishu wecom weixin qqbot",
    advanced: "高级 能力 审计 超级管理员 定期 频率 audit administrator",
  };
  return sections
    .filter((id) => {
      const need = NEEDS[id];
      return need ? available[need] : true;
    })
    .map((id) => ({ id, label: labels[id], icon: ICONS[id], keywords: keywords[id] }));
}

/**
 * One panel's nav, grouped by what the settings are about. A section the group list does not
 * mention still shows, appended to the last group, so a new section is never silently hidden.
 */
export function groupSettingsNav(
  panel: SettingsPanel,
  items: readonly SettingsNavItem[],
  native: boolean,
): SettingsNavSection[] {
  const specs = navGroups()[panel];
  const byId = new Map(items.map((item) => [item.id, item]));
  const groups = specs
    .map((spec) => ({
      label: spec.label,
      items: spec.sections.flatMap((id) => byId.get(id) ?? []),
    }))
    .filter((group) => group.items.length > 0);
  const grouped = new Set(groups.flatMap((group) => group.items.map((item) => item.id)));
  const rest = items.filter((item) => !grouped.has(item.id));
  if (rest.length > 0) {
    groups.push({ label: t`Other`, items: rest });
  }
  return groups;
}
