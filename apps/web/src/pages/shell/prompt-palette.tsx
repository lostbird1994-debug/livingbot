import { t } from "@lingui/core/macro";
import { toast } from "@livingbot/ui-web";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { sortPrompts, type Prompt } from "../../../../../packages/workbench/src/prompts.ts";
import { promptsApi } from "../../lib/prompts-api";
import {
  OPEN_PROMPT_PALETTE_EVENT,
  dispatchInsertPrompt,
  type PromptPaletteOpenDetail,
} from "../../lib/prompt-events";
import { isApplePlatform } from "./shell-shortcuts";

type EditorState =
  | { mode: "new" }
  | { mode: "edit"; prompt: Prompt }
  | { mode: "paste"; body: string };

type UndoState = { prompt: Prompt };

type HoverPreview = {
  prompt: Prompt;
  top: number;
  left: number;
  width: number;
  maxHeight: number;
};

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function preview(text: string, max = 48) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function tileColor(name: string) {
  const palette = [
    "#7c9bd6",
    "#83b18e",
    "#d3a564",
    "#a58bd0",
    "#d38b9c",
    "#7bb8b6",
    "#9aa3b2",
    "#c3a65c",
  ];
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return palette[hash % palette.length]!;
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  const index = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-amber-200/80 px-0.5 text-inherit dark:bg-amber-500/30">
        {text.slice(index, index + needle.length)}
      </mark>
      {text.slice(index + needle.length)}
    </>
  );
}

/** 把正文放进剪贴板；没有 Clipboard API 时退回 execCommand。 */
async function copyToClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  try {
    document.execCommand("copy");
  } finally {
    document.body.removeChild(field);
  }
}

/**
 * 提示词库的全部界面：⌥⌘P 呼出的半透明面板、新建/编辑小窗、右键菜单。
 * 挂在 Shell 上一份；任何界面通过 `openPromptPalette()` 打开它。
 */
