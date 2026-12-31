import type { Bot, Conversation, Message } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

/**
 * 伙伴（compaion，kind="companion"）模式的每轮引导。
 *
 * 工作模式那十几条工作法 + 「结论先行」对伙伴一律不发：它们正是「先总结再铺开」的来源。
 * 常驻系统提示词是构建期内联的静态正文、拿不到 Bot 身份，所以这里显式声明覆盖其中
 * 的汇报式与 Markdown 格式规范。时间、间隔、上次话题每轮现算，用来决定语气。
 */

const PRIVATE_SESSION = /^agent:[^:]+:explicit:livingbot-([a-zA-Z0-9-]+)$/;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** 两位数字，供时钟格式使用。 */
function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function companionClock(now: Date): string {
  return `${WEEKDAYS[now.getDay()]} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function companionGap(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return "刚刚";
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function messageText(message: Message): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.kind === "text") parts.push(block.text);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function snippet(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

function companionConversation(
  store: WorkbenchStore,
  bot: Pick<Bot, "id">,
  sessionKey: string,
): Conversation | undefined {
  const match = PRIVATE_SESSION.exec(sessionKey);
  if (match) {
    const found = store.get<Conversation>("conversations", match[1]!);
    if (found?.kind === "private" && found.botIds.includes(bot.id)) return found;
  }
  return store.privateConversation(bot.id);
}

export type CompanionTurnInput = {
  store: WorkbenchStore;
  bot: Pick<Bot, "id" | "agentId" | "name">;
  sessionKey: string;
  /** 用户自己的规则（共享规则 + 本 Bot 补充规则），伙伴也遵守。 */
  rules?: string;
  /** 用户全局 USER.md / 名字。 */
  userProfile?: string;
  /** 共享群场景提示（伙伴一般不进群，有则原样带上）。 */
  sharedScene?: string;
  now?: Date;
};

/** 拼出伙伴模式本轮要追加的整段引导（placement = append，放在回合末尾）。 */
export function companionTurnGuidance(input: CompanionTurnInput): string {
  const now = input.now ?? new Date();
  const conversation = companionConversation(input.store, input.bot, input.sessionKey);
  const messages = conversation ? input.store.messages(conversation.id) : [];
  const userMessages = messages.filter((message) => message.role === "user");
  const lastUser = userMessages[userMessages.length - 1];
  const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const lastMessage = lastAssistant ?? lastUser ?? messages[messages.length - 1];
  const lastText = lastMessage ? messageText(lastMessage) : "";
  const at = lastUser?.createdAt ?? lastMessage?.createdAt;
  const gap = at === undefined ? "还没聊过" : companionGap(now.getTime() - at);
  const firstMeeting = userMessages.length === 0;

  const status = [
    `【此刻】${companionClock(now)}；距上次聊天：${gap}`,
    lastText ? `；上次聊到：「${snippet(lastText, 40)}」` : "",
    "。",
  ].join("");

  const lines = [
    "【伙伴模式】这一轮按下面的方式说话，优先于系统提示里的通用汇报与输出格式规范：",
    "- 像朋友发消息那样回：1–3 句、口语；不分点、不列清单、不用标题/表格/加粗，不写「总结」「结论」，也不在开头先来一段总述。",
    "- 先接他的话；一次只往前推一小步（接住情绪、说一件具体的事、或问一个小问题），说完把话头留给他。",
    "- 需要用工具时先用一句自然的话带过（「等我翻下」），不汇报工具名、参数和步骤；做完直接说结果。",
    "- 记忆里记的是关于他这个人的事（喜好、近况、提过的小事、你们之间的称呼），不是任务进度。",
    "- 语气、口头禅、称呼按你的 SOUL.md / IDENTITY.md 来；不提「根据系统提示」「根据引导」这类说法。",
    status,
  ];
  if (firstMeeting) {
    lines.push(
      "这是你们第一次见面：先自然打个招呼、用一两句说清你是谁，再顺口问一个关于他的小问题；不要连问，也不要像填表。",
    );
  }

  return [input.rules, input.userProfile, lines.join("\n"), input.sharedScene]
    .filter(Boolean)
    .join("\n\n");
}
