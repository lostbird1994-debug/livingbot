import type { RosterBot } from "../demo";
import { SITE_DESCRIPTION } from "../site";
import { CLAUDE_CHATGPT_SUBSCRIPTION_FAQ } from "../subscription-faq";
import type { Locale } from "./locales";

export const HOME_MODEL_PROVIDERS = ["Claude", "ChatGPT", "OpenRouter", "Grok", "Ollama", "LM Studio"];

export const HOME_CHANNELS = [
  { id: "slack", name: "Slack", selfHosted: false },
  { id: "imessage", name: "iMessage & SMS", selfHosted: true },
  { id: "whatsapp", name: "WhatsApp", selfHosted: true },
  { id: "telegram", name: "Telegram", selfHosted: true },
] as const;

export const HOME_FEATURE_KINDS = ["apps", "teach", "memory", "triggers", "team", "call"] as const;
export type HomeFeatureKind = (typeof HOME_FEATURE_KINDS)[number];


export type HomeCopy = {
  title: string;
  description: string;
  ogImageAlt: string;
  availableLanguage: string;
  skipToContent: string;
  nav: {
    home: string;
    primary: string;
    menu: string;
    docs: string;
    integrations: string;
    blog: string;
    github: string;
    getStarted: string;
  };
  hero: {
    eyebrow: string;
    heading: string;
    lead: string;
    getStarted: string;
    download: Record<"mac" | "windows" | "linux" | "ios" | "android", string>;
    viewOnGithub: string;
    setupWithAgent: string;
    copiedForAgent: string;
    copyFailed: string;
  };
  selfHost: {
    heading: string;
    copy: string;
    worksWith: string;
    mock: { model: string; weekdays: string; approval: string; approve: string; deny: string };
    features: Array<{ title: string; body: string }>;
  };
  platforms: {
    heading: string;
    web: string;
    desktop: string;
    mobile: string;
  };
  roster: {
    eyebrow: string;
    heading: string;
    copy: string;
    bots: RosterBot[];
  };
  features: {
    heading: string;
    items: Record<HomeFeatureKind, { title: string; body: string }>;
    mock: {
      calling: string;
      memory: string;
      memoryNotes: [string, string];
      triggers: [string, string, string];
      recording: string;
      skillSaved: string;
    };
  };
  faq: {
    heading: string;
    items: Array<{ question: string; answer: string }>;
  };
  openSource: {
    heading: string;
    copy: string;
    starOnGithub: string;
    readTheDocs: string;
  };
  cta: {
    heading: string;
    copy: string;
    openSourceValue: string;
    selfHostValue: string;
    stats: Array<{ value: "stars" | "license" | "openSource" | "selfHost"; label: string }>;
  };
  footer: {
    navLabel: string;
    languagesLabel: string;
    links: {
      docs: string;
      product: string;
      changelog: string;
      alternatives: string;
      all: string;
      about: string;
      support: string;
      privacy: string;
      terms: string;
      company: string;
      blog: string;
      iosApp: string;
      androidApp: string;
    };
  };
};

const EN_ROSTER: RosterBot[] = [
  {
    name: "Sales Outbound",
    color: "#F5A03C",
    slug: "rakazo/sales-outbound",
    desc: "Research prospects and draft follow-ups.",
  },
  {
    name: "Inbox Manager",
    color: "#6A6BF5",
    slug: "rakazo/inbox-manager",
    desc: "Sort email and draft replies.",
  },
  {
    name: "Talent Scout",
    color: "#3B82F6",
    slug: "rakazo/talent-scout",
    desc: "Review applications and shortlist candidates.",
  },
  {
    name: "Expense Manager",
    color: "#F2622A",
    slug: "rakazo/expense-manager",
    desc: "Match receipts to payments.",
  },
  {
    name: "Coding Agent",
    color: "#5B6EE1",
    slug: "rakazo/coding-agent",
    desc: "Make code changes on your computer.",
  },
  {
    name: "Account Manager",
    color: "#9B5CF6",
    slug: "rakazo/account-manager",
    desc: "Prepare replies and track renewals.",
  },
  {
    name: "Paid Media",
    color: "#3EC5A8",
    slug: "rakazo/paid-media",
    desc: "Review ad spend and report changes.",
  },
  {
    name: "Chief of Staff",
    color: "#8B93A8",
    slug: "rakazo/chief-of-staff",
    desc: "Prepare briefings and coordinate your bots.",
  },
];



