import type { ContextSourceRef, MentionRef } from "@livingbot/contracts";
import { LinkifiedText } from "@livingbot/chat-ui/web";
import type { BotAvatarSet } from "@livingbot/contracts";
import { BotAvatar, cn, resolvePersonaColorDef } from "@livingbot/ui-web";
import { UserRound } from "lucide-react";
import { Fragment } from "react";
import { SOURCE_KINDS } from "../warehouse/format";
import type { SourceKind } from "../warehouse/types";
import { MentionKindIcon } from "./composer-mentions";

export type UserMessageBotMention = { id: string; name: string };
export type UserMessageBotVisual = { color: string; avatarSet?: BotAvatarSet };

type Segment =
  | { kind: "text"; text: string }
  | { kind: "mention"; id: string; name: string; ref?: MentionRef };

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Split a user message into plain text and the @names it contains: Bots keep their avatar
 * and colour, other things (routines, connectors, files, outputs, everyone) draw as pills.
 * Longest names win so "@Research Bot" is not cut short by "@Research".
 */
export function splitUserMessageMentions(
  text: string,
  mentions: readonly UserMessageBotMention[] = [],
  refs: readonly MentionRef[] = [],
): Segment[] {
  type Token = { name: string; id: string; ref?: MentionRef };
  const byName = new Map<string, Token>();
  for (const mention of mentions) {
    const name = mention.name.trim();
    if (name && !byName.has(name)) byName.set(name, { name, id: mention.id });
  }
  for (const ref of refs) {
    const name = ref.name.trim();
    if (name && !byName.has(name)) byName.set(name, { name, id: ref.id ?? "", ref });
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  if (!names.length) return [{ kind: "text", text }];
  const pattern = new RegExp(`@(?:${names.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_-])`, "gu");
  const segments: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ kind: "text", text: text.slice(last, index) });
    const name = match[0].slice(1);
    const token = byName.get(name);
    segments.push({
      kind: "mention",
      id: token?.id ?? "",
      name,
      ...(token?.ref ? { ref: token.ref } : {}),
    });
    last = index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

/** A bot named with @ inside a user bubble: its avatar and colour, clickable when the bot is known. */
function UserBotMention({
  id,
  name,
  visual,
  onOpenBot,
}: {
  id: string;
  name: string;
  visual?: UserMessageBotVisual;
  onOpenBot?: (botId: string) => void;
}) {
  const color = visual?.color;
  const content = (
    <>
      <span className="self-center">
        {color ? (
          <BotAvatar
            avatarSet={visual.avatarSet}
            color={color}
            identity={id || name}
            size={16}
          />
        ) : (
          <UserRound className="size-3.5 text-muted-foreground" aria-hidden="true" />
        )}
      </span>
      <span
        dir="auto"
        className="font-medium"
        style={color ? { color: resolvePersonaColorDef(id || name, color).light } : undefined}
      >
        @{name}
      </span>
    </>
  );
  if (id && onOpenBot) {
    return (
      <button
        type="button"
        data-testid="bot-mention"
        onClick={() => onOpenBot(id)}
        className="-mx-1 inline-flex items-baseline gap-1 rounded-md px-1 align-baseline transition-colors hover:bg-background/40"
      >
        {content}
      </button>
    );
  }
  return (
    <span data-testid="bot-mention" className="inline-flex items-baseline gap-1">
      {content}
    </span>
  );
}

/**
 * A non-Bot @ reference inside a user bubble: a quiet pill mixed from the bubble's own text
 * colour, with the same type icon the composer picker shows.
 */
function UserRefMention({ mention }: { mention: MentionRef }) {
  return (
    <span
      data-testid="mention-ref"
      data-mention-kind={mention.kind}
      title={`@${mention.name}`}
      className="mx-px inline-flex max-w-full items-center gap-1 rounded-md bg-current/[0.12] px-1.5 py-px align-baseline font-medium leading-[1.45] whitespace-nowrap"
    >
      <MentionKindIcon
        kind={mention.kind}
        name={mention.name}
        fileKind={mention.fileKind}
        mimeType={mention.mimeType}
        size={13}
        className="translate-y-[1px] text-current opacity-[0.72]"
      />
      <span dir="auto" className="min-w-0 truncate">
        @{mention.name}
      </span>
    </span>
  );
}

/**
 * The body of a user bubble: plain text stays literal (no markdown) and links stay clickable,
 * while @Bot names are drawn with their avatar and colour and other @ references as pills.
 */
export function UserMessageText({
  text,
  mentions,
  mentionRefs,
  resolveBot,
  onOpenBot,
}: {
  text: string;
  mentions?: readonly UserMessageBotMention[];
  mentionRefs?: readonly MentionRef[];
  resolveBot?: (botId: string) => UserMessageBotVisual | undefined;
  onOpenBot?: (botId: string) => void;
}) {
  if (!mentions?.length && !mentionRefs?.length) return <LinkifiedText>{text}</LinkifiedText>;
  return (
    <>
      {splitUserMessageMentions(text, mentions, mentionRefs).map((segment, index) =>
        segment.kind === "text" ? (
          <Fragment key={index}>
            <LinkifiedText>{segment.text}</LinkifiedText>
          </Fragment>
        ) : segment.ref ? (
          <UserRefMention key={index} mention={segment.ref} />
        ) : (
          <UserBotMention
            key={index}
            id={segment.id}
            name={segment.name}
            visual={segment.id ? resolveBot?.(segment.id) : undefined}
            onOpenBot={onOpenBot}
          />
        ),
      )}
    </>
  );
}

/**
 * The 资料仓库 sources a user message quoted. It sits above the bubble as quiet metadata,
 * like the reply line, so it never reads as a button that does nothing. A long name keeps
 * its full text in the hover title because it truncates in place.
 */
export function UserMessageContextSources({
  sources,
  className,
}: {
  sources: readonly ContextSourceRef[];
  className?: string;
}) {
  if (!sources.length) return null;
  return (
    <div data-testid="message-context-sources" className={cn("flex justify-end", className)}>
      <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
        {sources.map((source) => {
          const visual =
            source.kind && source.kind in SOURCE_KINDS
              ? SOURCE_KINDS[source.kind as SourceKind]
              : undefined;
          const Icon = visual?.icon;
          return (
            <span
              key={source.id}
              data-testid="message-context-source"
              title={source.title}
              dir="auto"
              className="inline-flex min-w-0 max-w-full items-center gap-1"
            >
              {Icon ? (
                <Icon
                  size={12}
                  strokeWidth={1.8}
                  aria-hidden="true"
                  className="shrink-0 opacity-70"
                />
              ) : null}
              <span className="truncate">{source.title}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
