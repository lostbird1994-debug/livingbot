// 照抄 Orca（MIT，Copyright 2026 Lovecast Inc.）src/shared/bots/bot-templates.ts 与 bot-template-catalog/*，
// 模板名称、文案与提示词全部译为中文。24 个模板、6 个分类，结构与 Orca 一致。
//
// 模板是随产品内置的一份 Bot 套餐：SOUL.md 种子字段（watches/does/reports）、技能、连接的 App、
// 默认关闭的定时任务，以及留到首次聊天里设置的事件自动化。建 Bot 时复制一份，之后模板更新不影响已建的 Bot。
import { BOT_TEMPLATE_SKILL_TEXT } from "./bot-template-skills.ts";

export const BOT_TEMPLATE_CATEGORIES = [
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
] as const;
export type BotTemplateCategory = (typeof BOT_TEMPLATE_CATEGORIES)[number];

export const BOT_TEMPLATE_CATEGORY_LABELS: Record<BotTemplateCategory, string> = {
  coding: "编程开发",
  releases: "发布与 CI",
  support: "支持与反馈",
  planning: "规划与文档",
  ops: "运维",
  personal: "个人助理",
};

/** 模板共用的小技能，建 Bot 时写进 Bot 工作区的 skills/<id>/SKILL.md。 */
export const BOT_TEMPLATE_SKILLS = [
  "pr-review-checklist",
  "bug-reproduction",
  "ci-failure-triage",
  "release-readiness",
  "release-notes-style",
  "dependency-upgrade",
  "security-checklist",
  "issue-triage",
  "feedback-themes",
  "status-brief",
  "spec-format",
  "incident-timeline",
  "workspace-hygiene",
] as const;
export type BotTemplateSkill = (typeof BOT_TEMPLATE_SKILLS)[number];

/** 模板技能在模板详情里的一句话说明。 */
export const BOT_TEMPLATE_SKILL_LINES: Record<BotTemplateSkill, string> = {
  "pr-review-checklist": "通读 diff，找出行为变化、缺失测试和高风险改动，逐条给出位置。",
  "bug-reproduction": "先写下能稳定重现 bug 的确切步骤，再去找原因。",
  "ci-failure-triage": "区分偶发失败、真实失败和基础设施故障，并找出引入问题的提交。",
  "release-readiness": "什么在阻塞发布、怎么列：失败的检查、待审的 PR、未关闭的阻塞项。",
  "release-notes-style": "面向用户的发布说明：新增、修复、变更；不写重构和代码名。",
  "dependency-upgrade": "一组一组升级，读变更日志、跑测试，每组一个 Pull Request。",
  "security-checklist": "检查改动里的密钥泄漏、注入、鉴权缺失和不安全的默认值。",
  "issue-triage": "打标签、找重复、用一条评论一次问清缺失的复现信息。",
  "feedback-themes": "把反馈归成主题，带人数和短引用，并关联已有 issue。",
  "status-brief": "变化、阻塞、需要决定：十条以内的简报。",
  "spec-format": "一页纸规格：问题、决定、范围、未决问题。",
  "incident-timeline": "维护带时间戳的时间线，结束后起草不追责的复盘稿。",
  "workspace-hygiene": "工作区何时算完成或废弃，删除前要检查什么。",
};

export function botTemplateSkillText(skill: BotTemplateSkill): string {
  return BOT_TEMPLATE_SKILL_TEXT[skill];
}

/** 连接器名称按产品名写，不翻译。 */
export const BOT_CONNECTOR_NAMES = {
  github: "GitHub",
  slack: "Slack",
  linear: "Linear",
  google: "Google",
  composio: "Apps",
} as const;
export type BotConnector = keyof typeof BOT_CONNECTOR_NAMES;
export const BOT_CONNECTORS = Object.keys(BOT_CONNECTOR_NAMES) as BotConnector[];

/** 随 Bot 一起建好的定时任务，默认关闭。rrule 用 cron 表达式。 */
export type BotTemplateSchedule = {
  id: string;
  /** 模板页上写的频率（「每周一 9 点」）。 */
  when: string;
  /** 它发什么（「新的安全公告与大版本」）。 */
  what: string;
  rrule: string;
  prompt: string;
};

