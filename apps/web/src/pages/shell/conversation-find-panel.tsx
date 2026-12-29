import { i18n } from "@lingui/core";
import type {
  BotAvatarSet,
  ConversationFindFilters,
  ConversationFindItem,
} from "@livingbot/contracts";
import { attachmentFileName, fileSizeParts } from "@livingbot/core";
import {
  BotAvatar,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  NativeSelect,
  NativeSelectOption,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from "@livingbot/ui-web";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  CalendarDays,
  ChevronDown,
  ExternalLink,
  Link2,
  Locate,
  Play,
  Search,
  X,
} from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { FileTypeIcon, fileTypeColor } from "../../components/FileTypeIcon";
import { HighlightedText } from "../../components/HighlightedText";
import { ImageLightbox } from "../../components/ImageLightbox";
import { UserAvatar } from "../../components/UserAvatar";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { documentFormat, previewsInPanel } from "../../lib/document-format";
import { useOpenDocument } from "../../lib/document-tabs";
import { getFileOpenMode } from "../../lib/opening-prefs";
import { useSpaceQueries } from "../../lib/query";
import type { createSpaceRpc } from "../../lib/rpc";
import { useArtifactImage } from "../../lib/use-artifact-image";
import { useUserProfile } from "../../lib/user-profile";
import type { UserProfile } from "../../lib/user-profile";
import { errorText } from "../../lib/user-error";

type Rpc = ReturnType<typeof createSpaceRpc>;
type Tab = "all" | "files" | "media" | "links";
type Filters = {
  query: string;
  sender: ConversationFindFilters["sender"];
  from: string;
  to: string;
};
type FoundFile = Extract<ConversationFindItem, { kind: "file" }>;
type FoundLink = Extract<ConversationFindItem, { kind: "link" }>;

/** One face per participant: the conversation's own Bots, so a group shows who actually spoke. */
export type FindPerson = { id: string; name: string; color?: string; avatarSet?: BotAvatarSet };

const TABS: { tab: Tab; label: string }[] = [
  { tab: "all", label: "全部" },
  { tab: "files", label: "文件" },
  { tab: "media", label: "图片与视频" },
  { tab: "links", label: "链接" },
];
const MODE: Record<Tab, ConversationFindFilters["mode"]> = {
  all: "messages",
  files: "files",
  media: "media",
  links: "links",
};
const PLACEHOLDER: Record<Tab, string> = {
  all: "搜索聊天记录",
  files: "搜索文件名",
  media: "搜索图片或视频",
  links: "搜索链接或标题",
};
const EMPTY: Record<Tab, string> = {
  all: "没有找到匹配的聊天记录",
  files: "这段对话里还没有收发过文件",
  media: "这段对话里还没有收发过图片或视频",
  links: "这段对话里还没有出现过链接",
};
const UNIT: Record<Tab, string> = {
  all: "条聊天记录",
  files: "个文件",
  media: "个图片或视频",
  links: "条链接",
};
const initial: Filters = { query: "", sender: "all", from: "", to: "" };
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const dayStart = (day: string) => new Date(`${day}T00:00:00`).toISOString();
const dayEnd = (day: string) => new Date(`${day}T23:59:59.999`).toISOString();
const today = () => new Date().toLocaleDateString("sv-SE");

