import type { Message, SubmissionRecord } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

/**
 * What a shared-group Bot receives for one turn. Each Bot in a group keeps one
 * persistent native session, so only the sender and words are sent; earlier
 * turns stay in the session and the hard rules come from guest guidance.
 * System notices (member joined, …) are never sent to Bots.
 */
export function sharedGroupTurnMessage(store: WorkbenchStore, submission: SubmissionRecord): string {
  const messageId = submission.groupSubmissionId
    ? `group-input:${submission.groupSubmissionId}`
    : `input:${submission.id}`;
  const current = store.get<Message>("messages", messageId);
  const sender = current?.author?.name ?? "群成员";
  const text = (submission.message || "请处理所附文件。").trim();
  return `发送者：${sender}\n${text}`;
}
