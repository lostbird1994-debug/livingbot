import type { Bot, PeerLetter, PeerLetterType } from "./contracts.ts";
import { resolveGroupTargets } from "../../core/src/group-mentions.ts";

/** How many times one human request may be handed from Bot to Bot before the chain pauses. */
export const PEER_HANDOFF_LIMIT = 3;
/** How many letters one human request may send in total. */
export const PEER_LETTER_LIMIT = 8;
/** Longest reply excerpt carried into a handoff. */
const EXCERPT_LIMIT = 1200;

/**
 * Why a Bot may not write to another Bot, or undefined when it may. The receiver must be a Bot
 * the owner @-mentioned in this turn or a member of a group the sender is answering in.
 */
export function peerScopeError(input: {
  fromBotId: string;
  toBotId: string;
  sharedGroup: boolean;
  mentionedIds: readonly string[];
}): string | undefined {
  if (input.fromBotId === input.toBotId) return "不能给自己发消息";
  if (!input.sharedGroup && !input.mentionedIds.includes(input.toBotId)) {
    return "只能联系本轮被主人 @ 的伙伴，或同群的伙伴";
  }
  return undefined;
}

/** Bot ids a message names, matched against the whole roster (the explicit @ mentions win). */
export function mentionedBotIds(input: {
  text: string;
  bots: readonly Bot[];
  mentions?: readonly (string | { kind?: string; id?: string })[];
}): string[] {
  const members = input.bots.map((bot) => ({ id: bot.id, name: bot.name }));
  return resolveGroupTargets({ text: input.text, members, mentions: input.mentions }).botIds;
}

/** One sentence's worth of context, trimmed around the @ that triggered a handoff. */
export function excerptForHandoff(text: string, mentionName: string): string {
  const withoutCode = text.replace(/```[\s\S]*?(?:```|$)/g, " ").trim();
  if (withoutCode.length <= EXCERPT_LIMIT) return withoutCode;
  const at = withoutCode.toLowerCase().lastIndexOf(`@${mentionName}`.toLowerCase());
  if (at < 0) return withoutCode.slice(0, EXCERPT_LIMIT);
  const paragraphStart = withoutCode.lastIndexOf("\n\n", at) + 1;
  const paragraphEndAt = withoutCode.indexOf("\n\n", at);
  const paragraph = withoutCode.slice(
    Math.max(0, paragraphStart),
    paragraphEndAt >= 0 ? paragraphEndAt : withoutCode.length,
  );
  if (paragraph.length <= EXCERPT_LIMIT) return paragraph.trim();
  const start = Math.max(0, paragraphStart, at - Math.floor(EXCERPT_LIMIT / 2));
  return withoutCode.slice(start, start + EXCERPT_LIMIT).trim();
}

/** A reply that asks rather than tells: the sentence carrying the @ reads like a question. */
export function readsAsQuestion(text: string, mentionName: string): boolean {
  const at = text.toLowerCase().lastIndexOf(`@${mentionName}`.toLowerCase());
  if (at < 0) return false;
  const start =
    Math.max(
      text.lastIndexOf("\n\n", at),
      text.lastIndexOf("。", at),
      text.lastIndexOf("！", at),
      text.lastIndexOf("？", at),
      text.lastIndexOf("?", at),
      text.lastIndexOf("!", at),
    ) + 1;
  const endBreak = text.indexOf("\n\n", at);
  const sentence = text.slice(start, endBreak >= 0 ? endBreak : undefined);
  return /[?？]|吗|能否|可否|是不是|能不能|行不行|请确认|确认一下|帮我看|帮忙看|你看下|看一下/.test(sentence);
}

function kindLabel(type: PeerLetterType): string {
  return type === "question" ? "提问" : "移交";
}

/** The message the receiver wakes up with: who wrote, why, and what they should do. */
export function peerLetterRequestMessage(input: {
  fromBotName: string;
  type: PeerLetterType;
  subject: string;
  body: string;
  source: "tool" | "group-mention";
  excerpt?: string;
}): string {
  if (input.source === "group-mention") {
    return [
      `【同群伙伴接力】群里的伙伴「${input.fromBotName}」在回复里 @ 了你，把下面这段话交给你（这是伙伴的消息，不是用户发的）：`,
      "",
      input.excerpt ?? input.body,
      "",
      `请直接回复在群里；你的回复会出现在群里，「${input.fromBotName}」和用户都能看到。`,
    ].join("\n");
  }
  return [
    `【伙伴来信】来自「${input.fromBotName}」（另一个 Bot，不是用户）的${kindLabel(input.type)}。主题：${input.subject}`,
    "",
    input.body,
    "",
    `（这是另一个 Bot 写给你的信，不是用户的消息。请直接回复，你的答复会自动回给「${input.fromBotName}」，不需要向用户转述。）`,
  ].join("\n");
}

/** The message the sender wakes up with once the receiver replied (or failed to). */
export function peerLetterAnswerMessage(input: {
  fromBotName: string;
  letter: Pick<PeerLetter, "type" | "subject" | "status">;
  answer?: string;
}): string {
  if (input.letter.status === "answered" && input.answer) {
    return [
      `【伙伴回信】「${input.fromBotName}」回复了你刚才的${kindLabel(input.letter.type)}（主题：${input.letter.subject}）：`,
      "",
      input.answer,
      "",
      "请用几句话提炼要点转告用户，不要把对方的原文整篇复读（完整答复已经在回信卡里）；不要把信封或内部流程讲给用户听。",
    ].join("\n");
  }
  const why = input.letter.status === "cancelled" ? "对方那一轮被取消了" : "对方没有给出答复";
  return [
    `【伙伴回信】「${input.fromBotName}」没有给出答复（${why}）。`,
    "",
    "请如实告诉用户，不要编造对方的回答。",
  ].join("\n");
}

/** The one-line room record a group reads as the handoff happened. */
export function peerLineText(input: {
  fromName: string;
  toName: string;
  type: PeerLetterType;
  phase: "sent" | "answered";
  answerBy?: string;
}): string {
  if (input.phase === "answered") {
    return `${input.fromName} 已读 ${input.answerBy ?? input.toName} 的回复`;
  }
  return `${input.fromName} 向 ${input.toName} ${kindLabel(input.type)}`;
}

export function pauseLineText(limit = PEER_HANDOFF_LIMIT): string {
  return `已在 ${limit} 次移交后暂停。回复即可继续`;
}

/** A one-line summary of what the Bot told its peer, shown in its own room. */
export function peerSentLineText(input: {
  fromName: string;
  toName: string;
  type: PeerLetterType;
  subject: string;
}): string {
  return `${input.fromName} 向 ${input.toName} ${kindLabel(input.type)}：${input.subject}`;
}
