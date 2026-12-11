import { SHARED_RULES_PREFERENCE, sharedRulesSection } from "@livingbot/contracts";
import { Button, Input, Spinner } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Pin,
  RotateCw,
  Search,
  Wrench,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import type { NativeContextPreview } from "../../../../packages/kernel-runtime/src/context-preview";
import type { WorkspaceFile } from "../../../../packages/workbench/src/workspaces";
import { useSharedRules } from "../lib/shared-rules";
import { errorText } from "../lib/user-error";
import { contextDocumentLabel, NativeContextDocument } from "./NativeContextDocument";
import { SkillDocumentView, skillRequest } from "./shell/skill-document";

type Skill = { name: string; description: string; location: string };
type Tool = { name: string; description?: string; parameters?: unknown };
type Entry = {
  id: string;
  title: string;
  note?: string;
  meta?: string;
  content?: string;
  preview?: string;
  source?: string;
  document?: NativeContextPreview["documents"][number];
  skill?: Skill;
  catalog?: Skill[];
  aggregate?: boolean;
  memory?: string;
  children?: Entry[];
};
type Section = { title: string; note: string; entries: Entry[] };
const prose = "whitespace-pre-wrap break-words font-mono text-[13px] leading-7";
const flatten = (entries: Entry[]): Entry[] =>
  entries.flatMap((entry) => [entry, ...flatten(entry.children ?? [])]);
const count = (n: number) => `${n.toLocaleString()} 字符`;
const sectionIcons = {
  每轮固定: Pin,
  随会话变化: Activity,
  按需读取: BookOpen,
  可用工具: Wrench,
};

function toolsIn(preview: string): Tool[] {
  const value: unknown = JSON.parse(preview);
  if (!Array.isArray(value) || value.some((item) => typeof item?.name !== "string"))
    throw new Error("工具清单格式不可读，请查看原始定义");
  return value as Tool[];
}

function EntryRow({ entry, onOpen }: { entry: Entry; onOpen(entry: Entry): void }) {
  return (
    <button
      type="button"
      data-context-id={entry.id}
      className="flex w-full items-center gap-3 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring active:bg-muted motion-reduce:transition-none"
      onClick={() => onOpen(entry)}
    >
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium leading-6">{entry.title}</span>
        {entry.note && (
          <span className="mt-0.5 block break-words text-xs leading-5 text-muted-foreground">
            {entry.note}
          </span>
        )}
        {entry.preview && (
          <span className="mt-1 line-clamp-2 block whitespace-pre-wrap break-words text-xs leading-5 text-foreground/80">
            {entry.preview}
          </span>
        )}
      </span>
      {entry.meta && (
        <span className="shrink-0 text-right text-xs leading-5 tabular-nums text-muted-foreground">
          {entry.meta}
        </span>
      )}
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

function EntryList({ entries, onOpen }: { entries: Entry[]; onOpen(entry: Entry): void }) {
  return (
    <div className="-mx-2 divide-y divide-border/50">
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} onOpen={onOpen} />
      ))}
    </div>
  );
}

function MemoryText({ botId, path }: { botId: string; path: string }) {
  const state = useQuery({
    queryKey: ["context-memory-document", botId, path],
    queryFn: () =>
      skillRequest<{ path: string; content: string }>(
        `/api/bots/${encodeURIComponent(botId)}/context-memory/document?${new URLSearchParams({ path })}`,
      ),
    retry: false,
  });
  if (state.isPending) return <Spinner aria-label="正在读取记忆" />;
  if (state.isError)
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p className="text-destructive">{errorText(state.error)}</p>
        <Button variant="outline" size="sm" onClick={() => void state.refetch()}>
          重新读取
        </Button>
      </div>
    );
  return <pre className={prose}>{state.data.content || "暂无内容"}</pre>;
}

