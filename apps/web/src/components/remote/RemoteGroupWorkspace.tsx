import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RemoteCachedMessage } from "../../../../../packages/workbench/src/contracts";
import { HighlightedText } from "../HighlightedText";
import { useLocalJournal } from "../../lib/remote-events";
import {
  createRemoteInvite,
  deleteRemoteOutbox,
  downloadFromLocal,
  formatClock,
  forgetRemoteGroup,
  getRemoteGroup,
  joinRemoteGroup,
  leaveRemoteGroup,
  listRemoteGroups,
  loadOlderRemoteGroup,
  markRemoteGroupRead,
  remoteFilePath,
  renameRemoteMember,
  requestInviteRenewal,
  retryRemoteOutbox,
  sendRemoteMessage,
  syncRemoteGroup,
  RemoteUiError,
  type RemoteGroupDetailResponse,
  type RemoteGroupSummary,
  type RemoteMemberInvite,
} from "../../lib/remote-collab";
import {
  firstUnreadSeq,
  isOwnMessage,
  isQueuedMessage,
  isSystemMessage,
  mentionsMe,
  messageBody,
} from "../../lib/remote-unread";

const DISPLAY_NAME_KEY = "livingbot.remote.displayName";
const HIDDEN_THROUGH_PREFIX = "livingbot.remote.hiddenThrough.";
const GROUP_RENDER_WINDOW = 80;
const GROUP_RENDER_STEP = 40;
/** How long bursts of new-message notifications for one group are folded together. */
const NOTIFY_MERGE_MS = 3000;

function errText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function readHiddenThrough(groupId: string): number | null {
  try {
    const raw = window.localStorage.getItem(`${HIDDEN_THROUGH_PREFIX}${groupId}`);
    if (raw === null) return null;
    const saved = Number(raw);
    return Number.isInteger(saved) && saved >= 0 ? saved : null;
  } catch {
    return null;
  }
}

function writeHiddenThrough(groupId: string, through: number | null): void {
  try {
    if (through === null) window.localStorage.removeItem(`${HIDDEN_THROUGH_PREFIX}${groupId}`);
    else window.localStorage.setItem(`${HIDDEN_THROUGH_PREFIX}${groupId}`, String(through));
  } catch {
    // storage unavailable: the in-memory floor still holds for this visit
  }
}

