import { t } from "@lingui/core/macro";
import { toast } from "@livingbot/ui-web";
import { Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { sortPrompts, type Prompt } from "../../../../packages/workbench/src/prompts.ts";
import { promptsApi } from "../lib/prompts-api";
import { isApplePlatform } from "./shell/shell-shortcuts";

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function preview(text: string, max = 30) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * 设置 → 提示词库：左边列表、右边编辑区。低频的管理都在这里；
 * 会话里用 ⌥⌘P 呼出的面板只管搜索和填入。
 */
export function PromptLibrarySettings() {
  const [prompts, setPrompts] = useState<Prompt[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const hotkey = isApplePlatform() ? "⌥⌘P" : "Ctrl+Alt+P";

  useEffect(() => {
    let alive = true;
    void promptsApi
      .list()
      .then((list) => {
        if (!alive) return;
        setPrompts(list);
        const first = sortPrompts(list)[0];
        if (first) {
          setSelectedId(first.id);
          setName(first.name);
          setBody(first.body);
          setPinned(first.pinned);
        }
      })
      .catch((cause: unknown) => {
        if (alive) setError(errorText(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const sorted = sortPrompts(prompts ?? []);
    if (!needle) return sorted;
    return sorted.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) || item.body.toLowerCase().includes(needle),
    );
  }, [prompts, filter]);

  function selectPrompt(prompt: Prompt) {
    setCreating(false);
    setSelectedId(prompt.id);
    setName(prompt.name);
    setBody(prompt.body);
    setPinned(prompt.pinned);
  }

  function startNew() {
    setCreating(true);
    setSelectedId(null);
    setName("");
    setBody("");
    setPinned(false);
  }

  async function save() {
    if (saving) return;
    const trimmed = body.trim();
    if (!trimmed) {
      toast.error(t`正文还没写，写点内容再保存`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const cleanName = name.trim();
      if (creating) {
        const created = await promptsApi.create(cleanName ? { name: cleanName, body: trimmed } : { body: trimmed });
        setPrompts((current) => [created, ...(current ?? [])]);
        setCreating(false);
        setSelectedId(created.id);
        setName(created.name);
        setBody(created.body);
        setPinned(created.pinned);
        toast.success(t`已保存「${created.name}」`);
      } else if (selectedId) {
        const updated = await promptsApi.update(selectedId, {
          name: cleanName,
          body: trimmed,
          pinned,
        });
        setPrompts((current) =>
          (current ?? []).map((item) => (item.id === updated.id ? updated : item)),
        );
        setName(updated.name);
        toast.success(t`已保存「${updated.name}」`);
      }
    } catch (cause) {
      const message = errorText(cause);
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!selectedId || saving) return;
    setSaving(true);
    setError("");
    try {
      await promptsApi.remove(selectedId);
      const remaining = sortPrompts((prompts ?? []).filter((item) => item.id !== selectedId));
      setPrompts(remaining);
      const next = remaining[0];
      if (next) {
        setSelectedId(next.id);
        setName(next.name);
        setBody(next.body);
        setPinned(next.pinned);
      } else {
        setSelectedId(null);
        startNew();
      }
      toast.success(t`已删除`);
    } catch (cause) {
      const message = errorText(cause);
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  if (error && prompts === null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t`读取提示词库失败：${error}`}
      </p>
    );
  }

  const nothingToEdit = !creating && !selectedId;

  return (
    <div className="flex flex-col gap-5" data-testid="prompt-library-settings">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-foreground">{t`提示词库`}</h2>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            {t`${prompts?.length ?? 0} 条提示词 · 放在这台电脑上，所有 Bot 共用 · 按 ${hotkey} 在任意界面呼出`}
          </p>
        </div>
        <button
          type="button"
          onClick={startNew}
          className="inline-flex items-center gap-1.5 rounded-[10px] bg-primary px-3.5 py-2 text-[13px] font-medium text-primary-foreground"
        >
          <Plus size={15} strokeWidth={2} />
          {t`新建提示词`}
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-[290px_1fr]">
        <div className="flex min-h-[420px] flex-col overflow-hidden rounded-2xl border border-border bg-background">
          <div className="border-b border-border p-3">
            <label className="flex items-center gap-2 rounded-[9px] bg-muted px-2.5 py-1.5">
              <Search size={14} strokeWidth={1.9} className="text-muted-foreground" />
              <input
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={t`搜索提示词`}
                className="w-full bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
              />
            </label>
          </div>
          <div className="rk-thin-scroll max-h-[520px] flex-1 overflow-y-auto p-1.5">
            {prompts === null ? (
              <div className="px-3 py-8 text-center text-xs text-muted-foreground">
                {t`正在读取提示词…`}
              </div>
            ) : visible.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-muted-foreground">
                {prompts.length === 0
                  ? t`还没有提示词，点「新建提示词」开始`
                  : t`没有找到匹配的提示词`}
              </div>
            ) : (
              visible.map((prompt) => {
                const active = !creating && prompt.id === selectedId;
                return (
                  <button
                    key={prompt.id}
                    type="button"
                    onClick={() => selectPrompt(prompt)}
                    className={`flex w-full flex-col gap-0.5 rounded-[11px] px-2.5 py-2.5 text-left ${
                      active ? "bg-primary/10" : "hover:bg-accent/60"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                      <span className="truncate">{prompt.name}</span>
                      {prompt.pinned ? (
                        <span className="shrink-0 rounded-[5px] bg-amber-100 px-1.5 py-px text-[10.5px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                          {t`置顶`}
                        </span>
                      ) : null}
                      <span className="ml-auto shrink-0 text-[11px] font-normal text-muted-foreground/80">
                        {t`用过 ${prompt.uses} 次`}
                      </span>
                    </span>
                    <span className="truncate text-[11.5px] text-muted-foreground">
                      {preview(prompt.body) || t`（还没有正文）`}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-background p-5">
          {nothingToEdit ? (
            <div className="flex h-full min-h-[300px] items-center justify-center text-[13px] text-muted-foreground">
              {t`左边选一条来编辑，或点「新建提示词」`}
            </div>
          ) : (
            <>
              <div className="mb-1.5 text-xs text-muted-foreground">{t`名称`}</div>
              <input
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t`给这条提示词起个短名字`}
                className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-[14.5px] font-medium text-foreground outline-none focus:border-ring"
              />
              <div className="mb-1.5 mt-3.5 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t`正文`}</span>
                <span>{t`${body.length} 字`}</span>
              </div>
              <textarea
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder={t`把提示词粘贴到这里…`}
                rows={9}
                className="rk-thin-scroll min-h-[260px] w-full resize-y rounded-xl border border-border bg-background px-3.5 py-3 text-[13.5px] leading-relaxed text-foreground outline-none focus:border-ring"
              />
              <div className="mt-3.5 flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[12.5px] text-foreground">
                  <input
                    type="checkbox"
                    checked={pinned}
                    onChange={(event) => setPinned(event.target.checked)}
                    className="size-3.5 accent-foreground"
                  />
                  {t`置顶到面板最前`}
                </label>
                {!creating && selectedId ? (
                  <span className="text-xs text-muted-foreground">
                    {t`用过 ${prompts?.find((item) => item.id === selectedId)?.uses ?? 0} 次`}
                  </span>
                ) : null}
              </div>
              {error ? (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {error}
                </p>
              ) : null}
              <div className="mt-4 flex items-center gap-2 border-t border-border pt-3.5">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={saving}
                  className="rounded-[10px] bg-primary px-3.5 py-2 text-[13px] font-medium text-primary-foreground disabled:opacity-60"
                >
                  {saving ? t`保存中…` : t`保存`}
                </button>
                {!creating && selectedId ? (
                  <button
                    type="button"
                    onClick={() => void remove()}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-[10px] border border-border px-3 py-2 text-[13px] text-destructive hover:bg-accent disabled:opacity-60"
                  >
                    <Trash2 size={14} strokeWidth={1.9} />
                    {t`删除`}
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
