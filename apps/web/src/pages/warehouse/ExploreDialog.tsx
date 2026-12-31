import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { displayTitle } from "./format";
import { SourceIcon } from "./icons";
import { Modal } from "./Modal";
import type { WarehouseSource } from "./types";

/**
 * Confirm dialog for deep explore: says what it does, and optionally lets the person pick
 * other sources to compare against (off by default so only this card is read).
 */
export function ExploreDialog({
  source,
  sources,
  curatorName,
  onClose,
  onConfirm,
}: {
  source: WarehouseSource;
  sources: WarehouseSource[];
  curatorName: string;
  onClose: () => void;
  onConfirm: (compareSourceIds: string[]) => Promise<void> | void;
}) {
  const [compareOn, setCompareOn] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const candidates = useMemo(
    () =>
      sources.filter((entry) => {
        if (entry.id === source.id) return false;
        if (entry.status === "missing" || entry.status === "idle") return false;
        if (!query.trim()) return true;
        const needle = query.trim().toLowerCase();
        const hay = [displayTitle(entry), entry.name, ...(entry.organize?.active?.tags ?? [])]
          .join(" ")
          .toLowerCase();
        return hay.includes(needle);
      }),
    [sources, source.id, query],
  );

  function toggle(id: string) {
    setPicked((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 5) return current;
      return [...current, id];
    });
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm(compareOn ? picked : []);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="深度探索"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-lg px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
            className="inline-flex h-8 items-center rounded-lg bg-foreground px-3 text-xs font-medium text-background hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "正在开始…" : "开始深度探索"}
          </button>
        </>
      }
    >
      <div className="mt-3 flex flex-col gap-3 text-[13px] leading-relaxed text-foreground">
        <div className="flex items-center gap-2 rounded-xl border border-border p-2.5">
          <SourceIcon kind={source.kind} />
          <span className="min-w-0 flex-1 truncate font-medium">{displayTitle(source)}</span>
        </div>
        <p className="m-0 text-[12.5px] text-muted-foreground">
          {curatorName}会把这份资料整个读透，不再只是抽样；读到互相矛盾或拿不准的地方，会用大白话一条一条问你，最后把说明书写得更准。原件只读，在后台跑，通常要几分钟；期间可以取消，完成了会在卡片上让你看结果。
        </p>
        <div className="rounded-xl border border-border p-3">
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              aria-label="是否和其他资料对比"
              checked={compareOn}
              onChange={(event) => setCompareOn(event.target.checked)}
              className="size-[15px] cursor-pointer accent-foreground"
            />
            是否和其他资料对比
          </label>
          <p className="m-0 mt-1 pl-[23px] text-[11.5px] text-muted-foreground">
            {compareOn
              ? "只读地对照选中的资料，找出说法不一致的地方；不会改动它们。"
              : "不选就只看这一份，不会翻其他资料。"}
          </p>
          {compareOn ? (
            <div className="mt-2.5">
              <label className="relative flex h-8 items-center">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                />
                <input
                  type="search"
                  aria-label="搜索要对比的资料"
                  placeholder="搜索要对比的资料"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-2.5 text-[12.5px] outline-none focus:border-ring"
                />
              </label>
              <div className="mt-1.5 max-h-48 overflow-y-auto rounded-lg border border-border">
                {candidates.length ? (
                  candidates.map((entry) => {
                    const on = picked.includes(entry.id);
                    const full = !on && picked.length >= 5;
                    return (
                      <label
                        key={entry.id}
                        className={`flex items-center gap-2 px-2.5 py-1.5 text-[12.5px] ${
                          full ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-accent"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={full}
                          onChange={() => toggle(entry.id)}
                          className="size-[14px] accent-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">{displayTitle(entry)}</span>
                      </label>
                    );
                  })
                ) : (
                  <div className="px-2.5 py-3 text-center text-[12px] text-muted-foreground">
                    没有可对比的其他资料
                  </div>
                )}
              </div>
              {picked.length >= 5 ? (
                <p className="m-0 mt-1 text-[11.5px] text-muted-foreground">最多对比 5 份资料</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