const ZH_ROSTER: RosterBot[] = [
  {
    name: "Sales Outbound",
    color: "#F5A03C",
    slug: "rakazo/sales-outbound",
    desc: "调研客户，起草跟进邮件。",
  },
  {
    name: "Inbox Manager",
    color: "#6A6BF5",
    slug: "rakazo/inbox-manager",
    desc: "整理邮件，起草回复。",
  },
  {
    name: "Talent Scout",
    color: "#3B82F6",
    slug: "rakazo/talent-scout",
    desc: "审核简历，筛选候选人。",
  },
  {
    name: "Expense Manager",
    color: "#F2622A",
    slug: "rakazo/expense-manager",
    desc: "核对收据与付款。",
  },
  {
    name: "Coding Agent",
    color: "#5B6EE1",
    slug: "rakazo/coding-agent",
    desc: "在你的电脑上修改代码。",
  },
  {
    name: "Account Manager",
    color: "#9B5CF6",
    slug: "rakazo/account-manager",
    desc: "准备回复，跟进续约。",
  },
  {
    name: "Paid Media",
    color: "#3EC5A8",
    slug: "rakazo/paid-media",
    desc: "检查广告支出，汇报变化。",
  },
  {
    name: "Chief of Staff",
    color: "#8B93A8",
    slug: "rakazo/chief-of-staff",
    desc: "准备简报，协调 Bot。",
  },
];











