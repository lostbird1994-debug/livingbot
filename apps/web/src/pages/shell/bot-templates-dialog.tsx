// 照抄 Orca 的 BotTemplatesDialog：盖在应用上的大对话框。左侧按分类分组的模板列表（搜索、分类 chips、
// 吸顶标题），右侧是选中模板的详情；对话框变窄时详情就地替换列表。「使用」打开新建对话框并预填，
// 在点创建之前不会建出任何东西。
import {
  BOT_CONNECTORS,
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATE_CATEGORY_LABELS,
  BOT_TEMPLATE_SKILL_LINES,
  type BotTemplate,
  type BotTemplateCategory,
  botTemplateGroups,
  botTemplateMatches,
} from "@livingbot/contracts";
import { BotAvatar, Button, Dialog, DialogContent, DialogTitle, Input } from "@livingbot/ui-web";
import {
  BookOpen,
  ChevronLeft,
  Clock,
  CodeXml,
  FileText,
  LayoutGrid,
  MessagesSquare,
  Plus,
  Rocket,
  Search,
  UserRoundCheck,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const DETAIL_COLUMN_MIN_WIDTH = 896;

const CATEGORY_ICONS: Record<BotTemplateCategory, typeof CodeXml> = {
  coding: CodeXml,
  releases: Rocket,
  support: MessagesSquare,
  planning: FileText,
  ops: Wrench,
  personal: UserRoundCheck,
};

const SECTION_TITLE = "mb-1.5 text-xs font-medium text-muted-foreground";

export function BotTemplatesDialog({
  initialTemplateId,
  onClose,
  onUse,
  onBlank,
}: {
  initialTemplateId?: string;
  onClose: () => void;
  /** Use a template: the caller opens the new-bot dialog over this one, prefilled. */
  onUse: (template: BotTemplate) => void;
  /** Start a blank bot, carrying a search that matched nothing as its purpose. */
  onBlank: (purpose?: string) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());

  const [picked, setPicked] = useState<string | null>(initialTemplateId ?? null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<BotTemplateCategory | null>(null);
  const [inPlace, setInPlace] = useState(false);

  const groups = useMemo(
    () =>
      botTemplateGroups(
        (template) =>
          (!category || template.category === category) && botTemplateMatches(template, query),
      ),
    [category, query],
  );
  const shown = useMemo(() => groups.flatMap((group) => group.templates), [groups]);
  const selected = shown.find((template) => template.id === picked) ?? shown[0] ?? null;

  useEffect(() => {
    const content = contentRef.current;
    if (!inPlace || !content) return;
    const observer = new ResizeObserver(() => {
      if (content.clientWidth >= DETAIL_COLUMN_MIN_WIDTH) setInPlace(false);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [inPlace]);

  function narrow(): boolean {
    return (contentRef.current?.clientWidth ?? 0) < DETAIL_COLUMN_MIN_WIDTH;
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (inPlace && narrow()) return;
    const typing = event.target === searchRef.current;
    if (event.key === "/" && !typing) {
      event.preventDefault();
      searchRef.current?.focus();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && selected) {
      event.preventDefault();
      const at = shown.indexOf(selected) + (event.key === "ArrowDown" ? 1 : -1);
      const next = shown[Math.max(0, Math.min(shown.length - 1, at))];
      if (next) {
        setPicked(next.id);
        if (!typing) rows.current.get(next.id)?.focus();
      }
    } else if (
      event.key === "Enter" &&
      selected &&
      !(event.target instanceof HTMLButtonElement) &&
      event.target !== searchRef.current
    ) {
      event.preventDefault();
      onUse(selected);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        ref={contentRef}
        showCloseButton={false}
        aria-describedby={undefined}
        data-testid="bot-templates-dialog"
        className="grid h-[min(760px,calc(100vh-2rem))] w-[min(1040px,calc(100vw-2rem))] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-none"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 border-b border-border py-3 pr-4 pl-6">
          <DialogTitle className="min-w-0 flex-1">Bot 模板</DialogTitle>
          <Button variant="outline" size="sm" onClick={() => onBlank()}>
            <Plus className="size-4" />
            空白 Bot
          </Button>
          <div className="mx-1 h-5 w-px bg-border/50" aria-hidden />
          <Button variant="ghost" size="icon-sm" aria-label="关闭" onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>
        <div className="flex min-h-0">
          <div className={`min-w-0 flex-1 ${inPlace ? "max-[56rem]:hidden" : ""}`}>
            <div className="flex h-full flex-col">
              <div className="shrink-0 px-6 pt-4 pb-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchRef}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && query) {
                        event.preventDefault();
                        event.stopPropagation();
                        setQuery("");
                      }
                    }}
                    placeholder="搜索模板"
                    aria-label="搜索模板"
                    className="pl-8"
                  />
                </div>
                <div className="-mx-1 mt-1 flex gap-1.5 overflow-x-auto p-1">
                  <button
                    type="button"
                    aria-pressed={category === null}
                    onClick={() => {
                      setCategory(null);
                      listRef.current?.scrollTo({ top: 0 });
                    }}
                    className={categoryChipClass(category === null)}
                  >
                    <LayoutGrid className="size-3" aria-hidden />
                    全部
                  </button>
                  {BOT_TEMPLATE_CATEGORIES.filter((option) =>
                    categoriesWithTemplates(option),
                  ).map((option) => {
                    const Icon = CATEGORY_ICONS[option];
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={category === option}
                        onClick={() => {
                          setCategory(option);
                          listRef.current?.scrollTo({ top: 0 });
                        }}
                        className={categoryChipClass(category === option)}
                      >
                        <Icon className="size-3" aria-hidden />
                        {BOT_TEMPLATE_CATEGORY_LABELS[option]}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
                {shown.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 px-6 pt-[12vh] text-center">
                    <p className="text-sm font-medium text-foreground">
                      {`没有匹配「${query.trim()}」的模板`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      新建一个空白 Bot，在第一次聊天里告诉它是做什么的。
                    </p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => onBlank(query.trim())}>
                        {`为「${query.trim()}」新建空白 Bot`}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setQuery("");
                          searchRef.current?.focus();
                        }}
                      >
                        清空搜索
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div role="listbox" aria-label="Bot 模板" className="px-6 pb-8">
                    {groups.map((group) => {
                      const Icon = CATEGORY_ICONS[group.category];
                      return (
                        <section
                          key={group.category}
                          role="group"
                          aria-label={BOT_TEMPLATE_CATEGORY_LABELS[group.category]}
                        >
                          <h2 className="sticky top-0 z-[5] flex items-center gap-1.5 bg-popover py-2 text-xs font-medium text-muted-foreground">
                            <Icon className="size-3 shrink-0" aria-hidden />
                            {BOT_TEMPLATE_CATEGORY_LABELS[group.category]}
                          </h2>
                          {group.templates.map((template) => {
                            const current = template.id === selected?.id;
                            return (
                              <div
                                key={template.id}
                                ref={(element) => {
                                  if (element) rows.current.set(template.id, element);
                                  else rows.current.delete(template.id);
                                }}
                                role="option"
                                aria-selected={current}
                                data-current={current}
                                data-testid={`bot-template-row-${template.id}`}
                                tabIndex={-1}
                                onClick={() => {
                                  setPicked(template.id);
                                  if (narrow()) setInPlace(true);
                                }}
                                onDoubleClick={() => onUse(template)}
                                className={`group -mx-2 flex cursor-default items-center gap-3 rounded-md px-2 py-2.5 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring ${
                                  current ? "bg-accent hover:bg-accent" : ""
                                }`}
                              >
                                <BotAvatar
                                  color={template.color}
                                  identity={template.id}
                                  size={32}
                                  avatarSet="organic"
                                />
                                <div className="min-w-0 flex-1">
                                  <span className="flex min-w-0 items-baseline gap-2">
                                    <span className="truncate text-sm font-medium text-foreground">
                                      {template.name}
                                    </span>
                                    {template.needsSetup ? (
                                      <span className="shrink-0 rounded-full border border-border px-1.5 text-[10px] text-muted-foreground">
                                        需要设置
                                      </span>
                                    ) : null}
                                  </span>
                                  <p className="truncate text-xs leading-5 text-muted-foreground">
                                    {template.line}
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  tabIndex={current ? 0 : -1}
                                  aria-label={`使用 ${template.name}`}
                                  className={current ? undefined : "invisible group-focus-within:visible"}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onUse(template);
                                  }}
                                >
                                  使用
                                </Button>
                              </div>
                            );
                          })}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
          {selected && inPlace ? (
            <div className="min-w-0 flex-1 min-[56rem]:hidden">
              <div className="flex h-full flex-col">
                <div className="shrink-0 px-4 pt-3">
                  <Button variant="ghost" size="sm" onClick={() => setInPlace(false)}>
                    <ChevronLeft />
                    全部模板
                  </Button>
                </div>
                <BotTemplateDetail template={selected} onUse={() => onUse(selected)} />
              </div>
            </div>
          ) : null}
          {selected ? (
            <aside className="hidden w-[32%] min-w-80 shrink-0 border-l border-border min-[56rem]:block">
              <div className="flex h-full flex-col">
                <BotTemplateDetail template={selected} onUse={() => onUse(selected)} />
              </div>
            </aside>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

let templatesByCategory: Map<BotTemplateCategory, number> | null = null;
function categoriesWithTemplates(category: BotTemplateCategory): boolean {
  if (!templatesByCategory) {
    templatesByCategory = new Map();
    for (const group of botTemplateGroups(() => true)) {
      templatesByCategory.set(group.category, group.templates.length);
    }
  }
  return (templatesByCategory.get(category) ?? 0) > 0;
}

function categoryChipClass(active: boolean): string {
  return `inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
    active
      ? "border-foreground/20 bg-accent text-foreground"
      : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground"
  }`;
}

function BotTemplateDetail({
  template,
  onUse,
}: {
  template: BotTemplate;
  onUse: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-4 border-b border-border px-6 pt-6 pb-5">
        <div className="flex items-center gap-3">
          <BotAvatar color={template.color} identity={template.id} size={56} avatarSet="organic" />
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
              <span className="truncate">{template.name}</span>
              {template.needsSetup ? (
                <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                  需要设置
                </span>
              ) : null}
            </h2>
            <p className="text-xs text-muted-foreground">
              {BOT_TEMPLATE_CATEGORY_LABELS[template.category]} · 内置官方模板
            </p>
          </div>
        </div>
        <p className="text-sm text-foreground">{template.line}</p>
        <Button type="button" onClick={onUse}>
          使用模板…
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pt-5 pb-6">
        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{template.name}</span>
            在它的聊天里
          </p>
          <p className="mt-1.5 text-sm text-foreground">{template.example[0]}</p>
          <p className="mt-1.5 text-sm text-foreground">{template.example[1]}</p>
        </div>
        <section>
          <h3 className={SECTION_TITLE}>它第一次会做什么</h3>
          <p className="text-sm text-foreground">{template.firstChat}</p>
        </section>
        {template.needsSetup ? (
          <section className="rounded-md border border-border bg-muted/40 p-3">
            <h3 className={SECTION_TITLE}>需要设置</h3>
            <p className="text-sm text-foreground">{template.needsSetup}</p>
          </section>
        ) : null}
        <section>
          <h3 className={SECTION_TITLE}>它自带什么</h3>
          <ul className="space-y-1.5 text-sm">
            {template.skills.map((skill) => (
              <li key={skill} className="flex items-start gap-2">
                <BookOpen className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                  <span className="font-mono text-xs text-foreground">{skill}</span>
                  <span className="block text-xs text-muted-foreground">
                    {BOT_TEMPLATE_SKILL_LINES[skill]}
                  </span>
                </span>
              </li>
            ))}
            {template.schedules.map((schedule) => (
              <li key={schedule.id} className="flex items-start gap-2">
                <Clock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                  {schedule.when}
                  <span className="block text-xs text-muted-foreground">
                    {schedule.what} · 默认关闭
                  </span>
                </span>
              </li>
            ))}
            {template.events.map((event) => (
              <li key={event.id} className="flex items-start gap-2">
                <Zap className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                  {event.trigger}
                  <span className="block text-xs text-muted-foreground">
                    {event.action} · 首次聊天里设置
                  </span>
                </span>
              </li>
            ))}
            {BOT_CONNECTORS.filter((kind) => template.connectors.includes(kind)).map((kind) => (
              <li key={kind} className="flex items-start gap-2">
                <span className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span>需要 {BOT_CONNECTOR_NAMES[kind]} · 首次聊天里设置</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