function dayLabel(day: string) {
  const [, month, date] = day.split("-");
  return `${Number(month)}月${Number(date)}日`;
}
function dateLabel(from: string, to: string) {
  if (from && to && from !== to) return `${dayLabel(from)} – ${dayLabel(to)}`;
  return dayLabel(from || to);
}
function clock(iso: string) {
  return new Date(iso).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
/** A row under a day heading only needs the minute; a lone row (links) carries its own date. */
function stamp(iso: string) {
  const at = new Date(iso);
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return clock(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return `昨天 ${clock(iso)}`;
  if (at.getFullYear() === now.getFullYear())
    return `${at.getMonth() + 1}月${at.getDate()}日 ${clock(iso)}`;
  return `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日`;
}
function dayKey(iso: string) {
  const at = new Date(iso);
  return `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;
}
/** The heading above a day's results: today, yesterday, then the dated weekday. */
function dayHeading(iso: string) {
  const at = new Date(iso);
  const now = new Date();
  if (sameDay(at, now)) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return "昨天";
  const weekday = `星期${WEEKDAYS[(at.getDay() + 6) % 7]}`;
  if (at.getFullYear() === now.getFullYear())
    return `${at.getMonth() + 1}月${at.getDate()}日 ${weekday}`;
  return `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日`;
}
function fullStamp(iso: string) {
  return new Date(iso).toLocaleString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
/** Pictures and clips group the way people remember them: today, this week, then by month. */
function bucket(iso: string) {
  const at = new Date(iso);
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return "今天";
  const days = Math.floor((now.getTime() - at.getTime()) / 86_400_000);
  if (days >= 0 && days < 7) return "本周";
  if (at.getFullYear() === now.getFullYear()) return `${at.getMonth() + 1}月`;
  return `${at.getFullYear()}年${at.getMonth() + 1}月`;
}

/**
 * The conversation's own record, opened as a window over the chat: a title, one search field,
 * a row of tabs, and the results that belong to the tab. Pictures keep their thumbnails, links
 * keep the address they point at, and everything can be traced back to the message it came from.
 */
export function ConversationFindPanel({
  rpc,
  target,
  open,
  onClose,
  onJump,
  title,
  people = [],
  onOpenLink,
}: {
  rpc: Rpc;
  target: ArtifactTarget;
  open: boolean;
  onClose(): void;
  onJump(messageId: string): Promise<void>;
  /** The conversation's name, as the window's own title says it. */
  title: string;
  people?: FindPerson[];
  /** A found address opens the same way a link in the conversation does. */
  onOpenLink?(url: string): void;
}) {
  const queries = useSpaceQueries();
  const userProfile = useUserProfile();
  const [tab, setTab] = useState<Tab>("all");
  const [byTab, setByTab] = useState<Record<Tab, Filters>>({
    all: { ...initial },
    files: { ...initial },
    media: { ...initial },
    links: { ...initial },
  });
  const filters = byTab[tab];
  const update = (patch: Partial<Filters>) =>
    setByTab((value) => ({ ...value, [tab]: { ...value[tab], ...patch } }));
  const [debounced, setDebounced] = useState<Record<Tab, string>>({
    all: "",
    files: "",
    media: "",
    links: "",
  });
  const query = debounced[tab];
  const debouncing = filters.query !== query;
  const [jumpError, setJumpError] = useState("");
  const [jumping, setJumping] = useState<string | null>(null);
  const [cursor, setCursor] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(
      () => setDebounced((value) => ({ ...value, [tab]: filters.query })),
      200,
    );
    return () => clearTimeout(timer);
  }, [filters.query, tab]);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    setCursor(-1);
  }, [open, tab]);

  const dated = Boolean(filters.from || filters.to);
  const args = {
    ...target,
    mode: MODE[tab],
    query,
    sender: filters.sender,
    ...(filters.from ? { from: dayStart(filters.from) } : {}),
    ...(filters.to ? { to: dayEnd(filters.to) } : {}),
  };
  const result = useInfiniteQuery({
    queryKey: queries.threads.find.queryKey({ input: args }),
    queryFn: ({ pageParam, signal }) =>
      rpc.threads.find(
        { ...args, ...(pageParam === undefined ? {} : { before: pageParam }) },
        { signal },
      ),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    enabled: open && !debouncing,
    retry: false,
    staleTime: 15000,
  });
  const items = result.data?.pages.flatMap((page) => page.items) ?? [];
  const busy = result.isFetching || debouncing;
  // The record reads newest first; a day heading every time the date changes keeps the row
  // stamps to the minute the message was said.
  const groups: {
    key: string;
    label: string;
    entries: { item: ConversationFindItem; index: number }[];
  }[] = [];
  for (const [index, item] of items.entries()) {
    const key = dayKey(item.createdAt);
    const last = groups.at(-1);
    if (last?.key === key) last.entries.push({ item, index });
    else groups.push({ key, label: dayHeading(item.createdAt), entries: [{ item, index }] });
  }

  async function jump(messageId: string) {
    setJumpError("");
    setJumping(messageId);
    try {
      await onJump(messageId);
      onClose();
    } catch (e) {
      setJumpError(errorText(e));
    } finally {
      setJumping(null);
    }
  }
  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    // Arrows inside the field belong to the text caret; only Enter reaches past it.
    const typing = (event.target as HTMLElement).tagName === "INPUT";
    if (!typing && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      if (!items.length) return;
      event.preventDefault();
      const next = cursor + (event.key === "ArrowDown" ? 1 : -1);
      setCursor(Math.min(items.length - 1, Math.max(0, next)));
    } else if (event.key === "Enter" && cursor >= 0 && items[cursor]) {
      event.preventDefault();
      void jump(items[cursor]!.messageId);
    }
  }
  const filterFaces = (sender: "user" | "bot") =>
    update({ sender: filters.sender === sender ? "all" : sender });
  // A found address leaves the window the way a link in the conversation does, so it carries
  // the same signed-in browser session instead of opening a cold window that knows nobody.
  function openLink(url: string) {
    if (onOpenLink) onOpenLink(url);
    else window.open(url, "_blank", "noopener,noreferrer");
    onClose();
  }

  const chips: { key: string; label: string; clear(): void }[] = [];
  if (tab !== "all")
    chips.push({
      key: "tab",
      label: TABS.find((entry) => entry.tab === tab)!.label,
      clear: () => setTab("all"),
    });
  if (filters.sender !== "all")
    chips.push({
      key: "sender",
      label: filters.sender === "user" ? "我发送的" : "Bot 发送的",
      clear: () => update({ sender: "all" }),
    });
  if (dated)
    chips.push({
      key: "date",
      label: dateLabel(filters.from, filters.to),
      clear: () => update({ from: "", to: "" }),
    });

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(86dvh,46rem)] w-[min(94vw,54rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[54rem]"
        onKeyDown={onKeyDown}
      >
        <DialogTitle className="sr-only">{`与「${title}」的聊天记录`}</DialogTitle>
        <div className="relative flex h-14 shrink-0 items-center justify-center px-16">
          <p className="truncate text-[15px] font-semibold text-foreground">
            与「{title}」的聊天记录
          </p>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            className="absolute end-3 top-1/2 -translate-y-1/2"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>

        <div className="shrink-0 px-5 pb-3">
          <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-input/70 px-3 py-1.5 transition-colors focus-within:border-ring">
            {chips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-secondary ps-2 pe-1 text-[13px] text-secondary-foreground"
              >
                {chip.label}
                <button
                  type="button"
                  aria-label={`取消筛选：${chip.label}`}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                  onClick={chip.clear}
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={input}
              aria-label={PLACEHOLDER[tab]}
              placeholder={PLACEHOLDER[tab]}
              value={filters.query}
              onChange={(e) => update({ query: e.target.value })}
              className="min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {filters.query ? (
              <button
                type="button"
                aria-label="清空关键词"
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                onClick={() => update({ query: "" })}
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-end gap-6 border-b border-border/60 px-5">
          <div className="flex items-end gap-6">
            {TABS.map((entry) => (
              <button
                key={entry.tab}
                type="button"
                aria-current={tab === entry.tab ? "page" : undefined}
                onClick={() => {
                  setTab(entry.tab);
                  setJumpError("");
                }}
                className={cn(
                  "relative -mb-px h-10 text-[15px] transition-colors",
                  tab === entry.tab
                    ? "font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {entry.label}
                {tab === entry.tab ? (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground" />
                ) : null}
              </button>
            ))}
          </div>
          <div className="ms-auto self-center pb-1.5">
            <DateFilter filters={filters} onApply={(from, to) => update({ from, to })} />
          </div>
        </div>

        <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-5 pt-2" aria-busy={busy}>
          {jumpError ? (
            <p role="alert" className="mb-2 px-2 text-sm text-destructive">
              {jumpError}
            </p>
          ) : null}
          {result.isPending || debouncing ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Spinner />
              正在查找…
            </div>
          ) : null}
          {!debouncing && result.isError ? (
            <div role="alert" className="space-y-3 px-2 py-8 text-sm">
              <p>查找失败，已有结果已保留。</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (result.isFetchNextPageError) void result.fetchNextPage();
                  else void result.refetch();
                }}
              >
                重试
              </Button>
            </div>
          ) : null}
          {!debouncing && !result.isPending && !result.isError && !items.length ? (
            <Notice text={result.hasNextPage ? "暂未找到匹配，可以继续查找较早记录" : EMPTY[tab]} />
          ) : null}
          {!debouncing && !result.isPending && !result.isError && items.length ? (
            <p className="px-2 pb-1 pt-1 text-[12px] text-muted-foreground">
              {result.hasNextPage
                ? `已显示 ${items.length} ${UNIT[tab]}，可继续查找更早记录`
                : `共 ${items.length} ${UNIT[tab]}`}
            </p>
          ) : null}

          {!debouncing ? (
            tab === "media" ? (
              <MediaGrid
                items={items.filter((item): item is FoundFile => item.kind === "file")}
                target={target}
                query={query}
              />
            ) : tab === "links" ? (
              <ul className="divide-y divide-border/50">
                {items.map((item) =>
                  item.kind === "link" ? (
                    <LinkRow
                      key={item.id}
                      item={item}
                      query={query}
                      onOpen={() => openLink(item.url)}
                    />
                  ) : null,
                )}
              </ul>
            ) : (
              groups.map((group) => (
                <section key={group.key}>
                  <p className="px-2 pb-1 pt-4 text-[12px] font-medium text-muted-foreground">
                    {group.label}
                  </p>
                  <ul className="divide-y divide-border/50">
                    {group.entries.map(({ item, index }) =>
                      item.kind === "message" ? (
                        <li key={item.id}>
                          <button
                            type="button"
                            disabled={jumping === item.messageId}
                            aria-label={`查看原消息：${item.snippet.slice(0, 32)}`}
                            data-selected={index === cursor || undefined}
                            onMouseEnter={() => setCursor(index)}
                            onClick={() => void jump(item.messageId)}
                            className={cn(
                              "group/row flex w-full gap-2.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent data-[selected]:bg-accent",
                              "focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
                            )}
                          >
                            <SenderFace
                              role={item.role}
                              botId={item.botId}
                              name={item.senderName}
                              people={people}
                              userProfile={userProfile}
                              size={36}
                              onFilter={filterFaces}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-baseline justify-between gap-3">
                                <span className="truncate text-[13px] text-muted-foreground">
                                  {item.role === "user"
                                    ? userProfile.name.trim() || item.senderName
                                    : item.senderName}
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  <Locate
                                    aria-hidden="true"
                                    className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-70 group-focus-visible/row:opacity-70"
                                  />
                                  <time
                                    className="text-[12px] tabular-nums text-muted-foreground"
                                    dateTime={item.createdAt}
                                    title={fullStamp(item.createdAt)}
                                  >
                                    {clock(item.createdAt)}
                                  </time>
                                </span>
                              </span>
                              <span className="mt-1 line-clamp-2 break-words text-[14px] leading-5 text-foreground">
                                <HighlightedText text={item.snippet} query={query} />
                              </span>
                            </span>
                          </button>
                        </li>
                      ) : item.kind === "file" ? (
                        <FileRow
                          key={item.id}
                          item={item}
                          rpc={rpc}
                          target={target}
                          query={query}
                          locating={jumping === item.messageId}
                          onLocate={() => void jump(item.messageId)}
                        />
                      ) : null,
                    )}
                  </ul>
                </section>
              ))
            )
          ) : null}

          {!debouncing && result.hasNextPage ? (
            <Button
              variant="ghost"
              className="my-2 w-full text-muted-foreground"
              disabled={result.isFetching}
              onClick={() => void result.fetchNextPage()}
            >
              {result.isFetchingNextPage ? "正在查找…" : "继续查找较早记录"}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Notice({ text }: { text: string }) {
  return <p className="py-16 text-center text-sm leading-6 text-muted-foreground">{text}</p>;
}

/** The face doubles as the sender filter: the user's own picture for their rows, the Bot's for replies. */
function SenderFace({
  role,
  botId,
  name,
  people,
  userProfile,
  size,
  onFilter,
}: {
  role: "user" | "bot";
  botId?: string;
  name: string;
  people: FindPerson[];
  userProfile: Pick<UserProfile, "name" | "avatar">;
  size: number;
  onFilter(sender: "user" | "bot"): void;
}) {
  const person =
    role === "bot" ? (people.find((entry) => entry.id === botId) ?? people[0]) : undefined;
  return (
    <span
      title={`只看${role === "user" ? "我" : "Bot"}发送的`}
      onClick={(event) => {
        event.stopPropagation();
        onFilter(role);
      }}
      className="shrink-0 cursor-pointer"
      style={{ width: size, height: size }}
    >
      {role === "user" ? (
        <UserAvatar profile={userProfile} size={size} />
      ) : person ? (
        <BotAvatar
          color={person.color ?? "#7c8aff"}
          avatarSet={person.avatarSet}
          identity={person.id}
          size={size}
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-full w-full items-center justify-center rounded-full bg-muted text-[13px] font-medium text-muted-foreground"
        >
          {name.slice(0, 1)}
        </span>
      )}
    </span>
  );
}

function DateFilter({
  filters,
  onApply,
}: {
  filters: Filters;
  onApply(from: string, to: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => (filters.from || today()).slice(0, 7));
  const [from, setFrom] = useState(filters.from);
  const [to, setTo] = useState(filters.to);
  useEffect(() => {
    if (!open) return;
    setFrom(filters.from);
    setTo(filters.to);
    setMonth((filters.from || today()).slice(0, 7));
  }, [open, filters.from, filters.to]);
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const limit = today();
  const years = Array.from({ length: 6 }, (_, index) => new Date().getFullYear() - index);
  const offset = (new Date(year, monthNumber - 1, 1).getDay() + 6) % 7;
  const days = new Date(year, monthNumber, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: offset }, () => null),
    ...Array.from({ length: days }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`),
  ];
  function pick(day: string) {
    // One tap is that day; a second tap widens it into a range, which is how the filter reads.
    if (!from || (from && to)) {
      setFrom(day);
      setTo("");
      return;
    }
    if (day < from) {
      setTo(from);
      setFrom(day);
      return;
    }
    if (day === from) {
      setTo("");
      return;
    }
    setTo(day);
  }
  const active = Boolean(filters.from || filters.to);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label="按日期筛选"
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors",
              active
                ? "border-foreground/25 bg-secondary font-medium text-foreground"
                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          />
        }
      >
        <CalendarDays aria-hidden="true" className="size-3.5" />
        {active ? dateLabel(filters.from, filters.to) : "日期"}
        <ChevronDown aria-hidden="true" className="size-3.5 opacity-60" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-[19.5rem] p-3">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <p className="text-[13px] text-muted-foreground">选择发送日期</p>
          {from && !to ? (
            <span className="text-[12px] text-muted-foreground">再点一天可选取间</span>
          ) : null}
        </div>
        <div className="mb-2 grid grid-cols-2 gap-2">
          <NativeSelect
            aria-label="年份"
            value={String(year)}
            onChange={(event) =>
              setMonth(`${event.target.value}-${String(monthNumber).padStart(2, "0")}`)
            }
            className="h-8 text-[13px]"
          >
            {years.map((value) => (
              <NativeSelectOption key={value} value={String(value)}>
                {value}年
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="月份"
            value={String(monthNumber).padStart(2, "0")}
            onChange={(event) => setMonth(`${year}-${event.target.value}`)}
            className="h-8 text-[13px]"
          >
            {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => (
              <NativeSelectOption key={value} value={String(value).padStart(2, "0")}>
                {value}月
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="grid grid-cols-7 pb-1 text-center text-[12px] text-muted-foreground">
          {WEEKDAYS.map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-y-0.5">
          {cells.map((day, index) =>
            day ? (
              <button
                key={day}
                type="button"
                disabled={day > limit}
                aria-label={dayLabel(day)}
                aria-pressed={day === from || day === to}
                onClick={() => pick(day)}
                className={cn(
                  "mx-auto flex size-8 items-center justify-center rounded-md text-[13px] tabular-nums transition-colors",
                  day > limit && "opacity-30",
                  day === from || day === to
                    ? "bg-primary text-primary-foreground"
                    : from && to && day > from && day < to
                      ? "bg-secondary text-secondary-foreground"
                      : "hover:bg-accent",
                )}
              >
                {Number(day.slice(-2))}
              </button>
            ) : (
              <span key={`blank-${index}`} />
            ),
          )}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <button
            type="button"
            className="text-[13px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
            disabled={!from && !to}
            onClick={() => {
              setFrom("");
              setTo("");
            }}
          >
            清除
          </button>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              onClick={() => {
                onApply(from, to || from);
                setOpen(false);
              }}
            >
              确定
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MediaGrid({
  items,
  target,
  query,
}: {
  items: FoundFile[];
  target: ArtifactTarget;
  query: string;
}) {
  const [viewing, setViewing] = useState<{ src: string; name: string } | null>(null);
  if (!items.length) return null;
  // One grid per time bucket: pictures are scanned in blocks, so a bucket must not become
  // a column of single tiles.
  const sections: { label: string; items: FoundFile[] }[] = [];
  for (const item of items) {
    const label = bucket(item.createdAt);
    const last = sections.at(-1);
    if (last?.label === label) last.items.push(item);
    else sections.push({ label, items: [item] });
  }
  return (
    <>
      <div className="pb-6">
        {sections.map((section) => (
          <section key={section.label}>
            <p className="px-1 pb-2 pt-4 text-[14px] font-medium text-muted-foreground">
              {section.label}
            </p>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {section.items.map((item) => (
                <Thumb key={item.id} item={item} target={target} query={query} onOpen={setViewing} />
              ))}
            </div>
          </section>
        ))}
      </div>
      <ImageLightbox
        src={viewing?.src}
        name={viewing?.name ?? ""}
        open={Boolean(viewing)}
        onOpenChange={(next) => {
          if (!next) setViewing(null);
        }}
      />
    </>
  );
}

/** A tile downloads only when it comes near the window; the grid keeps every tile the same size. */
function Thumb({
  item,
  target,
  query,
  onOpen,
}: {
  item: FoundFile;
  target: ArtifactTarget;
  query: string;
  onOpen(value: { src: string; name: string }): void;
}) {
  const [visible, setVisible] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const src = useArtifactImage(target, item.artifactId ?? "", visible && Boolean(item.artifactId));
  const isVideo = item.mimeType.startsWith("video/");
  return (
    <div ref={host} className="min-w-0">
      <button
        type="button"
        aria-label={`${isVideo ? "视频" : "图片"}：${item.name}`}
        title={item.name}
        onClick={() => {
          if (src) onOpen({ src, name: item.name });
        }}
        className="relative block aspect-square w-full overflow-hidden rounded-md bg-muted transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        {src ? (
          isVideo ? (
            <video src={src} muted playsInline className="h-full w-full object-cover" />
          ) : (
            <img src={src} alt={item.name} className="h-full w-full object-cover" />
          )
        ) : (
          <span className="flex h-full w-full items-center justify-center">
            <FileTypeIcon name={item.name} mimeType={item.mimeType} className="size-6" />
          </span>
        )}
        {isVideo ? (
          <span className="absolute left-1.5 top-1.5 grid size-6 place-items-center rounded-full bg-foreground/55 text-background">
            <Play aria-hidden="true" className="size-3.5 translate-x-px" />
          </span>
        ) : null}
        {query ? (
          <span className="absolute inset-x-0 bottom-0 truncate bg-foreground/60 px-1.5 py-1 text-left text-[11px] text-background">
            <HighlightedText text={item.name} query={query} />
          </span>
        ) : null}
      </button>
    </div>
  );
}

function LinkRow({
  item,
  query,
  onOpen,
}: {
  item: FoundLink;
  query: string;
  onOpen(): void;
}) {
  return (
    <li>
      <a
        href={item.url}
        target="_blank"
        rel="noreferrer noopener"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen();
        }}
        className="flex gap-2.5 rounded-lg px-2 py-2.5 transition-colors hover:bg-accent"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground">
          <Link2 className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-[13px] text-muted-foreground">{item.host}</span>
            <time
              className="shrink-0 text-[12px] tabular-nums text-muted-foreground"
              dateTime={item.createdAt}
              title={fullStamp(item.createdAt)}
            >
              {stamp(item.createdAt)}
            </time>
          </span>
          <span className="mt-0.5 line-clamp-2 break-words text-[14px] leading-5 text-foreground">
            <HighlightedText text={item.title} query={query} />
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-[12px] text-muted-foreground">
            {item.senderName} 发送
            <ExternalLink className="size-3" />
          </span>
        </span>
      </a>
    </li>
  );
}

/**
 * One file is one line, the way a file list is read: a tinted family glyph, the name, then the
 * few facts that tell two similar files apart — size, who sent it, when. A click opens the file;
 * tracing it back to its message is the row's second, quieter action.
 */
function FileRow({
  item,
  rpc,
  target,
  query,
  locating,
  onLocate,
}: {
  item: FoundFile;
  rpc: Rpc;
  target: ArtifactTarget;
  query: string;
  locating: boolean;
  onLocate(): void;
}) {
  const openDocument = useOpenDocument();
  const queries = useSpaceQueries();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileName = attachmentFileName(item.name, item.mimeType);
  // Only a file delivered from the conversation's own folder needs looking up: an artifact
  // already knows its size, and asking per row would spend a request on every line.
  const local = useQuery({
    queryKey: queries.threads.fileInfo.queryKey({
      input: { ...target, messageId: item.messageId, path: item.path ?? "" },
    }),
    queryFn: async () =>
      rpc.threads.fileInfo({ ...target, messageId: item.messageId, path: item.path! }),
    enabled: !item.artifactId,
    retry: false,
    staleTime: 15000,
  });

  async function open() {
    if (busy) return;
    if (
      item.artifactId &&
      openDocument &&
      getFileOpenMode() === "preview" &&
      previewsInPanel(documentFormat(fileName, item.mimeType))
    ) {
      openDocument({
        kind: "artifact",
        name: fileName,
        target,
        artifactId: item.artifactId,
        mimeType: item.mimeType,
      });
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (item.artifactId)
        await rpc.artifacts.fileAction({
          artifactId: item.artifactId,
          action: "open",
          version: "attachment",
        });
      else
        await rpc.threads.fileAction({
          ...target,
          messageId: item.messageId,
          path: item.path!,
          action: "open",
        });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  const size = item.size ?? (local.data && "size" in local.data ? local.data.size : undefined);
  const facts = [sizeText(size), item.senderName].filter(Boolean).join(" · ");

  return (
    <li className="group/file flex items-center gap-1 pr-1">
      <button
        type="button"
        disabled={busy}
        title={fileName}
        onClick={() => void open()}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
      >
        <span
          className={cn(
            "grid size-10 shrink-0 place-items-center rounded-[10px]",
            fileTypeColor(fileName, item.mimeType),
          )}
          style={{ backgroundColor: "color-mix(in oklab, currentColor 12%, transparent)" }}
        >
          <FileTypeIcon name={fileName} mimeType={item.mimeType} size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] leading-5 font-medium text-foreground">
            <HighlightedText text={fileName} query={query} />
          </span>
          <span className="mt-0.5 block truncate text-[12px] leading-4 text-muted-foreground">
            {error ? <span className="text-destructive">{error}</span> : busy ? "正在打开…" : facts}
          </span>
        </span>
        <time
          className="shrink-0 text-[12px] tabular-nums text-muted-foreground"
          dateTime={item.createdAt}
          title={fullStamp(item.createdAt)}
        >
          {clock(item.createdAt)}
        </time>
      </button>
      <button
        type="button"
        disabled={locating}
        title="查看原消息"
        aria-label="查看原消息"
        onClick={onLocate}
        className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/file:opacity-100 disabled:opacity-60"
      >
        {locating ? (
          <Spinner aria-label="正在定位" />
        ) : (
          <Locate aria-hidden="true" className="size-4" />
        )}
      </button>
    </li>
  );
}

/** Sizes read on a dense line, so the unit is abbreviated and nothing is padded. */
function sizeText(bytes: number | undefined) {
  if (bytes === undefined) return "";
  const parts = fileSizeParts(bytes, i18n.locale || "zh");
  return parts ? `${parts.amount} ${parts.unit}` : "";
}