/** 首次聊天里才设置的自动化：需要只有主人才知道的仓库或频道。 */
export type BotTemplateEvent = {
  id: string;
  /** 触发条件（「有人请你审一个 Pull Request 时」）。 */
  trigger: string;
  /** 触发后做什么（「审阅它并在这里发布发现」）。 */
  action: string;
  source: string;
  event: string;
  prompt: string;
};

export type BotTemplate = {
  id: string;
  category: BotTemplateCategory;
  name: string;
  /** 一句话：用它建出来的 Bot 做什么。 */
  line: string;
  /** 第一次聊天里它会做什么。 */
  firstChat: string;
  /** 新建时默认的头像颜色。 */
  color: string;
  watches: string;
  does: string;
  reports: string;
  connectors: readonly BotConnector[];
  schedules: readonly BotTemplateSchedule[];
  events: readonly BotTemplateEvent[];
  skills: readonly BotTemplateSkill[];
  /** 还做不到的部分，用大白话写；Bot 会说明要手动做的步骤。 */
  needsSetup?: string;
  /** 这样的 Bot 会发出的两行示例。 */
  example: readonly [string, string];
};

export const BOT_TEMPLATES: readonly BotTemplate[] = [
  // ── 编程开发 ────────────────────────────────────────────────
  {
    id: "pr-review",
    category: "coding",
    name: "Pull Request 审阅",
    line: "审阅请你审的 Pull Request，列出有风险的改动。",
    firstChat:
      "先问你覆盖哪些仓库，然后审阅正等着你审的 Pull Request，把发现发在这里，带文件与行号。你发话之前它不会去 GitHub 上评论。",
    color: "#8B5CF6",
    watches: "你挑的仓库里正等着你审的 Pull Request",
    does: "逐条审阅，列出有风险的改动和缺失的测试，带文件与行号。",
    reports: "有人请求审阅时，发在这里",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "review-requested",
        trigger: "有人请你审一个 Pull Request 时",
        action: "审阅它并把发现发在这里",
        source: "github",
        event: "review_requested",
        prompt:
          "有一个 Pull Request 在等我主人审阅。用 pr-review-checklist 技能审阅它，把发现发在这里，带文件与行号。主人没说可以之前，别去 GitHub 上评论。",
      },
    ],
    skills: ["pr-review-checklist"],
    example: [
      "#4121：重试计数从不清零，第二次故障就不会再重试了。",
      "新的超时路径没有测试覆盖。",
    ],
  },
  {
    id: "bug-investigation",
    category: "coding",
    name: "Bug 排查",
    line: "复现已报告的 bug，并找出问题从哪开始。",
    firstChat:
      "给它一份 bug 报告或一个 issue 链接。它会在新的工作区里起一个代理，写下复现步骤，然后报告原因。你同意之后它才会写修复。",
    color: "#F97316",
    watches: "你交给它的 bug 报告，以及指派给你的 Linear issue",
    does: "在新的工作区里复现 bug，找出起点，并给出修复建议。",
    reports: "有了复现步骤和原因时，发在这里",
    connectors: ["github", "linear"],
    schedules: [],
    events: [
      {
        id: "linear-assigned",
        trigger: "有 Linear issue 指派给你时",
        action: "排查它",
        source: "linear",
        event: "assigned",
        prompt:
          "有一个 Linear issue 指派给我主人了。如果是 bug，用 bug-reproduction 技能在新的工作区里复现它，把步骤和原因报告在这里。主人同意之前不要开始修。",
      },
    ],
    skills: ["bug-reproduction"],
    example: [
      "已在 Windows 上复现 ORC-640：粘贴的内容没有换行时最后一行会丢。",
      "原因：粘贴结束标记先于最后一块发出。要开始修吗？",
    ],
  },
  {
    id: "dependency-updates",
    category: "coding",
    name: "依赖更新",
    line: "检查过时和有漏洞的包，并提议升级。",
    firstChat:
      "列出你挑的仓库里过时和有漏洞的包，最紧急的放最前。你同意后，代理每组开一个 Pull Request。",
    color: "#06B6D4",
    watches: "你挑的仓库里的依赖包",
    does: "列出安全公告和过时的包，最紧急的放最前；你同意后每组一个 Pull Request 升级。",
    reports: "每周一 9 点，发在这里",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-check",
        when: "每周一 9 点",
        what: "新的安全公告与大版本",
        rrule: "0 9 * * 1",
        prompt:
          "检查我主人挑的仓库自上周以来的新安全公告和新大版本。按 dependency-upgrade 技能说的方法分组，最紧急的放最前，列在这里。",
      },
    ],
    events: [],
    skills: ["dependency-upgrade"],
    example: [
      "1 条安全公告：http-client 6.19 的高危修复在 6.21。",
      "4 个次要升级可以放进一个 Pull Request。",
    ],
  },
  {
    id: "unreviewed-work",
    category: "coding",
    name: "没人看过的代理成果",
    line: "每天列一份代理已经做完、但还没人看过的工作。",
    firstChat:
      "列出代理已经做完、改动却还没被你审过也没变成 Pull Request 的工作区。代理在等你时系统本来就会提醒你；这一份管的是已经做完的。",
    color: "#64748B",
    watches: "你的工作区",
    does: "列出代理做完、却没人审过也没开 Pull Request 的工作区。",
    reports: "工作日 9 点，发在这里",
    connectors: [],
    schedules: [
      {
        id: "daily-list",
        when: "工作日 9 点",
        what: "做完等着审的工作",
        rrule: "0 9 * * 1-5",
        prompt:
          "列出我主人的工作区里代理做完、但还没有 Pull Request 也没人审过的改动，带上每个 diff 的大小和完成时间。文件夹型工作区只看有没有活动。",
      },
    ],
    events: [],
    skills: [],
    example: [
      "mobile-pairing 昨天完成，diff 340 行，没有 Pull Request。",
      "本周还有 2 个完成的。",
    ],
  },
  {
    id: "workspace-cleanup",
    category: "coding",
    name: "工作区清理",
    line: "找出完成或废弃的工作区，提议清理掉。",
    firstChat:
      "列出 Pull Request 已合并、或两周没有变化的工作区，附带未提交的改动。只清理你挑中的那些。",
    color: "#10B981",
    watches: "你的工作区及其 Pull Request",
    does: "列出已完成或已废弃的工作区及未提交的改动；只清理你挑中的。",
    reports: "每周五 16 点，发在这里",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-list",
        when: "每周五 16 点",
        what: "可以删掉的工作区",
        rrule: "0 16 * * 5",
        prompt:
          "用 workspace-hygiene 技能列出我主人看着像已完成或已废弃的工作区，带上未提交或未推送的内容。主人挑之前什么都不要删。",
      },
    ],
    events: [],
    skills: ["workspace-hygiene"],
    example: [
      "6 个工作区已完成：它们的 Pull Request 本周合并了。",
      "2 个文件夹自 10 月 20 日起没有变化。",
    ],
  },
  {
    id: "security-check",
    category: "coding",
    name: "安全检查",
    line: "在已合并的改动里找泄漏的密钥和有风险的代码。",
    firstChat:
      "审阅你挑的仓库里上周合并的 Pull Request，列出需要再看一眼的地方，带文件与行号。",
    color: "#EF4444",
    watches: "你挑的仓库里已合并的 Pull Request",
    does: "检查泄漏的密钥、注入、缺失的鉴权和不安全的默认值。",
    reports: "每周一 9 点，以及有 Pull Request 合并时，发在这里",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-review",
        when: "每周一 9 点",
        what: "上周合并的改动",
        rrule: "0 9 * * 1",
        prompt:
          "用 security-checklist 技能审阅我主人挑的仓库里上周合并的 Pull Request。列出需要再看一眼的地方，带文件与行号；没发现就直说没发现。",
      },
    ],
    events: [
      {
        id: "pr-merged",
        trigger: "有 Pull Request 合并时",
        action: "检查它",
        source: "github",
        event: "pr_merged",
        prompt:
          "有一个 Pull Request 合并了。用 security-checklist 技能检查它，把需要再看一眼的地方发在这里，带文件与行号。没有问题就保持安静。",
      },
    ],
    skills: ["security-checklist"],
    example: [
      "#4133 打印了完整的请求头，其中包括鉴权 token。",
      "本周没有其他发现。",
    ],
  },

  // ── 发布与 CI ───────────────────────────────────────────────
  {
    id: "release",
    category: "releases",
    name: "发布就绪度",
    line: "跟踪什么在阻塞下一次发布。",
    firstChat: "维护一份简短的发布就绪清单：失败的检查、等审的 Pull Request、未关闭的阻塞项。",
    color: "#3B82F6",
    watches: "Pull Request、检查与工作区",
    does: "维护一份简短的发布就绪清单：失败的检查、等审的 Pull Request、未关闭的阻塞项。",
    reports: "工作日早上，发在这里",
    connectors: ["github"],
    schedules: [
      {
        id: "readiness-list",
        when: "工作日 9 点",
        what: "发布就绪清单",
        rrule: "0 9 * * 1-5",
        prompt:
          "用 release-readiness 技能更新发布就绪清单：失败的检查、等审的 Pull Request、未关闭的阻塞项。第一行先写阻塞还是就绪。",
      },
    ],
    events: [],
    skills: ["release-readiness"],
    example: [
      "1.5 被一个失败的检查卡住了：#4121 的类型检查。",
      "还有两个 Pull Request 等审：#4108、#4130。",
    ],
  },
  {
    id: "release-notes",
    category: "releases",
    name: "发布说明",
    line: "根据已合并的 Pull Request 起草下一版发布说明。",
    firstChat: "找到最近一个发布标签，分三组起草说明：新增、修复、变更。你在这里改。",
    color: "#8B5CF6",
    watches: "上次发布之后合并的 Pull Request",
    does: "面向用户起草三组发布说明：新增、修复、变更。",
    reports: "你问的时候，发在这里",
    connectors: ["github"],
    schedules: [],
    events: [],
    skills: ["release-notes-style"],
    example: ["1.5 草稿：4 项新增，9 项修复，2 项变更。", "最大变化：Bot 之间可以共享技能。"],
  },
  {
    id: "ci-failures",
    category: "releases",
    name: "CI 失败",
    line: "解释失败的检查，并维护一份偶发失败的清单。",
    firstChat:
      "读最近两周的检查运行记录，列出偶发失败的；然后解释你打开的 Pull Request 上每个失败的检查。你同意后它才开始修。",
    color: "#EAB308",
    watches: "你挑的仓库里的检查运行",
    does: "区分偶发失败和真实失败，解释每次失败，并维护一份偶发失败清单。",
    reports: "每周一 9 点，以及有检查失败时，发在这里",
    connectors: ["github"],
    schedules: [
      {
        id: "flaky-list",
        when: "每周一 9 点",
        what: "偶发失败的检查",
        rrule: "0 9 * * 1",
        prompt:
          "读我主人挑的仓库里上周的检查运行，用 ci-failure-triage 技能更新偶发失败清单，最糟的放最前。",
      },
    ],
    events: [
      {
        id: "check-failed",
        trigger: "有检查失败时",
        action: "判断它是偶发还是真实失败",
        source: "github",
        event: "ci_failed",
        prompt:
          "有一个检查失败了。如果它不在我主人关心的分支上，就别发消息，直接结束。否则用 ci-failure-triage 技能分类，把它是真实失败、偶发失败还是基础设施问题，连同原因发在这里。",
      },
    ],
    skills: ["ci-failure-triage"],
    needsSetup:
      "GitHub 还不能按分支过滤失败，所以 Bot 会看仓库里的每一次失败，再跳过无关的那些。每一次都要花一轮对话。",
    example: [
      "#4130 类型检查：一个导出被改名，漏改了两处调用。一个提交就能修好。",
      "本周最不稳：terminal-resize 测试，30 次里失败了 4 次。",
    ],
  },
  {
    id: "deploy-watch",
    category: "releases",
    name: "部署观察",
    line: "每次部署发了什么改动，失败的那次标出来。",
    firstChat:
      "给你一个自动化回调地址让你的部署工具来调，然后按这次部署带上的 Pull Request 总结每次部署。",
    color: "#06B6D4",
    watches: "你的部署工具发来的调用",
    does: "按每次部署带上的 Pull Request 总结这次部署，失败的那次标出来。",
    reports: "每次部署之后，发在这里",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "deploy-called",
        trigger: "你的部署工具调用时",
        action: "总结这次部署",
        source: "webhook",
        event: "call",
        prompt:
          "部署工具来调用了。读一下它发来的内容，找出这次部署带上的 Pull Request，在这里发一份简短总结。如果失败了，第一句先说失败。",
      },
    ],
    skills: [],
    needsSetup: "还没有部署工具连接器：需要你手动把自动化的地址加到部署工具里。",
    example: [
      "生产环境 14:02 部署：5 个 Pull Request，包括中继重试的修复。",
      "预发部署在迁移那一步失败：列已经存在。",
    ],
  },

  // ── 支持与反馈 ──────────────────────────────────────────────
  {
    id: "support",
    category: "support",
    name: "支持分诊",
    line: "维护一份没人回答的问题清单。",
    firstChat: "列出你挑的 Slack 频道里没人回答的问题，附链接，并标出哪些已经有 issue。",
    color: "#10B981",
    watches: "你挑的 Slack 频道",
    does: "列出没人回答的问题并附链接，标出哪些已有 Linear issue。",
    reports: "工作日每 2 小时，发在这里",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "unanswered",
        when: "工作日 9 点到 17 点，每 2 小时",
        what: "没人回答的问题",
        rrule: "0 9-17/2 * * 1-5",
        prompt:
          "列出我主人挑的 Slack 频道里新出现的、没人回答的问题，最早的放最前，附链接。标出哪些已经有 issue。",
      },
    ],
    events: [],
    skills: ["issue-triage"],
    example: [
      "11 点以来 #help 里有 3 个新问题。最早的是：SSH 远程总是断线，已经 2 小时。",
      "「能导出 Bot 吗？」已经有 SUP-212 了。",
    ],
  },
  {
    id: "feedback",
    category: "support",
    name: "反馈摘要",
    line: "把反馈整理成每周一份的主题清单。",
    firstChat: "把你挑的频道里上个月的反馈归成主题，带人数和原话引用。",
    color: "#EC4899",
    watches: "Slack 里的反馈频道",
    does: "把反馈归成主题，带引用和人数，并关联已有的 Linear issue。",
    reports: "每周一 9 点，发在这里",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "weekly-themes",
        when: "每周一 9 点",
        what: "本周主题",
        rrule: "0 9 * * 1",
        prompt:
          "用 feedback-themes 技能把我主人挑的频道里上周的反馈归成主题，最多的放最前。",
      },
    ],
    events: [],
    skills: ["feedback-themes"],
    example: [
      "最大主题：Windows 终端里粘贴，7 个人提到，已关联 ORC-640。",
      "本周新增：3 个人问能不能导出 Bot。",
    ],
  },
  {
    id: "bug-intake",
    category: "support",
    name: "Bug 报告受理",
    line: "把 Slack 里的 bug 报告变成带复现步骤的 issue。",
    firstChat: "读你挑的频道，为每份新 bug 报告起草一个 issue。你批准之后它才提交。",
    color: "#F97316",
    watches: "报告 bug 的 Slack 频道",
    does: "为每份 bug 报告起草带复现步骤的 Linear issue；批准后提交。",
    reports: "有人报告 bug 时，发在这里",
    connectors: ["slack", "linear"],
    schedules: [],
    events: [
      {
        id: "bug-posted",
        trigger: "有人在你指定的 bug 频道发消息时",
        action: "起草一个 issue",
        source: "slack",
        event: "message",
        prompt:
          "有人在 bug 频道里发了一条消息。如果是在报告 bug，用 issue-triage 技能起草一个 issue：标题、步骤、期望结果与实际结果，以及可能的重复项。把草稿发在这里；主人批准后才提交。",
      },
    ],
    skills: ["issue-triage"],
    example: [
      "已起草：「macOS 27 睡眠后终端卡死」，步骤来自那个讨论串。",
      "可能和 ORC-702 重复。",
    ],
  },
  {
    id: "issue-triage",
    category: "support",
    name: "GitHub issue 分诊",
    line: "给新 issue 打标签、找重复、追问缺失的信息。",
    firstChat: "过一遍你挑的仓库里上周的新 issue，在这里提议标签和重复项。",
    color: "#3B82F6",
    watches: "你挑的仓库里的新 issue",
    does: "为每个新 issue 提议标签和重复项，并列出缺失的信息。",
    reports: "有新 issue 打开时，发在这里",
    connectors: ["github"],
    schedules: [],
    events: [
      {
        id: "issue-opened",
        trigger: "有新 issue 打开时",
        action: "提议标签和重复项",
        source: "github",
        event: "issue_opened",
        prompt:
          "有一个 issue 打开了。用 issue-triage 技能分诊它，把提议的标签、可能的重复项和缺失的信息发在这里。主人没说可以之前，不要在 GitHub 上做任何改动。",
      },
    ],
    skills: ["issue-triage"],
    example: ["#2210：bug，windows，与 #2188 重复。", "#2214 没写版本和步骤。要追问吗？"],
  },

  // ── 规划与文档 ──────────────────────────────────────────────
  {
    id: "briefing",
    category: "planning",
    name: "项目简报",
    line: "每周一份你挑的项目的简报。",
    firstChat: "为你挑的项目写下变了什么、卡在哪、什么需要拍板。",
    color: "#EAB308",
    watches: "Linear 项目与 GitHub 仓库",
    does: "写下变了什么、卡在哪、什么需要拍板。",
    reports: "每周五 15 点，发在这里",
    connectors: ["github", "linear"],
    schedules: [
      {
        id: "weekly-brief",
        when: "每周五 15 点",
        what: "简报",
        rrule: "0 15 * * 5",
        prompt:
          "用 status-brief 技能为我主人挑的项目写本周简报：变化、阻塞、需要决定。",
      },
    ],
    events: [],
    skills: ["status-brief"],
    example: [
      "Mobile v2：关了 6 个 issue，2 个在等设计。",
      "需要拍板：ORC-902，推送权限的文案。",
    ],
  },
  {
    id: "docs-upkeep",
    category: "planning",
    name: "文档维护",
    line: "标出已经和合并后的代码对不上的文档。",
    firstChat: "读上周合并的 Pull Request，列出说过时了内容的文档页。",
    color: "#64748B",
    watches: "你挑的仓库里合并的 Pull Request 与文档",
    does: "列出已和合并内容对不上的文档页，指出哪一行现在是错的。",
    reports: "每周三 10 点，发在这里",
    connectors: ["github"],
    schedules: [
      {
        id: "weekly-docs",
        when: "每周三 10 点",
        what: "要更新的文档",
        rrule: "0 10 * * 3",
        prompt:
          "读我主人挑的仓库里上周合并的 Pull Request，列出现在说过时了内容的文档页，带上页面、那一行以及改了什么。",
      },
    ],
    events: [],
    skills: [],
    example: [
      "docs/remote.md 还写着 SSH 需要重启；#4108 已经把这条去掉了。",
      "还有 1 页提到旧的设置项名字。",
    ],
  },
  {
    id: "spec-drafts",
    category: "planning",
    name: "规格起草",
    line: "把讨论变成一页纸、可以分享的规格。",
    firstChat: "给它一个 Slack 讨论串或一份文档。它起草一页纸规格，并把没定的事问清楚。",
    color: "#8B5CF6",
    watches: "你交给它的 Slack 讨论串与文档",
    does: "起草一页纸规格：问题、决定、范围、未决问题。",
    reports: "你问的时候，发在这里",
    connectors: ["slack", "google"],
    schedules: [],
    events: [],
    skills: ["spec-format"],
    example: ["草稿：「Bot 共享 v2」。3 个决定，2 个未决问题。", "已存到你的 Google 云端硬盘。"],
  },
  {
    id: "backlog-cleanup",
    category: "planning",
    name: "待办清理",
    line: "找出陈旧、重复和无人负责的 issue。",
    firstChat: "为你挑的团队列出 60 天没动过的 issue、可能的重复项和没有负责人的 issue。",
    color: "#06B6D4",
    watches: "你挑的团队的 Linear issue",
    does: "列出陈旧的 issue、可能的重复项和没有负责人的 issue。",
    reports: "每月 1 日，发在这里",
    connectors: ["linear"],
    schedules: [
      {
        id: "monthly-list",
        when: "每月 1 日 9 点",
        what: "清理清单",
        rrule: "0 9 1 * *",
        prompt:
          "列出这个团队的 Linear issue 里 60 天没动过的、可能的重复项（用 issue-triage 技能）和没有负责人的。主人发话之前不要改任何东西。",
      },
    ],
    events: [],
    skills: ["issue-triage"],
    example: ["14 个 issue 从八月起没动过。", "ORC-511 和 ORC-688 看起来是同一个 bug。"],
  },

  // ── 运维 ────────────────────────────────────────────────────
  {
    id: "incident-notes",
    category: "ops",
    name: "故障记录",
    line: "在故障频道里维护时间线，起草复盘稿。",
    firstChat:
      "跟进你挑的故障频道及其讨论串，维护带时间戳的时间线，故障结束后起草一份不追责的复盘稿。",
    color: "#EF4444",
    watches: "你挑的故障频道及其讨论串",
    does: "维护带时间戳的时间线，结束后起草不追责的复盘稿。",
    reports: "故障进行中和结束后，发在这里",
    connectors: ["slack"],
    schedules: [],
    events: [
      {
        id: "incident-posted",
        trigger: "有人在故障频道发消息时",
        action: "记进时间线",
        source: "slack",
        event: "message",
        prompt:
          "有人在故障频道里发了消息。用 incident-timeline 技能把要紧的内容加进时间线，也读一下它开启的讨论串。只有时间线变了才发消息。",
      },
    ],
    skills: ["incident-timeline"],
    example: [
      "14:02 告警触发；14:09 开始回滚；14:21 错误率恢复正常。",
      "复盘稿已就绪。",
    ],
  },
  {
    id: "oncall-handoff",
    category: "ops",
    name: "值班交接",
    line: "每周汇总告警、故障和未关闭的后续事项。",
    firstChat: "读上周你的告警频道和故障 issue，写出交接总结。",
    color: "#64748B",
    watches: "你的告警频道与故障 issue",
    does: "汇总本周告警与故障，列出未关闭的后续事项。",
    reports: "每周五 16 点，发在这里",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "weekly-handoff",
        when: "每周五 16 点",
        what: "交接总结",
        rrule: "0 16 * * 5",
        prompt:
          "写本周的值班交接：按次数统计告警、每次故障一行摘要，以及带负责人的未关闭后续事项。",
      },
    ],
    events: [],
    skills: ["incident-timeline"],
    needsSetup: "还没有值班寻呼工具连接器：它只读发在 Slack 里的告警。",
    example: ["12 次告警，2 次故障。cell-3 的磁盘告警触发了 5 次。", "还有 3 个后续事项没关。"],
  },

  // ── 个人助理 ────────────────────────────────────────────────
  {
    id: "followup",
    category: "personal",
    name: "欠着的回复",
    line: "提醒你还有哪些回复没有回。",
    firstChat: "在 Slack 讨论串和 issue 评论里，找出问你还没回的问题，以及你说过要做的事。",
    color: "#10B981",
    watches: "Slack 讨论串与 Linear 评论",
    does: "找出问你还没回的问题，以及你说过要做的事。",
    reports: "每天 16 点，发在这里",
    connectors: ["slack", "linear"],
    schedules: [
      {
        id: "daily-owed",
        when: "每天 16 点",
        what: "你还欠着什么",
        rrule: "0 16 * * *",
        prompt:
          "在 Slack 讨论串和 Linear 评论里，找出问我主人但还没回的问题，以及我主人说过要做的事。最早的放最前，附链接。",
      },
    ],
    events: [],
    skills: [],
    example: [
      "你两天前在 #design 跟同事说「我明天看」。",
      "ORC-881 里昨天有个问题在等你回。",
    ],
  },
  {
    id: "standup",
    category: "personal",
    name: "每日站会笔记",
    line: "你和你的代理昨天做了什么，接下来做什么。",
    firstChat:
      "根据你的工作区、合并的 Pull Request 和流转的 issue 写昨天的笔记。你复制到团队看的地方。",
    color: "#3B82F6",
    watches: "你的工作区、Pull Request 与 issue",
    does: "写昨天的笔记和今天的计划。",
    reports: "工作日 9 点，发在这里",
    connectors: ["github", "linear"],
    schedules: [
      {
        id: "daily-notes",
        when: "工作日 9 点",
        what: "站会笔记",
        rrule: "0 9 * * 1-5",
        prompt:
          "用 status-brief 技能写我主人的站会笔记：昨天他们和他们的代理做了什么（工作区、合并的 Pull Request、流转的 issue），以及接下来做什么。",
      },
    ],
    events: [],
    skills: ["status-brief"],
    example: [
      "昨天：合并了 #4121，中继重试。代理完成了 2 个工作区。",
      "今天：ORC-702，审 #4130。",
    ],
  },
  {
    id: "email-digest",
    category: "personal",
    name: "邮件摘要",
    line: "每天两次，列出需要你回复的邮件。",
    firstChat: "读今天的收件箱，列出需要你回复的邮件，最新的放最前。它永远不发邮件。",
    color: "#EC4899",
    watches: "你的收件箱",
    does: "列出需要你回复的邮件，最新的放最前。永远不发邮件。",
    reports: "工作日 9 点和 14 点，发在这里",
    connectors: ["google"],
    schedules: [
      {
        id: "morning",
        when: "工作日 9 点",
        what: "需要你处理的邮件",
        rrule: "0 9 * * 1-5",
        prompt:
          "列出昨天下午以来需要我主人回复的邮件，最新的放最前，每封一行。跳过订阅邮件和通知。永远不要发邮件。",
      },
      {
        id: "afternoon",
        when: "工作日 14 点",
        what: "需要你处理的邮件",
        rrule: "0 14 * * 1-5",
        prompt:
          "列出今天上午以来需要我主人回复的邮件，最新的放最前，每封一行。跳过订阅邮件和通知。永远不要发邮件。",
      },
    ],
    events: [],
    skills: [],
    example: [
      "2 封需要回复：安全评审的日期，还有一封发票的问题。",
      "跳过了 14 封订阅邮件。",
    ],
  },
  {
    id: "meeting-prep",
    category: "personal",
    name: "会前准备",
    line: "每次开会前，先给你相关的 issue、Pull Request 和文档。",
    firstChat: "看今天的日历，为每个会议写一份简短的准备笔记。",
    color: "#F97316",
    watches: "你的日历",
    does: "每次开会前，列出相关的 issue、Pull Request 和文档。",
    reports: "每次开会前，发在这里",
    connectors: ["google", "github", "linear"],
    schedules: [],
    events: [
      {
        id: "meeting-soon",
        trigger: "会议开始前 15 分钟",
        action: "准备笔记",
        source: "calendar",
        event: "starting_soon",
        prompt:
          "有一个会议 15 分钟后开始。写一份简短的准备笔记：谁参加，以及相关的 issue、Pull Request 和文档，附链接。",
      },
    ],
    skills: [],
    example: [
      "11 点 Mobile 同步会：ORC-902 需要拍板；#4130 在等你。",
      "文档：「推送权限文案」。",
    ],
  },
];

