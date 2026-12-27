import { Trans } from "@lingui/react/macro";
import type { Bot, SearchHit, SearchMessageGroup } from "@livingbot/contracts";
import { searchHitListKey } from "@livingbot/core";
import { BotAvatar } from "@livingbot/ui-web";
import { FileText, UserRound, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

/** Paints every occurrence of the query inside a result's text with the theme color. */
export function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let index = lower.indexOf(lowerNeedle);
  if (index < 0) return <>{text}</>;
  while (index >= 0) {
    if (index > from) parts.push(text.slice(from, index));
    parts.push(
      <mark
        key={`${index}:${from}`}
        className="rounded-[3px] bg-primary/15 px-0.5 font-medium text-primary"
      >
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    from = index + needle.length;
    index = lower.indexOf(lowerNeedle, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

/**
 * Turns a raw message window into readable plain text: drops markdown emphasis,
 * code fences, link syntax and leading list markers so snippets do not look noisy.
 */
export function cleanSnippet(raw: string): string {
  let text = raw;
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/```[a-zA-Z0-9_-]*/g, " ");
  text = text.replace(/`+/g, "");
  text = text.replace(/\*\*|__/g, "");
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, " ");
  text = text.replace(/(^|\n)\s{0,3}(?:#{1,6}|>+|[-*+]|\d+[.)])\s+/g, "$1");
  text = text.replace(/^\s*(?:#{1,6}|>+|[-*+]|\d+[.)])\s+/, "");
  return text.replace(/\s+/g, " ").trim();
}

function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div
      id={id}
      className="px-2.5 pb-1 pt-0.5 text-[11px] font-semibold tracking-wide text-muted-foreground"
    >
      {children}
    </div>
  );
}

function formatHitTime(createdAt?: number): string {
  if (!createdAt) return "";
  const date = new Date(createdAt);
  const now = new Date();
  if (date.toDateString() === now.toDateString())
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()}`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function ResultAvatar({
  bot,
  isGroup,
  size,
}: {
  bot?: Bot;
  isGroup: boolean;
  size: number;
}) {
  if (!isGroup && bot) {
    return (
      <BotAvatar
        color={bot.color}
        avatarSet={bot.avatarSet}
        identity={bot.id}
        size={size}
      />
    );
  }
  return (
    <span
      style={{ width: size, height: size }}
      className={`grid shrink-0 place-items-center rounded-full ${
        isGroup ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
      }`}
    >
      {isGroup ? (
        <Users size={Math.round(size * 0.46)} strokeWidth={1.8} aria-hidden="true" />
      ) : (
        <UserRound size={Math.round(size * 0.46)} strokeWidth={1.8} aria-hidden="true" />
      )}
    </span>
  );
}

const PREVIEW_COUNT = 3;

export function SpaceSearchResults({
  query,
  conversations,
  messageGroups,
  files,
  loading,
  onSelect,
  bots = [],
}: {
  query: string;
  conversations: SearchHit[];
  messageGroups: SearchMessageGroup[];
  files: SearchHit[];
  loading: boolean;
  onSelect: (hit: SearchHit) => void;
  bots?: Bot[];
}) {
  const botById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const botFor = (botId?: string, conversationId?: string) =>
    (botId ? botById.get(botId) : undefined) ??
    (conversationId ? botById.get(conversationId) : undefined);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setExpanded(new Set());
  }, [query]);
  const total = conversations.length + messageGroups.length + files.length;
  if (!total) {
    return (
      <div className="px-3 py-4 text-[13px] text-muted-foreground">
        {loading ? <Trans>Searching…</Trans> : <Trans>No results</Trans>}
      </div>
    );
  }
  function toggleGroup(conversationId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(conversationId)) next.delete(conversationId);
      else next.add(conversationId);
      return next;
    });
  }
  return (
    <div
      data-testid="space-search-results"
      className={`flex flex-col gap-3.5 transition-opacity ${loading ? "opacity-60" : ""}`}
    >
      {conversations.length ? (
        <section
          data-testid="search-section-conversations"
          aria-labelledby="search-section-conversations-title"
          className="flex flex-col gap-0.5"
        >
          <SectionTitle id="search-section-conversations-title">
            <Trans>Conversations</Trans>
          </SectionTitle>
          {conversations.map((hit) => (
            <button
              key={searchHitListKey(hit)}
              type="button"
              onClick={() => onSelect(hit)}
              className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-start transition-colors hover:bg-sidebar-accent"
            >
              <ResultAvatar
                bot={hit.groupId ? undefined : botFor(hit.botId, hit.conversationId)}
                isGroup={Boolean(hit.groupId)}
                size={32}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-foreground" dir="auto">
                  <HighlightedText text={hit.title} query={query} />
                </span>
                <span className="mt-0.5 block text-[11.5px] text-muted-foreground">
                  {hit.groupId ? <Trans>Group chat</Trans> : <Trans>Bot</Trans>}
                </span>
              </span>
            </button>
          ))}
        </section>
      ) : null}

      {messageGroups.length ? (
        <section
          data-testid="search-section-messages"
          aria-labelledby="search-section-messages-title"
          className="flex flex-col gap-2"
        >
          <SectionTitle id="search-section-messages-title">
            <Trans>Chat history</Trans>
          </SectionTitle>
          {messageGroups.map((group) => {
            const isExpanded = expanded.has(group.conversationId);
            const shown = isExpanded ? group.hits : group.hits.slice(0, PREVIEW_COUNT);
            return (
              <div
                key={group.conversationId}
                data-testid={`search-group-${group.conversationId}`}
                className="rounded-xl border border-border/60 bg-card p-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
              >
                <div className="flex items-center gap-1.5 px-1">
                  <ResultAvatar
                    bot={group.kind === "group" ? undefined : botFor(group.botId, group.conversationId)}
                    isGroup={group.kind === "group"}
                    size={22}
                  />
                  <span
                    className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground"
                    dir="auto"
                  >
                    <HighlightedText text={group.title} query={query} />
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/80">
                    {formatHitTime(group.latestAt || group.hits[0]?.createdAt)}
                  </span>
                </div>
                <div className="mt-1 flex flex-col gap-0.5">
                  {shown.map((hit) => (
                    <button
                      key={searchHitListKey(hit)}
                      type="button"
                      title={cleanSnippet(hit.snippet)}
                      onClick={() => onSelect(hit)}
                      className="flex w-full rounded-lg px-1 py-1.5 text-start transition-colors hover:bg-accent/70"
                    >
                      <span
                        className="line-clamp-2 min-w-0 flex-1 break-words text-[12.5px] leading-[1.55] text-foreground/80"
                        dir="auto"
                      >
                        <HighlightedText text={cleanSnippet(hit.snippet)} query={query} />
                      </span>
                    </button>
                  ))}
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-border/50 px-1 pt-2">
                  <span className="min-w-0 text-[11px] text-muted-foreground">
                    <Trans>{group.total} matching messages</Trans>
                  </span>
                  {group.hits.length > PREVIEW_COUNT ? (
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.conversationId)}
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-primary transition-colors hover:bg-primary/10"
                    >
                      {isExpanded ? (
                        <Trans>Show less</Trans>
                      ) : (
                        <Trans>View all ({group.hits.length})</Trans>
                      )}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      {files.length ? (
        <section
          data-testid="search-section-files"
          aria-labelledby="search-section-files-title"
          className="flex flex-col gap-0.5"
        >
          <SectionTitle id="search-section-files-title">
            <Trans>Files</Trans>
          </SectionTitle>
          {files.map((hit) => (
            <button
              key={searchHitListKey(hit)}
              type="button"
              onClick={() => onSelect(hit)}
              className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-start transition-colors hover:bg-sidebar-accent"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                <FileText size={15} strokeWidth={1.8} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate text-[13px] font-medium text-foreground"
                  dir="auto"
                >
                  <HighlightedText text={hit.title} query={query} />
                </span>
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
                  <span className="truncate" dir="auto">
                    {hit.groupName ?? hit.botName}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground/80">
                    {formatHitTime(hit.createdAt)}
                  </span>
                </span>
              </span>
            </button>
          ))}
        </section>
      ) : null}
    </div>
  );
}