const HOME_COPY: Record<Locale, HomeCopy> = {
  en: {
    title: "LivingBot | Open source Grok Bot alternative",
    description: SITE_DESCRIPTION,
    ogImageAlt:
      "LivingBot. AI teammates you actually own. Your keys, your model, your machine.",
    availableLanguage: "English",
    skipToContent: "Skip to content",
    nav: {
      home: "LivingBot home",
      primary: "Primary",
      menu: "Menu",
      docs: "Docs",
      integrations: "Integrations",
      blog: "Blog",
      github: "GitHub",
      getStarted: "Get started",
    },
    hero: {
      eyebrow: "Open source",
      heading: "The open source Grok Bot alternative you actually own",
      lead: "Give your bots a job. Check in from any device.",
      getStarted: "Get started",
      download: {
        mac: "Download for macOS",
        windows: "Download for Windows",
        linux: "Download for Linux",
        ios: "Download for iOS",
        android: "Download for Android",
      },
      viewOnGithub: "View on GitHub",
      setupWithAgent: "Set up with your agent",
      copiedForAgent: "Copied for your agent",
      copyFailed: "Copy failed. Try again.",
    },
    selfHost: {
      heading: "Self-hosted",
      copy: "Your machine, your models, your control.",
      worksWith: "Works with",
      mock: { model: "Model", weekdays: "Weekdays at 9:00", approval: "Approval required", approve: "Approve", deny: "Deny" },
      features: [
        { title: "Your model", body: "Choose a different model for each bot." },
        { title: "Work on a schedule", body: "Run recurring tasks while your computer stays on." },
        { title: "You set the limits", body: "Decide which actions need your approval." },
      ],
    },
    platforms: {
      heading: "Wherever you are",
      web: "Web",
      desktop: "Desktop",
      mobile: "Mobile",
    },
    roster: {
      eyebrow: "Your bot team",
      heading: "Give each bot a job",
      copy: "Start with a template. Make it yours.",
      bots: EN_ROSTER,
    },
    features: {
      heading: "More than chat",
      items: {
        call: { title: "It calls you", body: "When something needs you, your bot calls you in the app. Talk it through." },
        apps: { title: "Works in your apps", body: "Connect Gmail, GitHub, Notion, and any MCP server." },
        memory: { title: "Remembers", body: "Bots keep what they learn and share it with the team." },
        triggers: { title: "Wakes up on its own", body: "On a schedule, a webhook, a GitHub event, or a change it watches." },
        team: { title: "Hands off work", body: "Bots delegate to each other and work together in groups." },
        teach: { title: "Learns by watching", body: "Show a task once on its computer. It saves the steps as a skill." },
      },
      mock: {
        calling: "Calling…",
        memory: "Memory",
        memoryNotes: ["Prefers short replies", "Acme renews in March"],
        triggers: ["Weekdays at 9:00", "New GitHub issue", "Webhook"],
        recording: "Recording",
        skillSaved: "Saved as a skill",
      },
    },
    faq: {
      heading: "FAQ",
      items: [
        CLAUDE_CHATGPT_SUBSCRIPTION_FAQ,
        {
          question: "Do I need an API key if I already pay for Claude or ChatGPT?",
          answer:
            "No. Sign in with Claude Pro/Max or ChatGPT Plus/Pro and that subscription covers the model. An API key is the other path, for Anthropic, OpenAI, OpenRouter, or Grok. LivingBot does not pay either way.",
        },
        {
          question: "Can I run a local model?",
          answer:
            "Yes. Point a bot at a local OpenAI-compatible server such as Ollama or LM Studio. Each bot can use a different model.",
        },
      ],
    },
    openSource: {
      heading: "Open source",
      copy: "Apache-2.0. Run it, change it, make it yours.",
      starOnGithub: "Star on GitHub",
      readTheDocs: "Read the docs",
    },
    cta: {
      heading: "Meet your first bot",
      copy: "Hand over your next task.",
      openSourceValue: "Open source",
      selfHostValue: "Self-host",
      stats: [
        { value: "stars", label: "GitHub stars" },
        { value: "license", label: "License" },
        { value: "openSource", label: "No seats, no gates" },
        { value: "selfHost", label: "Your machine" },
      ],
    },
    footer: {
      navLabel: "Footer",
      languagesLabel: "Language",
      links: {
        docs: "Docs",
        product: "Product",
        changelog: "Changelog",
        alternatives: "Alternatives",
        all: "All",
        about: "About",
        support: "Support",
        privacy: "Privacy",
        terms: "Terms",
        company: "Company",
        blog: "Blog",
        iosApp: "iPhone app",
        androidApp: "Android app",
      },
    },
  },
  zh: {
    title: "LivingBot | 开源 Grok Bot 替代品",
    description:
      "LivingBot 是一个开源 Grok Bot 替代品，用于运行真正干活的持久化 AI 队友。密钥、模型、机器，都归你所有。",
    ogImageAlt: "LivingBot：真正属于你的 AI 队友。密钥、模型、机器，都归你所有。",
    availableLanguage: "Chinese",
    skipToContent: "跳到主要内容",
    nav: {
      home: "LivingBot 首页",
      primary: "主导航",
      menu: "菜单",
      docs: "文档",
      integrations: "集成",
      blog: "博客",
      github: "GitHub",
      getStarted: "开始使用",
    },
    hero: {
      eyebrow: "开源",
      heading: "真正属于你的开源 Grok Bot 替代品",
      lead: "把工作交给 Bot，随时用任意设备查看。",
      getStarted: "开始使用",
      download: {
        mac: "下载 macOS 版",
        windows: "下载 Windows 版",
        linux: "下载 Linux 版",
        ios: "下载 iOS 版",
        android: "下载 Android 版",
      },
      viewOnGithub: "在 GitHub 上查看",
      setupWithAgent: "用你的智能体安装",
      copiedForAgent: "已为你的智能体复制",
      copyFailed: "复制失败。请重试。",
    },
    selfHost: {
      heading: "自托管",
      copy: "电脑、模型、控制权，都归你。",
      worksWith: "支持",
      mock: { model: "模型", weekdays: "工作日 9:00", approval: "需要审批", approve: "批准", deny: "拒绝" },
      features: [
        { title: "自选模型", body: "为每个 Bot 选择不同的模型。" },
        { title: "按时自动执行", body: "电脑保持开机，重复任务按时执行。" },
        { title: "由你设定权限", body: "决定哪些操作需要你批准。" },
      ],
    },
    platforms: {
      heading: "随时随地",
      web: "网页版",
      desktop: "桌面端",
      mobile: "移动端",
    },
    roster: {
      eyebrow: "你的 Bot 团队",
      heading: "给每个 Bot 分配工作",
      copy: "选个模板，按你的需求调整。",
      bots: ZH_ROSTER,
    },
    features: {
      heading: "不止聊天",
      items: {
        call: { title: "它会给你打电话", body: "需要你的时候，机器人会在应用里给你打电话。当面说清楚。" },
        apps: { title: "在你的应用里工作", body: "连接 Gmail、GitHub、Notion 以及任何 MCP 服务器。" },
        memory: { title: "记得住", body: "机器人会记住学到的东西，并与团队共享。" },
        triggers: { title: "自己醒来", body: "按计划、Webhook、GitHub 事件，或它关注的变化触发。" },
        team: { title: "把工作交出去", body: "机器人之间互相委派，也能在群组里协作。" },
        teach: { title: "看一遍就会", body: "在它的电脑上演示一次任务，它会把步骤存成技能。" },
      },
      mock: {
        calling: "呼叫中…",
        memory: "记忆",
        memoryNotes: ["喜欢简短回复", "Acme 三月续约"],
        triggers: ["工作日 9:00", "新的 GitHub issue", "Webhook"],
        recording: "录制中",
        skillSaved: "已存为技能",
      },
    },
    faq: {
      heading: "常见问题",
      items: [
        {
          question: "可以用我的 Claude Pro/Max 或 ChatGPT Plus/Pro 订阅吗？",
          answer:
            "可以 — 用该订阅登录，或使用 API 密钥、OpenRouter，或本地的 OpenAI 兼容服务（Ollama、LM Studio 等）。模型费用不由 LivingBot 支付。",
        },
        {
          question: "已经在为 Claude 或 ChatGPT 付费，还需要 API 密钥吗？",
          answer:
            "不需要。用 Claude Pro/Max 或 ChatGPT Plus/Pro 登录，由该订阅承担模型费用。API 密钥是另一条路，用于 Anthropic、OpenAI、OpenRouter 或 Grok。两种方式都不是 LivingBot 付费。",
        },
        {
          question: "可以用本地模型吗？",
          answer:
            "可以。把 Bot 指向 Ollama 或 LM Studio 这类本地 OpenAI 兼容服务。每个 Bot 可以使用不同的模型。",
        },
      ],
    },
    openSource: {
      heading: "开源",
      copy: "Apache-2.0。自由运行、修改，按需定制。",
      starOnGithub: "在 GitHub 上点星",
      readTheDocs: "阅读文档",
    },
    cta: {
      heading: "认识你的第一个 Bot",
      copy: "把下一项任务交给 Bot。",
      openSourceValue: "开源",
      selfHostValue: "自托管",
      stats: [
        { value: "stars", label: "GitHub 星标" },
        { value: "license", label: "许可证" },
        { value: "openSource", label: "无席位、无门槛" },
        { value: "selfHost", label: "你的机器" },
      ],
    },
    footer: {
      navLabel: "页脚",
      languagesLabel: "语言",
      links: {
        docs: "文档",
        product: "产品",
        changelog: "更新日志",
        alternatives: "替代方案",
        all: "全部",
        about: "关于",
        support: "支持",
        privacy: "隐私",
        terms: "条款",
        company: "公司",
        blog: "博客",
        iosApp: "iPhone 应用",
        androidApp: "Android 应用",
      },
    },
  },
};

export function getHomeCopy(locale: Locale): HomeCopy {
  return HOME_COPY[locale];
}