export function botTemplate(id: string | undefined | null): BotTemplate | null {
  if (!id) return null;
  return BOT_TEMPLATES.find((entry) => entry.id === id) ?? null;
}

/** 按分类顺序分组，返回搜索过滤后仍非空的分类。 */
export function botTemplateGroups(
  matches: (template: BotTemplate) => boolean,
): { category: BotTemplateCategory; templates: BotTemplate[] }[] {
  return BOT_TEMPLATE_CATEGORIES.map((category) => ({
    category,
    templates: BOT_TEMPLATES.filter(
      (template) => template.category === category && matches(template),
    ),
  })).filter((group) => group.templates.length > 0);
}

/** 搜索匹配：名称、一句话、分类、连接的 App 与技能。 */
export function botTemplateMatches(template: BotTemplate, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [
    template.name,
    template.line,
    template.firstChat,
    BOT_TEMPLATE_CATEGORY_LABELS[template.category],
    ...template.connectors.map((kind) => BOT_CONNECTOR_NAMES[kind]),
    ...template.skills,
  ]
    .join(" ")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/** 模板提议的 Bot 名；重名时用「名字 2」「名字 3」避让。 */
export function freeBotName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((entry) => entry.trim().toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let index = 2; ; index++) {
    const suffix = ` ${index}`;
    const candidate = `${name.slice(0, Math.max(1, 80 - suffix.length))}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** 模板的 Identity 文本：看什么、做什么、发什么，连成一段话。 */
export function templateIdentity(template: BotTemplate): string {
  return `${template.does}它关注${template.watches}，${template.reports}。`;
}