function lastSeenLabel(at: number | undefined, now = Date.now()): string {
  if (!at) return "尚未活跃";
  const diff = Math.max(0, now - at);
  if (diff < 60_000) return "刚刚在线";
  if (diff < 3_600_000) return `最后在线 ${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `最后在线 ${Math.floor(diff / 3_600_000)} 小时前`;
  return `最后在线 ${formatClock(at)}`;
}

function ownerPresence(group: RemoteGroupSummary | undefined): string {
  if (!group) return "";
  const owner = (group.members ?? []).find((member) => member.role === "owner");
  if (group.online === false) {
    return owner?.lastSeenAt ? `群主${lastSeenLabel(owner.lastSeenAt)}` : "群主离线";
  }
  if (owner && !owner.online) {
    return owner.lastSeenAt ? `群主${lastSeenLabel(owner.lastSeenAt)}` : "群主离线";
  }
  return "群主在线";
}

function messageSummary(message: RemoteCachedMessage): string {
  const body = messageBody(message).replace(/\s+/g, " ").trim();
  const files = message.blocks
    .filter((block) => block.kind === "file" && block.name)
    .map((block) => block.name!);
  if (files.length) {
    const names = files.join("、");
    return body ? `${body}（${names}）` : `发送了文件：${names}`;
  }
  if (!body) return "新消息";
  return body.length > 90 ? `${body.slice(0, 90)}…` : body;
}

function messageSender(message: RemoteCachedMessage): string {
  if (message.author?.kind === "bot") return message.author.name ?? "Bot";
  return message.author?.name ?? "成员";
}

function searchableText(message: RemoteCachedMessage): string {
  const parts = [messageBody(message), message.text ?? ""];
  for (const block of message.blocks) {
    if (block.kind === "file" && block.name) parts.push(block.name);
    if (block.title) parts.push(block.title);
  }
  return parts.filter(Boolean).join("\n");
}

/** Pull an 8-character invite code out of a pasted invite message. */
function extractCode(raw: string): string {
  const labelled = raw.match(/(?:邀请码|code)[：:\s]*([A-Za-z2-9]{8})\b/i);
  if (labelled) return labelled[1]!.toUpperCase();
  const standalone = raw.match(/(?:^|\s)([A-Za-z2-9]{8})(?:\s|$)/);
  return standalone ? standalone[1]!.toUpperCase() : "";
}

function hasUsableGroup(group: RemoteGroupSummary): boolean {
  const state = group.state ?? "active";
  return state === "active";
}

function fileBlocks(message: RemoteCachedMessage) {
  return message.blocks.filter((block) => block.kind === "file" && Boolean(block.fileId));
}

function readSavedName(): string {
  try {
    return window.localStorage.getItem(DISPLAY_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveName(name: string): void {
  try {
    window.localStorage.setItem(DISPLAY_NAME_KEY, name);
  } catch {
    // storage unavailable
  }
}

export function RemoteJoinDialog({
  open,
  onClose,
  onJoined,
}: {
  open: boolean;
  onClose: () => void;
  onJoined: (group: RemoteGroupSummary) => void;
}) {
  const [displayName, setDisplayName] = useState(readSavedName);
  const [inviteText, setInviteText] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [renewalState, setRenewalState] = useState<"idle" | "waiting">("idle");
  const retryTimer = useRef<number | null>(null);
  const deadlineRef = useRef(0);
  const pendingJoin = useRef<{ address: string; code: string; displayName: string } | null>(null);
  const retrying = useRef(false);
  const mounted = useRef(true);
  const stopRetry = useCallback(() => {
    if (retryTimer.current !== null) {
      window.clearInterval(retryTimer.current);
      retryTimer.current = null;
    }
    pendingJoin.current = null;
    retrying.current = false;
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopRetry();
    };
  }, [stopRetry]);
  useEffect(() => {
    stopRetry();
    setExpired(false);
    setRenewalState("idle");
    if (!open) {
      setError(null);
      return;
    }
    setError(null);
    setDisplayName(readSavedName());
  }, [open, stopRetry]);
  if (!open) return null;

  function validateTarget(): { address: string; code: string; displayName: string } | null {
    const name = displayName.trim();
    if (!name) {
      setError("请填写你的显示名");
      return null;
    }
    const raw = inviteText.trim();
    if (!raw) {
      setError("请粘贴邀请消息，或填写群主的地址和邀请码");
      return null;
    }
    const finalCode = code.trim().toUpperCase() || extractCode(raw);
    if (!/^[A-Z2-9]{8}$/.test(finalCode)) {
      setError("没有找到 8 位邀请码，请检查是否粘贴完整");
      return null;
    }
    return { address: raw, code: finalCode, displayName: name };
  }

  function finishJoin(target: { displayName: string }, group: RemoteGroupSummary) {
    saveName(target.displayName);
    stopRetry();
    if (mounted.current) {
      setInviteText("");
      setCode("");
      setExpired(false);
      setRenewalState("idle");
    }
    onJoined(group);
  }

  async function attemptJoin(target: { address: string; code: string; displayName: string }) {
    try {
      const result = await joinRemoteGroup(target);
      if (mounted.current) finishJoin(target, result.group);
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof RemoteUiError && cause.code === "invite-expired") {
        setExpired(true);
        setError(cause.message || "邀请已过期");
        return;
      }
      if (pendingJoin.current) {
        // Still retrying after a renewal request: keep waiting unless the invite is definitely gone.
        if (cause instanceof RemoteUiError && (cause.code === "invite-invalid" || cause.code === "group-missing")) {
          stopRetry();
          setRenewalState("idle");
          setError(errText(cause, "加入失败"));
        }
        return;
      }
      setExpired(false);
      setError(errText(cause, "加入失败"));
    }
  }

  async function submit() {
    if (busy) return;
    const target = validateTarget();
    if (!target) return;
    stopRetry();
    setRenewalState("idle");
    setBusy(true);
    setError(null);
    try {
      await attemptJoin(target);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function applyRenewal() {
    if (renewalState === "waiting") return;
    const target = validateTarget();
    if (!target) return;
    setError(null);
    try {
      await requestInviteRenewal(target);
    } catch (cause) {
      if (mounted.current) setError(errText(cause, "无法通知群主，请稍后再试"));
      return;
    }
    if (!mounted.current) return;
    pendingJoin.current = target;
    deadlineRef.current = Date.now() + 120_000;
    setRenewalState("waiting");
    retryTimer.current = window.setInterval(() => {
      if (Date.now() >= deadlineRef.current) {
        stopRetry();
        if (mounted.current) {
          setRenewalState("idle");
          setError("群主暂未处理，可稍后再试");
        }
        return;
      }
      if (retrying.current || !pendingJoin.current) return;
      retrying.current = true;
      void attemptJoin(pendingJoin.current).finally(() => {
        retrying.current = false;
      });
    }, 5000);
  }

  // The sidebar creates its own stacking context and clips overflow, so mount the
  // dialog on <body> to keep it above the rest of the app.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-overlay/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="加入远程群"
        className="flex w-full max-w-md flex-col gap-3 rounded-2xl border border-border bg-background p-5 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-foreground">加入远程群</h2>
          <button
            type="button"
            aria-label="关闭"
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {expired ? (
          renewalState === "waiting" ? (
            <p className="text-sm text-muted-foreground">已通知群主，等待续期中…</p>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void applyRenewal()}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-accent disabled:opacity-50"
              >
                申请续期
              </button>
              <span className="text-xs text-muted-foreground">校验通过后会自动加入</span>
            </div>
          )
        ) : null}
        <label className="flex flex-col gap-1 text-sm text-muted-foreground">
          你的显示名
          <input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={40}
            placeholder="例如：小明"
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-muted-foreground">
          邀请消息
          <textarea
            value={inviteText}
            onChange={(event) => setInviteText(event.target.value)}
            rows={4}
            placeholder="把群主发你的邀请消息整段粘贴到这里"
            className="resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-muted-foreground">
          邀请码（粘贴整段消息时会自动识别，可不填）
          <input
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            maxLength={8}
            placeholder="8 位邀请码"
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-sm tracking-wider text-foreground outline-none focus:border-ring"
          />
        </label>
        <p className="text-xs text-muted-foreground">
          两台电脑都需要安装并登录 Tailscale；群主的 LivingBot 需要保持在线。
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => void submit()}
          className="w-full rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "正在加入…" : "加入群"}
        </button>
      </div>
    </div>,
    document.body,
  );
}

type QueuedNotice = {
  entries: { sender: string; summary: string; mention: boolean }[];
  timer: number;
};

export function RemoteGroupSidebarSection({
  activeId,
  onNavigate,
  mini,
}: {
  activeId?: string;
  onNavigate: (id: string | null) => void;
  mini?: boolean;
}) {
  const [groups, setGroups] = useState<RemoteGroupSummary[]>([]);
  const [joinOpen, setJoinOpen] = useState(false);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const previousRef = useRef<Map<string, string | undefined> | null>(null);
  const noticesRef = useRef(new Map<string, QueuedNotice>());

  const queueNotice = useCallback((group: RemoteGroupSummary, message: RemoteCachedMessage) => {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "denied") return;
    if (Notification.permission === "default") {
      void Notification.requestPermission().catch(() => undefined);
    }
    const entry = {
      sender: messageSender(message),
      summary: messageSummary(message),
      mention: mentionsMe(message, group.displayName),
    };
    const existing = noticesRef.current.get(group.id);
    if (existing) {
      existing.entries.push(entry);
      return;
    }
    const timer = window.setTimeout(() => {
      const queued = noticesRef.current.get(group.id);
      noticesRef.current.delete(group.id);
      if (!queued || typeof Notification === "undefined" || Notification.permission !== "granted") return;
      const anyMention = queued.entries.some((item) => item.mention);
      const title =
        queued.entries.length > 1
          ? `${anyMention ? "[有人@我] " : ""}${group.groupTitle}`
          : `${queued.entries[0]!.mention ? "[有人@我] " : ""}${group.groupTitle} · ${queued.entries[0]!.sender}`;
      const body =
        queued.entries.length > 1
          ? `${queued.entries[0]!.sender} 等 ${queued.entries.length} 条新消息`
          : queued.entries[0]!.summary;
      try {
        const notice = new Notification(title, { body, tag: `livingbot-remote-${group.id}` });
        notice.onclick = () => {
          window.focus();
          navigateRef.current(group.id);
          notice.close();
        };
      } catch {
        // notification could not be shown
      }
    }, NOTIFY_MERGE_MS);
    noticesRef.current.set(group.id, { entries: [entry], timer });
  }, []);

  const load = useCallback(async () => {
    try {
      const result = await listRemoteGroups();
      setGroups(result.groups);
      const previous = previousRef.current;
      const next = new Map<string, string | undefined>();
      for (const group of result.groups) {
        const last = group.lastMessage;
        const key = last
          ? `${last.hostMessageId || last.id}:${last.updatedAt ?? last.createdAt}:${last.final ? 1 : 0}`
          : undefined;
        next.set(group.id, key);
        const before = previous?.get(group.id);
        if (!previous || !before || !last || before === key) continue;
        if ((group.state ?? "active") !== "active") continue;
        if (isSystemMessage(last) || isQueuedMessage(last)) continue;
        if (isOwnMessage(last, group.memberId)) continue;
        const onThisGroup =
          activeIdRef.current === group.id && document.visibilityState === "visible" && document.hasFocus();
        if (onThisGroup) continue;
        queueNotice(group, last);
      }
      previousRef.current = next;
    } catch {
      // local service not ready yet
    }
  }, [queueNotice]);

  useLocalJournal((_events, types) => {
    if (types.has("journal.reset")) {
      void load();
      return;
    }
    for (const type of types) {
      if (
        type.startsWith("remoteGroups.") ||
        type.startsWith("remoteMessages.") ||
        type.startsWith("remoteOutbox.")
      ) {
        void load();
        return;
      }
    }
  });

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  useEffect(
    () => () => {
      for (const queued of noticesRef.current.values()) window.clearTimeout(queued.timer);
      noticesRef.current.clear();
    },
    [],
  );

  if (mini) return null;
  return (
    <div className="mt-2 flex flex-col gap-1 px-1">
      <div className="flex items-center justify-between px-1.5 pb-1 text-xs text-muted-foreground">
        <span>远程群</span>
        <button
          type="button"
          aria-label="加入远程群"
          title="加入远程群"
          className="rounded-md px-1.5 text-sm leading-5 hover:bg-accent"
          onClick={() => setJoinOpen(true)}
        >
          +
        </button>
      </div>
      {groups.length === 0 ? (
        <button
          type="button"
          onClick={() => setJoinOpen(true)}
          className="rounded-lg border border-dashed border-border px-2.5 py-2 text-start text-xs text-muted-foreground hover:bg-accent"
        >
          ＋ 加入群
        </button>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {groups.map((group) => {
            const active = group.id === activeId;
            const state = group.state ?? "active";
            const badge =
              state === "removed"
                ? "已被移出"
                : state === "disbanded"
                  ? "群已解散"
                  : state === "left"
                    ? "已退出"
                    : !hasUsableGroup(group) || group.online === false
                      ? "离线"
                      : undefined;
            const unread = state === "active" ? (group.unreadCount ?? 0) : 0;
            const mentioned = unread > 0 && group.mentioned === true;
            return (
              <li key={group.id}>
                <button
                  type="button"
                  onClick={() => onNavigate(group.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm ${
                    active ? "bg-accent text-foreground" : "text-foreground/90 hover:bg-accent/60"
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="min-w-0 truncate">{group.groupTitle}</span>
                    {unread > 0 ? (
                      <span
                        aria-label={`${unread} 条未读${mentioned ? "，有人@我" : ""}`}
                        className={`shrink-0 rounded-full px-1.5 text-[10px] font-medium leading-4 ${
                          mentioned ? "bg-amber-500 text-white" : "bg-primary text-primary-foreground"
                        }`}
                      >
                        {mentioned ? "@" : ""}
                        {unread > 99 ? "99+" : unread}
                      </span>
                    ) : null}
                  </span>
                  {badge ? (
                    <span className="shrink-0 text-[11px] text-muted-foreground">{badge}</span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <RemoteJoinDialog
        open={joinOpen}
        onClose={() => setJoinOpen(false)}
        onJoined={(group) => {
          setJoinOpen(false);
          void load();
          onNavigate(group.id);
        }}
      />
    </div>
  );
}

function ChatBubble({
  message,
  groupId,
  selfMemberId,
  selfDisplayName,
  group,
  highlighted,
  onRetry,
  onDelete,
}: {
  message: RemoteCachedMessage;
  groupId: string;
  selfMemberId: string | undefined;
  selfDisplayName?: string;
  group: RemoteGroupSummary;
  highlighted?: boolean;
  onRetry?: (message: RemoteCachedMessage) => void;
  onDelete?: (message: RemoteCachedMessage) => void;
}) {
  const author = message.author;
  if (isSystemMessage(message)) {
    return (
      <div id={`remote-msg-${message.id}`} data-message-id={message.id} className="my-1 text-center text-xs text-muted-foreground">
        {message.text}
      </div>
    );
  }
  const fromSelf = isOwnMessage(message, selfMemberId);
  const isBot = author?.kind === "bot" || message.role === "assistant";
  const files = fileBlocks(message);
  const textBlocks = message.blocks.filter((block) => block.kind === "text");
  const body = textBlocks.length > 0 ? textBlocks.map((block) => block.text ?? "").join("\n") : message.text;
  const authorName =
    author?.name ??
    (isBot ? group.bots?.find((bot) => bot.id === message.author?.botId)?.name ?? "Bot" : "成员");
  const mentioned = !fromSelf && mentionsMe(message, selfDisplayName);
  const queued = isQueuedMessage(message);
  const failed = message.outboxStatus === "failed";
  const outboxId = message.outboxId;
  return (
    <div
      id={`remote-msg-${message.id}`}
      data-message-id={message.id}
      className={`flex flex-col gap-1 rounded-2xl ${
        fromSelf ? "items-end" : "items-start"
      } ${highlighted ? "-mx-2 bg-primary/10 px-2 py-2 ring-2 ring-primary/40" : ""}`}
    >
      <div className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <span>{fromSelf ? "我" : authorName}</span>
        {isBot ? (
          <span className="rounded bg-accent px-1 text-[10px] text-muted-foreground">Bot</span>
        ) : null}
        {mentioned ? (
          <span className="rounded bg-amber-500/15 px-1 text-[10px] font-medium text-amber-700 dark:text-amber-400">
            @我
          </span>
        ) : null}
        <span>{formatClock(message.createdAt)}</span>
      </div>
      <div
        className={`max-w-[min(84%,40rem)] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-[15px] leading-relaxed ${
          isBot
            ? "bg-card text-foreground ring-1 ring-border"
            : fromSelf
              ? "bg-primary text-primary-foreground"
              : "bg-accent text-accent-foreground"
        } ${mentioned ? "ring-2 ring-amber-400/70" : ""}`}
      >
        {body}
        {message.notice ? (
          <div className="mt-1.5 text-xs opacity-70">{message.notice}</div>
        ) : null}
        {files.map((block) => (
          <div
            key={block.id}
            className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{block.name ?? "文件"}</span>
              {block.size !== undefined ? (
                <span className="text-xs text-muted-foreground">
                  {block.size < 1024
                    ? `${block.size} B`
                    : block.size < 1024 * 1024
                      ? `${(block.size / 1024).toFixed(1)} KB`
                      : `${(block.size / 1024 / 1024).toFixed(1)} MB`}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-accent"
              onClick={() =>
                void downloadFromLocal(remoteFilePath(groupId, block.fileId!), block.name ?? "文件").catch(
                  (cause) => window.alert(errText(cause, "下载失败")),
                )
              }
            >
              下载
            </button>
          </div>
        ))}
      </div>
      {queued ? (
        failed ? (
          <div className="flex items-center gap-1 px-1 text-[11px] text-destructive">
            <span>发送失败</span>
            {outboxId && onRetry ? (
              <>
                <span>·</span>
                <button
                  type="button"
                  className="underline underline-offset-2 hover:no-underline"
                  onClick={() => onRetry(message)}
                >
                  重试
                </button>
              </>
            ) : null}
            {outboxId && onDelete ? (
              <>
                <span>·</span>
                <button
                  type="button"
                  className="underline underline-offset-2 hover:no-underline"
                  onClick={() => onDelete(message)}
                >
                  删除
                </button>
              </>
            ) : null}
          </div>
        ) : (
          <div role="status" className="px-1 text-[11px] text-amber-600">
            发送中
          </div>
        )
      ) : null}
    </div>
  );
}

function UnreadDivider() {
  return (
    <div className="my-1 flex items-center gap-2 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      <span>以下是新消息</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

export function RemoteGroupPage({
  remoteGroupId,
  onNavigate,
}: {
  remoteGroupId: string;
  onNavigate: (path: string) => void;
}) {
  const [detail, setDetail] = useState<RemoteGroupDetailResponse | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [invite, setInvite] = useState<RemoteMemberInvite | undefined>(undefined);
  const [inviteDays, setInviteDays] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [renderLimit, setRenderLimit] = useState(GROUP_RENDER_WINDOW);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hiddenThrough, setHiddenThrough] = useState<number | null>(() =>
    readHiddenThrough(remoteGroupId),
  );
  const [confirmClearLocal, setConfirmClearLocal] = useState(false);
  const [dividerSeq, setDividerSeq] = useState<number | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [newBelow, setNewBelow] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findSender, setFindSender] = useState<"all" | "me" | "bots" | "members">("all");
  const [outboxBusy, setOutboxBusy] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true);
  const stickRef = useRef(true);
  const didInitialScrollRef = useRef(false);
  const dividerInitRef = useRef(false);
  const prevAnchorRef = useRef<{ height: number; top: number } | null>(null);
  const prevLastKeyRef = useRef("");
  const prevMessageCountRef = useRef(0);
  const detailRef = useRef(detail);
  detailRef.current = detail;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const applyDetail = useCallback((next: RemoteGroupDetailResponse) => {
    setDetail(next);
    setLoadError(null);
    setRenameDraft((current) => current || next.group.displayName);
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await getRemoteGroup(remoteGroupId);
      if (!mounted.current) return;
      applyDetail(next);
    } catch (cause) {
      if (!mounted.current) return;
      setLoadError(errText(cause, "读取远程群失败"));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [remoteGroupId, applyDetail]);

  useEffect(() => {
    setLoading(true);
    setDetail(undefined);
    setInvite(undefined);
    setSettingsOpen(false);
    setConfirmClearLocal(false);
    setDraft("");
    setRenderLimit(GROUP_RENDER_WINDOW);
    setDividerSeq(null);
    setHighlightId(null);
    setNewBelow(false);
    setFindOpen(false);
    setFindQuery("");
    setFindSender("all");
    setHiddenThrough(readHiddenThrough(remoteGroupId));
    stickRef.current = true;
    setAtBottom(true);
    didInitialScrollRef.current = false;
    dividerInitRef.current = false;
    prevAnchorRef.current = null;
    prevLastKeyRef.current = "";
    prevMessageCountRef.current = 0;
    void load();
  }, [load, remoteGroupId]);

  // Local journal instead of polling: any member-side data change refreshes this group.
  useLocalJournal((_events, types) => {
    if (types.has("journal.reset")) {
      void load();
      return;
    }
    for (const type of types) {
      if (
        type.startsWith("remoteMessages.") ||
        type.startsWith("remoteOutbox.") ||
        type.startsWith("remoteGroups.")
      ) {
        void load();
        return;
      }
    }
  });

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFindOpen(true);
      } else if (event.key === "Escape") {
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const messages = detail?.messages ?? [];
  const group = detail?.group;
  const selfMemberId = group?.memberId;

  const visibleMessages = useMemo(() => {
    if (hiddenThrough === null) return messages;
    return messages.filter((message) => (message.seq ?? Number.MAX_SAFE_INTEGER) > hiddenThrough);
  }, [messages, hiddenThrough]);

  const rendered = useMemo(() => {
    const start = Math.max(0, visibleMessages.length - renderLimit);
    return visibleMessages.slice(start);
  }, [visibleMessages, renderLimit]);
  const hasEarlierLocally = visibleMessages.length > rendered.length;

  // Remember where this visit started unread, then let marking read hide the badge.
  useEffect(() => {
    if (!detail || dividerInitRef.current) return;
    dividerInitRef.current = true;
    const first = firstUnreadSeq(visibleMessages, detail.group.memberId, detail.group.lastReadSeq);
    if (first !== null) setDividerSeq(first);
  }, [detail, visibleMessages]);

  const maxSeq = useMemo(() => {
    let max = 0;
    for (const message of messages) {
      if (isQueuedMessage(message)) continue;
      if ((message.seq ?? 0) > max) max = message.seq;
    }
    return max;
  }, [messages]);

  // Reading at the bottom with the window in front advances the local read mark.
  useEffect(() => {
    if (!detail || !atBottom) return;
    const floor = detail.group.lastReadSeq ?? 0;
    if (maxSeq <= floor) return;
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    let cancelled = false;
    void markRemoteGroupRead(remoteGroupId, maxSeq)
      .then(({ group: updated }) => {
        if (cancelled || !mounted.current) return;
        setDetail((current) =>
          current
            ? {
                ...current,
                group: { ...current.group, lastReadSeq: updated.lastReadSeq ?? maxSeq },
              }
            : current,
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [detail, atBottom, maxSeq, remoteGroupId]);

  // First paint lands on the newest message.
  useEffect(() => {
    if (loading || didInitialScrollRef.current) return;
    const node = listRef.current;
    if (!node) return;
    didInitialScrollRef.current = true;
    node.scrollTop = node.scrollHeight;
    prevMessageCountRef.current = visibleMessages.length;
  }, [loading, detail, visibleMessages.length]);

  const lastMessage = visibleMessages[visibleMessages.length - 1];
  const lastKey = lastMessage
    ? `${lastMessage.id}:${lastMessage.outboxStatus ?? ""}:${lastMessage.pending ? "p" : ""}:${lastMessage.updatedAt ?? ""}`
    : "";
  useEffect(() => {
    if (loading) return;
    const node = listRef.current;
    if (!node) return;
    if (lastKey === prevLastKeyRef.current) return;
    const grew = visibleMessages.length > prevMessageCountRef.current;
    prevLastKeyRef.current = lastKey;
    prevMessageCountRef.current = visibleMessages.length;
    if (grew && !stickRef.current) {
      setNewBelow(true);
      return;
    }
    if (stickRef.current) node.scrollTop = node.scrollHeight;
  }, [lastKey, loading, visibleMessages.length]);

  // Keep the viewport anchored when earlier messages are prepended.
  useLayoutEffect(() => {
    const node = listRef.current;
    const anchor = prevAnchorRef.current;
    if (!node || !anchor) return;
    prevAnchorRef.current = null;
    node.scrollTop = anchor.top + (node.scrollHeight - anchor.height);
  }, [rendered.length, rendered[0]?.id]);

  const mentionMatch = useMemo(() => {
    const match = draft.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return null;
    return { query: match[1] ?? "", start: draft.length - match[0].length + match[0].indexOf("@") };
  }, [draft]);
  const mentionOptions = useMemo(() => {
    if (!mentionMatch || !group?.bots) return [];
    const needle = mentionMatch.query.toLowerCase();
    return group.bots.filter((bot) => bot.name.toLowerCase().includes(needle));
  }, [mentionMatch, group?.bots]);

  const findResults = useMemo(() => {
    const needle = findQuery.trim().toLowerCase();
    if (!needle) return [];
    return visibleMessages
      .filter((message) => {
        if (isSystemMessage(message) || isQueuedMessage(message)) return false;
        const bot = message.author?.kind === "bot" || message.role === "assistant";
        if (findSender === "me" && !isOwnMessage(message, selfMemberId)) return false;
        if (findSender === "bots" && !bot) return false;
        if (findSender === "members" && (bot || isOwnMessage(message, selfMemberId))) return false;
        return searchableText(message).toLowerCase().includes(needle);
      })
      .slice(0, 60);
  }, [visibleMessages, findQuery, findSender, selfMemberId]);

  async function send() {
    const text = draft.trim();
    if (!text || sending || !group) return;
    setSending(true);
    setSendError(null);
    try {
      const result = await sendRemoteMessage(group.id, text);
      if (!mounted.current) return;
      setDraft("");
      stickRef.current = true;
      setAtBottom(true);
      setNewBelow(false);
      setDetail((current) =>
        current ? { ...current, group: result.group, messages: result.messages } : current,
      );
    } catch (cause) {
      if (mounted.current) setSendError(errText(cause, "发送失败"));
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  function insertMention(name: string) {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    setDraft(`${before}@${name} `);
  }

  async function runAction(action: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setActionError(errText(cause, fallback));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function refresh() {
    if (syncing) return;
    setSyncing(true);
    try {
      await syncRemoteGroup(remoteGroupId);
      await load();
    } catch (cause) {
      if (mounted.current) setLoadError(errText(cause, "同步失败"));
    } finally {
      if (mounted.current) setSyncing(false);
    }
  }

  async function retryMessage(message: RemoteCachedMessage) {
    if (!message.outboxId || !group || outboxBusy) return;
    setOutboxBusy(message.outboxId);
    setSendError(null);
    try {
      const result = await retryRemoteOutbox(group.id, message.outboxId);
      if (!mounted.current) return;
      setDetail((current) =>
        current ? { ...current, group: result.group, messages: result.messages } : current,
      );
    } catch (cause) {
      if (mounted.current) setSendError(errText(cause, "重试失败"));
    } finally {
      if (mounted.current) setOutboxBusy(null);
    }
  }

  async function deleteMessage(message: RemoteCachedMessage) {
    if (!message.outboxId || !group || outboxBusy) return;
    setOutboxBusy(message.outboxId);
    setSendError(null);
    try {
      const result = await deleteRemoteOutbox(group.id, message.outboxId);
      if (!mounted.current) return;
      setDetail((current) =>
        current ? { ...current, group: result.group, messages: result.messages } : current,
      );
    } catch (cause) {
      if (mounted.current) setSendError(errText(cause, "删除失败"));
    } finally {
      if (mounted.current) setOutboxBusy(null);
    }
  }

  function scrollToBottom() {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
    stickRef.current = true;
    setAtBottom(true);
    setNewBelow(false);
  }

  function prependLocalWindow() {
    const node = listRef.current;
    if (!node || !hasEarlierLocally) return;
    prevAnchorRef.current = { height: node.scrollHeight, top: node.scrollTop };
    setRenderLimit((limit) => limit + GROUP_RENDER_STEP);
  }

  function handleScroll() {
    const node = listRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    const nextAtBottom = distance < 80;
    if (nextAtBottom !== atBottom) setAtBottom(nextAtBottom);
    stickRef.current = nextAtBottom;
    if (nextAtBottom) setNewBelow(false);
    if (node.scrollTop <= 4 && hasEarlierLocally) prependLocalWindow();
  }

  async function loadOlder() {
    if (loadingOlder) return;
    setLoadingOlder(true);
    const node = listRef.current;
    const anchor = node ? { height: node.scrollHeight, top: node.scrollTop } : null;
    const beforeCount = detailRef.current?.messages.length ?? 0;
    try {
      const result = await loadOlderRemoteGroup(remoteGroupId);
      if (!mounted.current) return;
      const added = Math.max(0, result.messages.length - beforeCount);
      if (anchor) prevAnchorRef.current = anchor;
      setDetail((current) =>
        current ? { ...current, messages: result.messages, group: result.group } : current,
      );
      if (added > 0) setRenderLimit((limit) => limit + added);
    } catch (cause) {
      if (mounted.current) setLoadError(errText(cause, "加载更早的消息失败"));
    } finally {
      if (mounted.current) setLoadingOlder(false);
    }
  }

  function jumpToMessage(target: RemoteCachedMessage) {
    const index = visibleMessages.findIndex((message) => message.id === target.id);
    if (index < 0) return;
    const needed = visibleMessages.length - index + 5;
    if (needed > renderLimit) {
      prevAnchorRef.current = null;
      setRenderLimit(needed);
    }
    setFindOpen(false);
    setHighlightId(target.id);
    window.setTimeout(() => {
      document.getElementById(`remote-msg-${target.id}`)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    }, 40);
    window.setTimeout(() => {
      setHighlightId((current) => (current === target.id ? null : current));
    }, 2600);
  }

  function clearLocalChat() {
    const newest = visibleMessages
      .filter((message) => !isQueuedMessage(message))
      .reduce((max, message) => Math.max(max, message.seq ?? 0), 0);
    setConfirmClearLocal(false);
    setSettingsOpen(false);
    if (newest <= 0) return;
    writeHiddenThrough(remoteGroupId, newest);
    setHiddenThrough(newest);
    setDividerSeq(null);
    setNewBelow(false);
    setRenderLimit(GROUP_RENDER_WINDOW);
    stickRef.current = true;
    setAtBottom(true);
  }

  function restoreHidden() {
    writeHiddenThrough(remoteGroupId, null);
    setHiddenThrough(null);
  }

  const state = group?.state ?? "active";
  const usable = state === "active";
  const offline = usable && group?.online === false;
  const stateText =
    state === "removed"
      ? "你已被移出该群，无法继续查看或发送消息。"
      : state === "disbanded"
        ? "群主已解散这个群。"
        : state === "left"
          ? "你已退出这个群。"
          : null;

  return (
    <div className="flex h-full min-h-0 w-full bg-background text-foreground">
      <aside className="hidden w-60 shrink-0 flex-col border-e border-sidebar-border bg-sidebar md:flex">
        <div className="p-2.5">
          <button
            type="button"
            onClick={() => onNavigate("/app")}
            className="w-full rounded-lg px-2.5 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent"
          >
            ← 返回我的 LivingBot
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2.5">
          <RemoteGroupSidebarSection activeId={remoteGroupId} onNavigate={(id) => id && onNavigate(`/app/r/${id}`)} />
        </div>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-label="返回"
              className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent md:hidden"
              onClick={() => onNavigate("/app")}
            >
              ←
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold">{group?.groupTitle ?? "远程群"}</h1>
              {group ? (
                <p className="truncate text-xs text-muted-foreground">
                  {ownerPresence(group)} ·{" "}
                  {(group.members ?? []).filter((member) => member.status === "active").length} 位成员 ·{" "}
                  {group.bots?.length ?? 0} 个 Bot
                </p>
              ) : null}
            </div>
          </div>
          {group ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
                aria-pressed={findOpen}
                title="搜索聊天记录（⌘F）"
                onClick={() => setFindOpen((open) => !open)}
              >
                搜索
              </button>
              <button
                type="button"
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={syncing}
                title="从群主那里同步最新消息"
                onClick={() => void refresh()}
              >
                {syncing ? "正在刷新…" : "刷新"}
              </button>
              <button
                type="button"
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((open) => !open)}
              >
                群设置
              </button>
            </div>
          ) : null}
        </header>

        {findOpen && group ? (
          <div className="flex flex-col gap-2 border-b border-border bg-card/40 px-4 py-3 text-sm">
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={findQuery}
                onChange={(event) => setFindQuery(event.target.value)}
                placeholder="搜索已加载的消息或文件名"
                aria-label="搜索聊天记录"
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-ring"
              />
              <select
                aria-label="按发送者筛选"
                value={findSender}
                onChange={(event) =>
                  setFindSender(event.target.value as "all" | "me" | "bots" | "members")
                }
                className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-ring"
              >
                <option value="all">全部</option>
                <option value="me">我</option>
                <option value="bots">Bot</option>
                <option value="members">成员</option>
              </select>
              <button
                type="button"
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
                onClick={() => setFindOpen(false)}
              >
                关闭
              </button>
            </div>
            <p className="text-xs text-muted-foreground">只搜索已加载到本机的记录。</p>
            {findQuery.trim() ? (
              findResults.length > 0 ? (
                <ul className="rk-scroll flex max-h-64 flex-col gap-1 overflow-y-auto">
                  {findResults.map((message) => (
                    <li key={message.id}>
                      <button
                        type="button"
                        className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-start hover:bg-accent/60"
                        onClick={() => jumpToMessage(message)}
                      >
                        <span className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate">
                            {isOwnMessage(message, selfMemberId) ? "我" : messageSender(message)}
                          </span>
                          <span className="shrink-0">{formatClock(message.createdAt)}</span>
                        </span>
                        <span className="line-clamp-2 break-words text-sm text-foreground">
                          <HighlightedText text={messageSummary(message)} query={findQuery} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-col items-start gap-1.5 text-xs text-muted-foreground">
                  <span>
                    {group.hasOlder === true
                      ? "已加载的记录里没有找到，更早的消息可能还没加载到本机。"
                      : "已加载的记录里没有找到匹配的消息。"}
                  </span>
                  {group.hasOlder === true ? (
                    <button
                      type="button"
                      disabled={loadingOlder}
                      className="rounded-lg border border-border px-2.5 py-1 text-xs text-foreground hover:bg-accent disabled:opacity-50"
                      onClick={() => void loadOlder()}
                    >
                      {loadingOlder ? "正在加载…" : "加载更早的消息"}
                    </button>
                  ) : null}
                </div>
              )
            ) : null}
          </div>
        ) : null}

        {offline ? (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-amber-700 dark:text-amber-400">
            {group?.lastError ?? "群主当前离线，你的消息会在对方上线后补发"}
          </div>
        ) : null}
        {stateText ? (
          <div className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
            {stateText}
          </div>
        ) : null}
        {loadError ? (
          <div className="px-4 py-3 text-sm text-destructive">{loadError}</div>
        ) : null}

        {settingsOpen && group ? (
          <div className="flex flex-col gap-4 border-b border-border bg-card/50 px-4 py-4 text-sm">
            {actionError ? <p className="text-destructive">{actionError}</p> : null}
            <section className="flex flex-col gap-1">
              <span className="font-medium">成员</span>
              <ul className="flex flex-col gap-1">
                {(group.members ?? [])
                  .filter((member) => member.status === "active")
                  .map((member) => (
                    <li key={member.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span
                        className={`inline-block size-2 rounded-full ${member.online ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
                      />
                      <span className="text-foreground">{member.displayName}</span>
                      <span>{member.role === "owner" ? "群主" : "成员"}</span>
                      {member.id === group.memberId ? <span>（我）</span> : null}
                      {!member.online ? <span>{lastSeenLabel(member.lastSeenAt)}</span> : null}
                    </li>
                  ))}
              </ul>
            </section>
            <section className="flex flex-col gap-1">
              <span className="font-medium">我的显示名</span>
              <div className="flex gap-2">
                <input
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  maxLength={40}
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-ring"
                />
                <button
                  type="button"
                  disabled={busy || !renameDraft.trim() || renameDraft.trim() === group.displayName}
                  className="rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-accent disabled:opacity-50"
                  onClick={() =>
                    void runAction(async () => {
                      await renameRemoteMember(group.id, renameDraft.trim());
                      await load();
                    }, "改名失败")
                  }
                >
                  改名
                </button>
              </div>
            </section>
            <section className="flex flex-col gap-1">
              <span className="font-medium">邀请同事入群</span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="邀请有效期"
                  value={inviteDays}
                  onChange={(event) => setInviteDays(Number(event.target.value))}
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
                >
                  <option value={0}>永久有效</option>
                  <option value={1}>1 天</option>
                  <option value={7}>7 天</option>
                  <option value={30}>30 天</option>
                </select>
                <button
                  type="button"
                  disabled={busy || !usable}
                  className="self-start rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                  onClick={() =>
                    void runAction(async () => {
                      const result = await createRemoteInvite(group.id, inviteDays);
                      if (mounted.current) setInvite(result.invite);
                    }, "生成邀请失败")
                  }
                >
                  生成邀请
                </button>
              </div>
              {invite ? (
                <div className="rounded-xl border border-border bg-background p-3">
                  <pre className="whitespace-pre-wrap break-all font-sans text-xs">{invite.text}</pre>
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-accent"
                    onClick={() =>
                      void navigator.clipboard.writeText(invite.text).then(
                        () => setActionError(null),
                        () => setActionError("复制失败，请手动复制"),
                      )
                    }
                  >
                    复制
                  </button>
                </div>
              ) : null}
            </section>
            <section className="flex flex-col gap-1">
              <span className="font-medium">本机聊天记录</span>
              {confirmClearLocal ? (
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-muted-foreground">
                    只清这台电脑上看到的记录，不影响主机和其他成员；之后可以恢复显示。
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
                      onClick={clearLocalChat}
                    >
                      确认清空
                    </button>
                    <button
                      type="button"
                      className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
                      onClick={() => setConfirmClearLocal(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="self-start rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent"
                  onClick={() => setConfirmClearLocal(true)}
                >
                  清空本机聊天记录
                </button>
              )}
            </section>
            <section className="flex flex-wrap gap-2">
              {state !== "left" ? (
                <button
                  type="button"
                  disabled={busy || !usable}
                  className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                  onClick={() =>
                    void runAction(async () => {
                      await leaveRemoteGroup(group.id);
                      await load();
                    }, "退出失败")
                  }
                >
                  退出群
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                className="rounded-lg border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                onClick={() =>
                  void runAction(async () => {
                    await forgetRemoteGroup(group.id);
                    onNavigate("/app");
                  }, "删除失败")
                }
              >
                从列表移除
              </button>
            </section>
          </div>
        ) : null}

        {hiddenThrough !== null ? (
          <div className="flex items-center justify-center gap-2 border-b border-border bg-card/60 px-4 py-2 text-xs text-muted-foreground">
            <span>已收起这台电脑上较早的聊天记录</span>
            <button type="button" className="text-primary hover:underline" onClick={restoreHidden}>
              显示已隐藏的消息
            </button>
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={listRef}
            onScroll={handleScroll}
            className="rk-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6"
          >
            {loading ? (
              <p className="text-sm text-muted-foreground">正在读取消息…</p>
            ) : visibleMessages.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {hiddenThrough !== null ? "已收起的记录可以点上方「显示已隐藏的消息」找回。" : "还没有消息，发一句试试。"}
              </p>
            ) : (
              <>
                {hasEarlierLocally ? (
                  <div className="flex justify-center py-1 text-xs text-muted-foreground">
                    向上滚动查看更早的消息
                  </div>
                ) : group?.hasOlder ? (
                  <div className="flex justify-center py-1">
                    <button
                      type="button"
                      disabled={loadingOlder}
                      className="rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                      onClick={() => void loadOlder()}
                    >
                      {loadingOlder ? "正在加载…" : "加载更早的消息"}
                    </button>
                  </div>
                ) : null}
                {rendered.map((message) => (
                  <Fragment key={isQueuedMessage(message) ? message.id : message.hostMessageId || message.id}>
                    {dividerSeq !== null && message.seq === dividerSeq ? <UnreadDivider /> : null}
                    <ChatBubble
                      message={message}
                      groupId={group?.id ?? remoteGroupId}
                      selfMemberId={selfMemberId}
                      selfDisplayName={group?.displayName}
                      group={group!}
                      highlighted={highlightId === message.id}
                      onRetry={(target) => void retryMessage(target)}
                      onDelete={(target) => void deleteMessage(target)}
                    />
                  </Fragment>
                ))}
              </>
            )}
          </div>
          {newBelow ? (
            <button
              type="button"
              className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-background px-3 py-1 text-xs text-foreground shadow-md hover:bg-accent"
              onClick={scrollToBottom}
            >
              有新消息 ↓
            </button>
          ) : null}
        </div>

        <div className="relative border-t border-border px-4 py-3 sm:px-6">
          {sendError ? <p className="mb-2 text-sm text-destructive">{sendError}</p> : null}
          {mentionOptions.length > 0 ? (
            <ul className="absolute bottom-full start-4 mb-1 w-56 overflow-hidden rounded-xl border border-border bg-background shadow-lg">
              {mentionOptions.map((bot) => (
                <li key={bot.id}>
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 text-start text-sm hover:bg-accent"
                    onClick={() => insertMention(bot.name)}
                  >
                    @{bot.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  if (mentionOptions.length > 0) return;
                  event.preventDefault();
                  void send();
                }
              }}
              disabled={!usable || sending}
              rows={2}
              placeholder={usable ? "输入消息，按 @ 可以叫群里的 Bot" : "当前无法发送消息"}
              aria-label="输入消息"
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-ring disabled:opacity-60"
            />
            <button
              type="button"
              disabled={!usable || sending || !draft.trim()}
              onClick={() => void send()}
              className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {sending ? "发送中…" : "发送"}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