export function PromptPaletteHost() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [ctx, setCtx] = useState<{ prompt: Prompt; x: number; y: number } | null>(null);
  const [hover, setHover] = useState<HoverPreview | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveHint = isApplePlatform() ? "⌘⏎" : "Ctrl+Enter";

  const refresh = useCallback(async () => {
    try {
      const list = await promptsApi.list();
      setPrompts(list);
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoaded(true);
    }
  }, []);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const sorted = sortPrompts(prompts);
    if (!needle) return sorted;
    return sorted.filter(
      (prompt) =>
        prompt.name.toLowerCase().includes(needle) || prompt.body.toLowerCase().includes(needle),
    );
  }, [prompts, query]);

  useEffect(() => {
    if (active >= results.length) setActive(Math.max(0, results.length - 1));
  }, [results.length, active]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  /* 打开面板 / 直接新建 / 预填正文（来自「存为提示词」提示或命令行）。 */
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = ((event as CustomEvent<PromptPaletteOpenDetail>).detail ??
        {}) as PromptPaletteOpenDetail;
      if (detail.mode === "new") {
        setOpen(false);
        openEditor({ mode: "new" });
        return;
      }
      if (detail.mode === "paste" && detail.body) {
        setOpen(false);
        openEditor({ mode: "paste", body: detail.body });
        return;
      }
      setQuery("");
      setActive(0);
      setCtx(null);
      setOpen(true);
      void refresh();
    };
    window.addEventListener(OPEN_PROMPT_PALETTE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PROMPT_PALETTE_EVENT, onOpen);
    // openEditor 只用 setState，闭包稳定。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  /* 编辑器打开时把光标放到该在的框里。 */
  useEffect(() => {
    if (!editor) return;
    const frame = requestAnimationFrame(() => {
      if (editor.mode === "paste") nameRef.current?.focus();
      else if (editor.mode === "edit") bodyRef.current?.focus();
      else nameRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [editor]);

  /* 右键菜单：点到别处、按 Esc、窗口变化都收起。 */
  useEffect(() => {
    if (!ctx) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-prompt-ctx-menu]")) return;
      setCtx(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      setCtx(null);
    };
    const onResize = () => setCtx(null);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
    };
  }, [ctx]);

  useEffect(
    () => () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );

  /** 悬停预览：贴着面板外侧显示整条提示词，面板里放不下就翻到左边。 */
  function showHoverPreview(prompt: Prompt, element: HTMLElement) {
    const itemRect = element.getBoundingClientRect();
    const box = (element.closest('[role="dialog"]') as HTMLElement | null)?.getBoundingClientRect() ?? itemRect;
    const margin = 12;
    const width = Math.max(260, Math.min(380, window.innerWidth - margin * 2));
    const right = box.right + margin + width <= window.innerWidth - 8;
    const left = right ? box.right + margin : Math.max(8, box.left - margin - width);
    const maxHeight = Math.max(160, Math.min(440, window.innerHeight - margin * 2));
    const top = Math.max(margin, Math.min(itemRect.top - 10, window.innerHeight - maxHeight - margin));
    cancelHoverClear();
    setHover({ prompt, top, left, width, maxHeight });
  }

  function cancelHoverClear() {
    if (hoverTimer.current) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }

  function clearHoverPreview() {
    cancelHoverClear();
    setHover((current) => (current ? null : current));
  }

  /** 鼠标从条目移到旁边的预览卡要跨过一道缝，留一点时间再收起，不要半路闪掉。 */
  function scheduleHoverClear() {
    cancelHoverClear();
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      setHover(null);
    }, 180);
  }

  function closePalette() {
    setOpen(false);
    setCtx(null);
    clearHoverPreview();
  }

  function openEditor(next: EditorState) {
    setCtx(null);
    clearHoverPreview();
    setEditor(next);
    if (next.mode === "edit") {
      setDraftName(next.prompt.name);
      setDraftBody(next.prompt.body);
    } else if (next.mode === "paste") {
      setDraftName("");
      setDraftBody(next.body);
    } else {
      setDraftName("");
      setDraftBody("");
    }
  }

  function closeEditor() {
    if (saving) return;
    setEditor(null);
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }

  function insertPrompt(prompt: Prompt, direct = false) {
    dispatchInsertPrompt(prompt.body, direct);
    setOpen(false);
    setCtx(null);
    clearHoverPreview();
    toast.success(direct ? t`已填入并发送` : t`已填入，可继续补充或直接发送`);
    void promptsApi
      .countUse(prompt.id)
      .then((updated) =>
        setPrompts((current) =>
          current.map((item) => (item.id === updated.id ? updated : item)),
        ),
      )
      .catch(() => undefined);
  }

  async function saveEditor() {
    if (!editor || saving) return;
    const body = draftBody.trim();
    if (!body) {
      toast.error(t`正文还没写，写点内容再保存`);
      bodyRef.current?.focus();
      return;
    }
    const name = draftName.trim();
    setSaving(true);
    try {
      if (editor.mode === "edit") {
        const updated = await promptsApi.update(editor.prompt.id, { name, body });
        setPrompts((current) =>
          current.map((item) => (item.id === updated.id ? updated : item)),
        );
        toast.success(t`已保存「${updated.name}」`);
      } else {
        const created = await promptsApi.create(name ? { name, body } : { body });
        setPrompts((current) => [created, ...current.filter((item) => item.id !== created.id)]);
        toast.success(t`已保存「${created.name}」`);
      }
      setEditor(null);
      void refresh();
      if (open) requestAnimationFrame(() => inputRef.current?.focus());
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  function deletePrompt(prompt: Prompt) {
    setCtx(null);
    setPrompts((current) => current.filter((item) => item.id !== prompt.id));
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ prompt });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
    void promptsApi.remove(prompt.id).catch((cause) => {
      toast.error(errorText(cause));
      void refresh();
    });
  }

  async function undoDelete() {
    const pending = undo;
    if (!pending) return;
    setUndo(null);
    if (undoTimer.current) {
      clearTimeout(undoTimer.current);
      undoTimer.current = null;
    }
    try {
      let restored = await promptsApi.create({
        name: pending.prompt.name,
        body: pending.prompt.body,
      });
      if (pending.prompt.pinned) {
        restored = await promptsApi.update(restored.id, { pinned: true });
      }
      setPrompts((current) => [restored, ...current.filter((item) => item.id !== restored.id)]);
      toast.success(t`已恢复「${restored.name}」`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function togglePin(prompt: Prompt) {
    setCtx(null);
    try {
      const updated = await promptsApi.update(prompt.id, { pinned: !prompt.pinned });
      setPrompts((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      toast.success(updated.pinned ? t`已置顶，排到面板最前` : t`已取消置顶`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function copyBody(prompt: Prompt) {
    setCtx(null);
    try {
      await copyToClipboard(prompt.body);
      toast.success(t`已复制正文`);
    } catch {
      toast.error(t`复制失败`);
    }
  }

  function onPaletteKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length) setActive((active + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length) setActive((active - 1 + results.length) % results.length);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (ctx) setCtx(null);
      else closePalette();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = results[active];
      if (target) {
        insertPrompt(target, event.metaKey || event.ctrlKey);
        return;
      }
      const typed = query.trim();
      if (typed) openEditor({ mode: "paste", body: typed });
    }
  }

  return (
    <>
      {open ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/25 p-6 backdrop-blur-md"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closePalette();
          }}
        >
          <div
            role="dialog"
            aria-label={t`提示词库`}
            className="w-[min(580px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-border bg-popover/85 shadow-2xl backdrop-blur-2xl"
          >
            <div className="flex items-center gap-2.5 border-b border-border px-4 py-3.5">
              <Search size={17} strokeWidth={1.9} className="shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                autoComplete="off"
                spellCheck={false}
                aria-label={t`搜索提示词`}
                placeholder={t`搜提示词，按名字或正文都可以`}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={onPaletteKeyDown}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground"
              />
              <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                Esc
              </kbd>
            </div>

            <div
              role="listbox"
              aria-label={t`提示词`}
              className="rk-thin-scroll max-h-[336px] overflow-y-auto p-1.5"
              onScroll={clearHoverPreview}
            >
              {!loaded && prompts.length === 0 ? (
                <div className="px-4 py-8 text-center text-[13px] text-muted-foreground">
                  {t`正在读取提示词…`}
                </div>
              ) : error && prompts.length === 0 ? (
                <div className="px-4 py-8 text-center text-[13px] text-muted-foreground">
                  <div>{t`读取提示词失败：${error}`}</div>
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="mt-2 rounded-md px-2 py-1 text-primary hover:bg-accent"
                  >
                    {t`重试`}
                  </button>
                </div>
              ) : results.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <div className="text-[13.5px] text-foreground">
                    {query.trim()
                      ? t`没有匹配「${query.trim()}」的提示词`
                      : t`提示词库还是空的`}
                  </div>
                  <div className="mt-1.5 text-xs text-muted-foreground">
                    {query.trim()
                      ? t`回车就能把这段话存成一条新提示词`
                      : t`去 设置 → 提示词库 新建，或把一段话贴进搜索框回车存`}
                  </div>
                  {query.trim() ? (
                    <button
                      type="button"
                      onClick={() => openEditor({ mode: "paste", body: query.trim() })}
                      className="mt-3.5 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
                    >
                      {t`存为提示词「${preview(query.trim(), 14)}」`}
                    </button>
                  ) : null}
                </div>
              ) : (
                results.map((prompt, index) => {
                  const selected = index === active;
                  return (
                    <div
                      key={prompt.id}
                      role="option"
                      aria-selected={selected}
                      data-testid="prompt-palette-item"
                      onMouseEnter={(event) => {
                        setActive(index);
                        showHoverPreview(prompt, event.currentTarget);
                      }}
                      onMouseLeave={scheduleHoverClear}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => insertPrompt(prompt)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        clearHoverPreview();
                        setCtx({ prompt, x: event.clientX, y: event.clientY });
                      }}
                      className={`group flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors ${
                        selected ? "bg-primary/10" : "hover:bg-accent/60"
                      }`}
                    >
                      <span
                        aria-hidden
                        className="grid size-7 shrink-0 place-items-center rounded-lg text-[12px] font-semibold text-white"
                        style={{ background: tileColor(prompt.name) }}
                      >
                        {Array.from(prompt.name)[0] ?? "词"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-[13.5px] font-medium text-foreground">
                          <span className="truncate">
                            <Highlighted text={prompt.name} query={query} />
                          </span>
                          {prompt.pinned ? (
                            <span className="shrink-0 rounded-[5px] bg-amber-100 px-1.5 py-px text-[10.5px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                              {t`置顶`}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {preview(prompt.body, 46)}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground/80">
                        {t`用过 ${prompt.uses} 次`}
                      </span>
                      <button
                        type="button"
                        aria-label={t`更多操作`}
                        title={t`编辑 / 删除`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          clearHoverPreview();
                          const rect = event.currentTarget.getBoundingClientRect();
                          setCtx({ prompt, x: rect.left - 140, y: rect.bottom + 6 });
                        }}
                        className="grid size-6 shrink-0 place-items-center rounded-md text-sm leading-none text-muted-foreground opacity-0 transition-opacity hover:bg-accent group-hover:opacity-100 aria-expanded:opacity-100"
                      >
                        ⋯
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {undo ? (
              <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/60 px-3.5 py-2 text-xs text-muted-foreground">
                <span className="truncate">{t`已删除「${undo.prompt.name}」`}</span>
                <button
                  type="button"
                  onClick={() => void undoDelete()}
                  className="shrink-0 rounded-md px-2 py-0.5 font-medium text-primary hover:bg-accent"
                >
                  {t`撤销`}
                </button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-3.5 py-2 text-[11.5px] text-muted-foreground">
              <span>
                {t`↑↓ 选择　⏎ 填入输入框　${saveHint} 直接发送　右键 编辑/删除`}
              </span>
              {results.length ? <span>{t`${results.length} 条`}</span> : null}
            </div>
          </div>
        </div>
      ) : null}

      {open && hover ? (
        <div
          role="tooltip"
          data-testid="prompt-palette-preview"
          className="fixed z-[85] rounded-2xl border border-border bg-popover/95 p-4 shadow-2xl backdrop-blur-2xl"
          style={{ top: hover.top, left: hover.left, width: hover.width }}
          onMouseEnter={cancelHoverClear}
          onMouseLeave={scheduleHoverClear}
        >
          <div className="flex items-start gap-2.5">
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-lg text-[12px] font-semibold text-white"
              style={{ background: tileColor(hover.prompt.name) }}
            >
              {Array.from(hover.prompt.name)[0] ?? "词"}
            </span>
            <div className="min-w-0 flex-1">
              <div className="break-words text-[13.5px] font-semibold leading-snug text-foreground">
                {hover.prompt.name}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                {hover.prompt.pinned ? (
                  <span className="rounded-[5px] bg-amber-100 px-1.5 py-px font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                    {t`置顶`}
                  </span>
                ) : null}
                <span>{t`用过 ${hover.prompt.uses} 次`}</span>
                <span>{t`${hover.prompt.body.length} 字`}</span>
              </div>
            </div>
          </div>
          <div
            className="rk-thin-scroll mt-3 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground/90"
            style={{ maxHeight: Math.max(120, hover.maxHeight - 104), overflowY: "auto" }}
          >
            {hover.prompt.body}
          </div>
        </div>
      ) : null}

      {ctx ? (
        <div
          data-prompt-ctx-menu
          role="menu"
          className="fixed z-[95] min-w-[172px] rounded-xl border border-border bg-popover/95 p-1.5 shadow-xl backdrop-blur-xl"
          style={{
            left: Math.max(8, Math.min(ctx.x, window.innerWidth - 190)),
            top: Math.max(8, Math.min(ctx.y, window.innerHeight - 190)),
          }}
        >
          <CtxItem onClick={() => openEditor({ mode: "edit", prompt: ctx.prompt })}>
            {t`编辑…`}
          </CtxItem>
          <CtxItem onClick={() => void togglePin(ctx.prompt)}>
            {ctx.prompt.pinned ? t`取消置顶` : t`置顶`}
          </CtxItem>
          <CtxItem onClick={() => void copyBody(ctx.prompt)}>{t`复制正文`}</CtxItem>
          <div className="my-1 h-px bg-border" />
          <CtxItem danger onClick={() => deletePrompt(ctx.prompt)}>
            {t`删除`}
          </CtxItem>
        </div>
      ) : null}

      {editor ? (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/25 p-6 backdrop-blur-md"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeEditor();
          }}
        >
          <div
            role="dialog"
            aria-label={t`提示词编辑`}
            className="w-[min(560px,calc(100vw-32px))] rounded-2xl border border-border bg-popover shadow-2xl"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeEditor();
              } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                void saveEditor();
              }
            }}
          >
            <div className="px-5 pt-4 text-[15px] font-semibold text-foreground">
              {editor.mode === "edit"
                ? t`编辑提示词`
                : editor.mode === "paste"
                  ? t`把这段话存为提示词`
                  : t`新建提示词`}
            </div>
            <div className="px-5 pb-1 pt-3.5">
              <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t`标题`}</span>
                <span>{t`留空会用正文开头当名字`}</span>
              </div>
              <input
                ref={nameRef}
                type="text"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                placeholder={t`比如：批判性审稿`}
                className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-[14.5px] font-medium text-foreground outline-none focus:border-ring"
              />
              <div className="mb-1.5 mt-3.5 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t`正文`}</span>
                <span>{t`${draftBody.length} 字`}</span>
              </div>
              <textarea
                ref={bodyRef}
                value={draftBody}
                onChange={(event) => setDraftBody(event.target.value)}
                placeholder={t`把提示词内容粘贴到这里…`}
                rows={7}
                className="rk-thin-scroll min-h-[170px] w-full resize-y rounded-xl border border-border bg-background px-3.5 py-3 text-[13.5px] leading-relaxed text-foreground outline-none focus:border-ring"
              />
            </div>
            <div className="flex items-center gap-2 px-5 pb-4 pt-3">
              <span className="text-[11.5px] text-muted-foreground">
                {t`${saveHint} 保存 · Esc 取消`}
              </span>
              <div className="flex-1" />
              <button
                type="button"
                onClick={closeEditor}
                disabled={saving}
                className="rounded-[10px] border border-border bg-background px-3.5 py-2 text-[13px] text-foreground hover:bg-accent"
              >
                {t`取消`}
              </button>
              <button
                type="button"
                onClick={() => void saveEditor()}
                disabled={saving}
                className="rounded-[10px] bg-primary px-3.5 py-2 text-[13px] font-medium text-primary-foreground disabled:opacity-60"
              >
                {saving ? t`保存中…` : t`保存`}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function CtxItem({
  children,
  danger,
  onClick,
}: {
  children: ReactNode;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] hover:bg-accent ${
        danger ? "text-destructive" : "text-foreground"
      }`}
    >
      {children}
    </button>
  );
}