/** Current configuration, grouped by loading behavior; it is not a past request trace. */
export function NativeContextOverview({
  botId,
  active = true,
  native,
  scratchpad,
  refreshing,
  refreshError,
  onRefresh,
  publicProfile,
}: {
  botId: string;
  active?: boolean;
  native: NativeContextPreview;
  scratchpad: string;
  refreshing: boolean;
  refreshError?: string;
  onRefresh(): Promise<unknown>;
  publicProfile?: ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Entry | null>(null);
  const [trail, setTrail] = useState<Entry[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const positions = useRef(new Map<string, number>());
  const lastOpened = useRef("");
  const memory = useQuery({
    queryKey: ["context-memory", botId],
    queryFn: () =>
      skillRequest<WorkspaceFile[]>(`/api/bots/${encodeURIComponent(botId)}/context-memory`),
    enabled: active,
    refetchOnMount: "always",
    retry: false,
  });
  const fixed = native.fixedContext;
  const rules = useSharedRules();
  const skills = fixed?.skillCatalog;
  let toolError = "";
  let tools: Tool[] = [];
  if (fixed) {
    try {
      tools = toolsIn(fixed.tools);
    } catch (error) {
      toolError = errorText(error);
    }
  }
  const documents: Entry[] = native.documents.map((doc) => ({
    id: `document:${doc.path}`,
    title: contextDocumentLabel(doc.name),
    note: `${doc.scope === "user" ? "工作区共享" : "Bot 私有"}${doc.shownChars === 0 ? " · 本次未加载" : " · 系统提示内含"}`,
    meta:
      doc.shownChars < doc.totalChars
        ? `${doc.shownChars.toLocaleString()} / ${doc.totalChars.toLocaleString()}`
        : count(doc.shownChars),
    content: doc.content,
    source: doc.path,
    document: doc,
  }));
  const skillEntries: Entry[] = (skills ?? []).map((skill) => ({
    id: `skill:${skill.location}`,
    title: skill.name,
    note: skill.description,
    meta: "全文按需",
    source: skill.location,
    skill,
  }));
  const memoryEntries: Entry[] = (memory.data ?? [])
    .filter(
      (file) => file.kind === "file" && !native.documents.some((doc) => doc.name === file.path),
    )
    .map((file) => ({
      id: `memory:${file.path}`,
      title: file.path,
      meta: "按需读取",
      source: file.path,
      memory: file.path,
    }));
  // The user's rules are appended to the system context on every turn, so they belong inside the
  // prompt this panel calls complete — listed separately they would read as a second system prompt.
  const rulesSection = sharedRulesSection({ [SHARED_RULES_PREFERENCE]: rules });
  const fixedEntries: Entry[] = [
    ...(fixed
      ? [
          {
            id: "system",
            title: "完整系统提示",
            note: "含系统规则、技能目录及工作区文档",
            meta: count(fixed.alwaysLoadedChars + rulesSection.length),
            content: rulesSection ? `${fixed.systemPrompt}\n\n${rulesSection}` : fixed.systemPrompt,
            aggregate: true,
          },
          {
            id: "catalog",
            title: "技能目录",
            note: "名称与说明常驻，技能全文按需读取",
            meta: skills ? `${skills.length} 项` : count(fixed.skillsPrompt.length),
            ...(skills ? { catalog: skills } : { content: fixed.skillsPrompt }),
          },
        ]
      : []),
    {
      id: "documents",
      title: "工作区文档",
      note: "查看加载片段、完整原文与编辑",
      meta: `${documents.length} 份`,
      children: documents,
    },
  ];
  const dynamic: Entry[] = [
    {
      id: "todos",
      title: "当前待办",
      note: "私聊中注入",
      meta: scratchpad ? "有待办" : "暂无待办",
      content: scratchpad || "暂无待办",
      preview: scratchpad,
    },
    ...(fixed?.prependContext
      ? [
          {
            id: "prepend",
            title: "前置上下文",
            note: "随会话与运行环境变化",
            content: fixed.prependContext,
            preview: fixed.prependContext,
          },
        ]
      : []),
    ...(fixed?.appendContext
      ? [
          {
            id: "append",
            title: "追加上下文",
            note: "随会话与运行环境变化",
            content: fixed.appendContext,
            preview: fixed.appendContext,
          },
        ]
      : []),
  ];
  const memoryEntry: Entry = {
    id: "memories",
    title: "记忆文档",
    meta: memory.isPending ? "读取中" : memory.isError ? "读取失败" : `${memoryEntries.length} 份`,
    note: "memory/ 中的长期笔记",
    children: memoryEntries,
  };
  const toolEntries: Entry[] = tools.map((tool, index) => ({
    id: `tool:${index}:${tool.name}`,
    title: tool.name,
    note: tool.description,
    content: JSON.stringify(tool, null, 2),
    meta: "可用",
  }));
  const sections: Section[] = [
    { title: "每轮固定", note: "系统提示内含项不重复计数", entries: fixedEntries },
    { title: "随会话变化", note: "待办与运行时注入", entries: dynamic },
    {
      title: "按需读取",
      note: "从当前 Bot 的实际目录读取",
      entries: [...skillEntries, memoryEntry],
    },
    {
      title: "可用工具",
      note: "提供定义不代表已调用",
      entries: fixed
        ? [
            {
              id: "tools",
              title: "工具清单",
              meta: toolError ? "查看原文" : `${tools.length} 个`,
              note: "名称、用途与参数",
              children: toolError ? undefined : toolEntries,
              content: toolError ? fixed.tools : undefined,
            },
          ]
        : [],
    },
  ];
  const allEntries = flatten(sections.flatMap((section) => section.entries));
  const current = selected && (allEntries.find((entry) => entry.id === selected.id) ?? selected);
  const term = search.trim().toLocaleLowerCase();
  const matches = (entry: Entry) =>
    [entry.title, entry.note, entry.source, entry.content]
      .filter(Boolean)
      .join("\n")
      .toLocaleLowerCase()
      .includes(term);
  const results = sections.map((section) => ({
    ...section,
    entries: term
      ? (() => {
          const found = flatten(section.entries).filter(matches);
          const specific = found.filter((entry) => !entry.aggregate);
          return specific.length ? specific : found;
        })()
      : section.entries,
  }));
  function rememberPosition() {
    let element = container.current?.parentElement;
    while (element) {
      if (/(auto|scroll)/.test(getComputedStyle(element).overflowY)) break;
      element = element.parentElement;
    }
    scroller.current = element ?? (document.scrollingElement as HTMLElement | null);
    positions.current.set(current?.id ?? "overview", scroller.current?.scrollTop ?? 0);
  }
  function open(entry: Entry) {
    rememberPosition();
    lastOpened.current = entry.id;
    setTrail(current ? [...trail, current] : []);
    setSelected(entry);
  }
  function back() {
    rememberPosition();
    lastOpened.current = current?.id ?? "";
    setSelected(trail.at(-1) ?? null);
    setTrail(trail.slice(0, -1));
  }
  useLayoutEffect(() => {
    const view = current?.id ?? "overview";
    if (scroller.current) scroller.current.scrollTop = positions.current.get(view) ?? 0;
    if (current) heading.current?.focus({ preventScroll: true });
    else
      container.current
        ?.querySelectorAll<HTMLButtonElement>("[data-context-id]")
        .forEach((button) => {
          if (button.dataset.contextId === lastOpened.current)
            button.focus({ preventScroll: true });
        });
  }, [current?.id]);
  async function refresh() {
    await Promise.all([onRefresh(), memory.refetch()]);
  }
  const memoryFailure = (
    <div role="alert" className="space-y-2 py-2 text-sm">
      <p className="text-destructive">记忆目录读取失败：{errorText(memory.error)}</p>
      <Button variant="outline" size="sm" onClick={() => void memory.refetch()}>
        重新读取
      </Button>
    </div>
  );
  return (
    <div ref={container} className="space-y-5" data-testid="loaded-context-panel">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">当前配置预览</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {fixed ? `系统提示 ${count(fixed.alwaysLoadedChars)}` : "工作区文档预览"}
            {fixed && (
              <span title="技能目录与工作区文档已包含；工具定义、对话、附件不计入此数">
                {" "}
                · 不重复计数
              </span>
            )}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={refreshing || editing}
          aria-label="刷新上下文"
          onClick={() => void refresh()}
        >
          <RotateCw className={`size-4 ${refreshing ? "motion-safe:animate-spin" : ""}`} />
        </Button>
      </header>
      {refreshError && (
        <p role="alert" className="text-xs leading-5 text-destructive">
          刷新失败，当前显示上次预览：{refreshError}
        </p>
      )}
      {current ? (
        <div
          key={current.id}
          className="space-y-4 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-1 motion-safe:duration-150"
          data-testid="context-detail"
        >
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 text-muted-foreground"
            disabled={editing}
            onClick={back}
          >
            <ArrowLeft className="size-3.5" />
            {trail.at(-1)?.title ?? "返回总览"}
          </Button>
          <div>
            <h3
              ref={heading}
              tabIndex={-1}
              className="break-words text-base font-medium leading-7 outline-none"
            >
              {current.title}
            </h3>
            {current.note && (
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{current.note}</p>
            )}
            {current.source && (
              <p className="mt-2 break-all font-mono text-xs leading-5 text-muted-foreground">
                {current.source}
              </p>
            )}
          </div>
          {editing && (
            <p className="text-xs text-muted-foreground">先保存或取消编辑，再返回总览。</p>
          )}
          {current.document ? (
            <NativeContextDocument
              botId={botId}
              document={current.document}
              onSaved={onRefresh}
              expanded
              onEditingChange={setEditing}
            />
          ) : current.catalog ? (
            current.catalog.length ? (
              <EntryList
                entries={current.catalog.map((skill) => ({
                  id: `catalog-skill:${skill.location}`,
                  title: skill.name,
                  note: skill.description,
                  meta: "全文按需",
                  source: skill.location,
                  skill,
                }))}
                onOpen={open}
              />
            ) : (
              <p className="text-sm text-muted-foreground">当前技能目录为空</p>
            )
          ) : current.skill ? (
            <SkillDocumentView
              identity={`${botId}:${current.skill.location}`}
              load={(path) =>
                skillRequest(
                  `/api/bots/${encodeURIComponent(botId)}/context-skills/document?${new URLSearchParams({ location: current.skill!.location, path })}`,
                )
              }
            />
          ) : current.memory ? (
            <MemoryText botId={botId} path={current.memory} />
          ) : current.children ? (
            current.id === "memories" && memory.isError ? (
              memoryFailure
            ) : current.id === "memories" && memory.isPending ? (
              <Spinner aria-label="正在读取记忆目录" />
            ) : current.children.length ? (
              <EntryList entries={current.children} onOpen={open} />
            ) : (
              <p className="text-sm text-muted-foreground">暂无内容</p>
            )
          ) : (
            <pre className={prose}>{current.content || "暂无内容"}</pre>
          )}
        </div>
      ) : (
        <div className="space-y-5 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150">
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground"
            />
            <Input
              ref={searchField}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="搜索上下文"
              placeholder="搜索名称、说明或已载入正文"
              className="h-10 pl-9 pr-9 text-sm"
            />
            {search && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="absolute right-1 top-1"
                aria-label="清空搜索"
                onClick={() => {
                  setSearch("");
                  searchField.current?.focus();
                }}
              >
                <X className="size-3.5" />
              </Button>
            )}
          </div>
          {term && (
            <p role="status" className="text-xs text-muted-foreground">
              {results.reduce((sum, section) => sum + section.entries.length, 0)} 项匹配 ·
              未读取的正文不参与搜索
            </p>
          )}
          {!fixed && (
            <p role="status" className="text-xs leading-5 text-muted-foreground">
              当前服务未提供完整系统提示，请刷新或更新客户端。
            </p>
          )}
          {results
            .filter((section) => !term || section.entries.length)
            .map((section) => {
              const Icon = sectionIcons[section.title as keyof typeof sectionIcons];
              const limited =
                !term && section.title === "按需读取" && !expanded && skillEntries.length > 4;
              const entries = limited
                ? [...skillEntries.slice(0, 4), memoryEntry]
                : section.entries;
              return (
                <section key={section.title} className="border-t border-border/60 pt-3">
                  <div className="mb-1 flex items-baseline justify-between gap-3">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                      {section.title}
                    </h3>
                    {section.title === "按需读取" && skills && (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {skills.length} 项技能
                      </span>
                    )}
                  </div>
                  <p className="mb-1 text-xs leading-5 text-muted-foreground">{section.note}</p>
                  <EntryList entries={entries} onOpen={open} />
                  {section.title === "按需读取" && !term && (
                    <>
                      {skills === undefined ? (
                        <p className="py-2 text-xs text-muted-foreground">
                          服务尚未提供可展开的技能清单，可在“技能目录”查看原文。
                        </p>
                      ) : (
                        skills.length === 0 && (
                          <p className="py-2 text-sm text-muted-foreground">当前技能目录为空</p>
                        )
                      )}
                      {skillEntries.length > 4 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-1 w-full text-muted-foreground"
                          aria-expanded={expanded}
                          onClick={() => setExpanded(!expanded)}
                        >
                          {expanded ? "收起技能列表" : `查看全部 ${skillEntries.length} 项技能`}
                        </Button>
                      )}
                      {memory.isError && memoryFailure}
                    </>
                  )}
                  {section.title === "可用工具" && !fixed && (
                    <p className="py-2 text-xs text-muted-foreground">当前服务未提供工具定义</p>
                  )}
                </section>
              );
            })}
          {publicProfile && !term && (
            <details
              className="border-t border-border/60 pt-3"
              data-testid="bot-collaboration-profile"
            >
              <summary className="cursor-pointer text-xs leading-6 text-muted-foreground">
                协作简介
              </summary>
              <div className="pt-3">{publicProfile}</div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
