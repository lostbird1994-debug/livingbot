import { ChatMarkdown } from "@livingbot/chat-ui/web";
import { INLINE_VISUAL_REFERENCE_EVENT } from "@livingbot/contracts";
import { Button, Input, NativeSelect, NativeSelectOption } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Search } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type {
  SkillDocument,
  SkillSummary,
} from "../../../../../packages/kernel-runtime/src/skill-documents";
import { LoadingState } from "../../components/ai/primitives";
import { localAbilityRequest } from "../../lib/local-abilities";
import { localConnection } from "../../lib/local-workbench";
import { PanelHeader } from "./panel-header";

export async function skillRequest<T>(path: string, input?: unknown): Promise<T> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return localAbilityRequest(connection)<T>(
    path,
    input === undefined ? undefined : { method: "POST", body: JSON.stringify(input) },
  );
}
export function SkillDocumentView({
  identity,
  load,
  onModify,
  variant = "section",
  leading,
}: {
  identity: string;
  load: (path: string) => Promise<SkillDocument | null>;
  onModify?: () => void;
  /** `page` is the panel's drill-down: the header owns the title, so no heading or rule here. */
  variant?: "section" | "page";
  /** Sits at the head of the document's meta row, before the file switcher. */
  leading?: ReactNode;
}) {
  const [path, setPath] = useState("SKILL.md");
  const state = useQuery({
    queryKey: ["skill-document", identity, path],
    queryFn: () => load(path),
    retry: false,
  });
  const page = variant === "page";
  return (
    <section className={page ? "space-y-4" : "space-y-4 border-t border-border pt-4"}>
      {page ? null : (
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">技能文档</h3>
          {onModify && (
            <Button variant="outline" size="sm" onClick={onModify}>
              让 Bot 修改
            </Button>
          )}
        </div>
      )}
      {state.isPending ? (
        <LoadingState label="正在读取技能文档" />
      ) : state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {String(state.error)}
        </p>
      ) : state.data ? (
        <>
          {page || state.data.files.length > 1 ? (
            <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              {leading}
              {/* Without a mark between them, the source reads as part of the file name. */}
              {leading && state.data.files.length > 1 ? (
                <span aria-hidden="true" className="text-muted-foreground/70">
                  ·
                </span>
              ) : null}
              {state.data.files.length > 1 && (
                <NativeSelect
                  aria-label="技能文件"
                  value={path}
                  onChange={(event) => setPath(event.target.value)}
                  className={
                    page
                      ? "[&_select]:h-7 [&_select]:w-fit [&_select]:field-sizing-content [&_select]:rounded-md [&_select]:border [&_select]:border-border/70 [&_select]:bg-muted/60 [&_select]:pl-2 [&_select]:pr-8 [&_select]:text-[12px] [&_select]:text-muted-foreground [&_select]:hover:bg-muted"
                      : undefined
                  }
                >
                  {state.data.files.map((file) => (
                    <NativeSelectOption key={file} value={file}>
                      {file}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </div>
          ) : null}
          <div className="min-w-0 overflow-x-auto text-sm text-pretty">
            {path.toLowerCase().endsWith(".md") ? (
              <ChatMarkdown>
                {state.data.content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")}
              </ChatMarkdown>
            ) : (
              <pre className="whitespace-pre-wrap break-words">{state.data.content}</pre>
            )}
          </div>
          {(state.data.content.startsWith("---\n") ||
            state.data.skill.source === "openclaw-workshop") && (
            <div className="space-y-3 border-t border-border/60 pt-3">
              {state.data.skill.source === "openclaw-workshop" && (
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] text-muted-foreground [&::-webkit-details-marker]:hidden">
                    <ChevronRight
                      size={14}
                      aria-hidden="true"
                      className="shrink-0 text-muted-foreground/60 transition-transform group-open:rotate-90"
                    />
                    变更记录
                  </summary>
                  {state.data.changes.length ? (
                    state.data.changes.map((change, index) => (
                      <p key={index} className="mt-2 text-[12px] text-muted-foreground">
                        {change.at ? new Date(change.at).toLocaleString() : ""} {change.kind}{" "}
                        {change.reason}
                      </p>
                    ))
                  ) : (
                    <p className="mt-2 text-[12px] text-muted-foreground">暂无变更记录</p>
                  )}
                </details>
              )}
              {state.data.content.startsWith("---\n") && (
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] text-muted-foreground [&::-webkit-details-marker]:hidden">
                    <ChevronRight
                      size={14}
                      aria-hidden="true"
                      className="shrink-0 text-muted-foreground/60 transition-transform group-open:rotate-90"
                    />
                    文档元数据
                  </summary>
                  <pre className="mt-2 whitespace-pre-wrap text-[12px] text-muted-foreground">
                    {state.data.content.split("---")[1]}
                  </pre>
                </details>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">暂无文档</p>
      )}
    </section>
  );
}

const WORKSHOP = "openclaw-workshop";
const sourceLabel = (source: string) => (source === WORKSHOP ? "系统沉淀" : "主动沉淀");

export type SkillGroupView = {
  key: string;
  label: string;
  emptyHint: string;
  items: SkillSummary[];
};

/**
 * The bot's skills as a directory, not a stack of cards: one row per skill, its subject line
 * readable in full. The Chinese heading from SKILL.md is the visible name; the kebab identifier
 * stays on the button's tooltip and in the detail page, and the sentence under the title keeps
 * the trigger condition whole.
 */
export function SkillsIndex({
  groups,
  onOpen,
  term,
  onTermChange,
}: {
  groups: readonly SkillGroupView[];
  onOpen: (skill: SkillSummary) => void;
  /** Given a handler, the directory carries its own filter above the groups. */
  term?: string;
  onTermChange?: (next: string) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-[620px]">
      {onTermChange ? (
        <div className="relative mb-4">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="搜索技能"
            placeholder="搜索技能"
            value={term ?? ""}
            onChange={(event) => onTermChange(event.target.value)}
            className="h-8 rounded-md border-transparent bg-muted/60 ps-8 text-[13px]"
          />
        </div>
      ) : null}
      <div className="space-y-7">
        {groups.length === 0 ? (
          <p className="text-[13px] leading-[1.55] text-muted-foreground">没有找到相关技能</p>
        ) : null}
        {groups.map((group) => (
          <section key={group.key}>
            <h3 className="flex items-baseline gap-1.5 pb-1 text-[12px] font-medium text-foreground">
              {group.label}
              {/* A count of zero only repeats what the hint below already says. */}
              {group.items.length ? (
                <span className="font-normal tabular-nums text-muted-foreground">
                  {group.items.length}
                </span>
              ) : null}
            </h3>
            {group.items.length ? (
              <ul className="-mx-2">
                {group.items.map((item) => (
                  <li key={item.key}>
                    <button
                      type="button"
                      title={item.name}
                      onClick={() => onOpen(item)}
                      className="group/row relative block w-full rounded-lg px-2 py-2.5 text-start transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <span className="block truncate text-[13px] font-medium leading-5 text-foreground">
                        {item.title ?? item.name}
                      </span>
                      {item.description ? (
                        <span className="mt-0.5 block pe-6 text-[12.5px] leading-[1.55] text-muted-foreground">
                          {item.description}
                        </span>
                      ) : null}
                      <ChevronRight
                        size={14}
                        aria-hidden="true"
                        className="absolute end-1.5 top-1/2 -translate-y-1/2 text-muted-foreground/40 transition-colors group-hover/row:text-muted-foreground"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] leading-[1.55] text-muted-foreground">{group.emptyHint}</p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

/** One skill, filling the panel: the way back, what it is, and its document. */
export function SkillPage({
  skill,
  onBack,
  load,
  onModify,
}: {
  skill: SkillSummary;
  onBack: () => void;
  load: (path: string) => Promise<SkillDocument | null>;
  onModify?: () => void;
}) {
  return (
    <div>
      <PanelHeader
        inset
        onBack={onBack}
        title={skill.title ?? skill.name}
        actions={
          onModify ? (
            <Button
              variant="outline"
              size="sm"
              onClick={onModify}
              className="shrink-0 px-2 text-[12.5px] text-foreground"
            >
              让 Bot 修改
            </Button>
          ) : null
        }
      />
      <div className="mx-auto w-full max-w-[620px] pt-4 pb-4">
        <SkillDocumentView
          key={skill.key}
          identity={skill.key}
          load={load}
          variant="page"
          leading={<span className="shrink-0">{sourceLabel(skill.source)}</span>}
        />
      </div>
    </div>
  );
}

/** The panel scrolls, not this list, so a drill-down has to borrow its scroller. */
function scrollParentOf(node: HTMLElement | null) {
  for (let el = node?.parentElement ?? null; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if (overflow === "auto" || overflow === "scroll") return el;
  }
  return null;
}

function matches(item: SkillSummary, query: string) {
  return `${item.title ?? ""} ${item.name} ${item.description}`
    .toLocaleLowerCase()
    .includes(query);
}

export function ExclusiveSkills({ botId }: { botId: string }) {
  const state = useQuery({
    queryKey: ["exclusive-skills", botId],
    queryFn: () => skillRequest<SkillSummary[]>(`/api/bots/${encodeURIComponent(botId)}/skills`),
    retry: false,
  });
  const [openKey, setOpenKey] = useState<string>();
  const [term, setTerm] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const restoreScroll = useRef(false);
  const skills = state.data ?? [];
  const open = skills.find((item) => item.key === openKey);

  // Opening starts the document at its top; coming back puts the list where the reader left it.
  useEffect(() => {
    const scroller = scrollParentOf(root.current);
    if (!scroller) return;
    if (openKey) {
      scroller.scrollTop = 0;
    } else if (restoreScroll.current) {
      scroller.scrollTop = listScroll.current;
      restoreScroll.current = false;
    }
  }, [openKey]);

  function show(skill: SkillSummary) {
    listScroll.current = scrollParentOf(root.current)?.scrollTop ?? 0;
    restoreScroll.current = true;
    setOpenKey(skill.key);
  }

  if (open) {
    return (
      <SkillPage
        skill={open}
        onBack={() => setOpenKey(undefined)}
        load={(path) =>
          skillRequest<SkillDocument>(
            `/api/bots/${encodeURIComponent(botId)}/skills/document?key=${encodeURIComponent(open.key)}&path=${encodeURIComponent(path)}`,
          )
        }
        onModify={() =>
          window.dispatchEvent(
            new CustomEvent(INLINE_VISUAL_REFERENCE_EVENT, {
              detail: {
                text: `请修改我的专属技能「${open.name}」（${open.source}，${open.key}）。${open.source === WORKSHOP ? "请通过 Workshop 接口修改并保留版本历史。" : "请修改工作区 skills 中的对应技能。"}修改要求：`,
              },
            }),
          )
        }
      />
    );
  }

  const query = term.trim().toLocaleLowerCase();
  const searching = Boolean(query);
  const groups: SkillGroupView[] = [
    {
      key: "workshop",
      label: "系统沉淀",
      emptyHint: "系统还没有沉淀技能。",
      items: skills.filter(
        (item) => item.source === WORKSHOP && (!searching || matches(item, query)),
      ),
    },
    {
      key: "own",
      label: "主动沉淀",
      emptyHint: "这个 Bot 还没总结出自己的技能。",
      items: skills.filter(
        (item) => item.source !== WORKSHOP && (!searching || matches(item, query)),
      ),
    },
  ];
  const visible = searching ? groups.filter((group) => group.items.length) : groups;

  const filtered = skills.length >= 8;
  return (
    // The panel's own bottom padding is 17px; a scrolled-to-end list needs a little more than that
    // so the last row does not read as cut off.
    <div ref={root} className="pt-4 pb-4">
      {state.isPending && <LoadingState label="正在读取专属技能" />}
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {String(state.error)}
        </p>
      )}
      {state.data && (
        <SkillsIndex
          groups={visible}
          onOpen={show}
          {...(filtered ? { term, onTermChange: setTerm } : {})}
        />
      )}
    </div>
  );
}
