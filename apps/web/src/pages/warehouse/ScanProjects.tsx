import { Button } from "@livingbot/ui-web";
import { Check, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { addSource, scanRoot } from "./api";
import { errorText } from "./format";
import { chooseDirectoryPath } from "./picker";
import type { RootCandidate, WarehouseRoot } from "./types";
import { useWarehouseRoots } from "./useWarehouse";

function candidateMeta(candidate: RootCandidate): string {
  const parts: string[] = [];
  parts.push(candidate.startCommand || "没找到启动命令");
  if (candidate.branch) parts.push(candidate.branch);
  if (typeof candidate.dirtyCount === "number") {
    parts.push(candidate.dirtyCount > 0 ? `${candidate.dirtyCount} 处未提交` : "工作区干净");
  }
  return parts.join(" · ");
}

/** Step inside the add dialog: pick a code root, scan one level, tick what to keep. */
export function ScanProjects({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (count: number) => Promise<void> | void;
}) {
  const rootsQuery = useWarehouseRoots(true);
  const [roots, setRoots] = useState<WarehouseRoot[] | null>(null);
  const [rootChoice, setRootChoice] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [candidates, setCandidates] = useState<RootCandidate[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);

  const knownRoots = roots ?? rootsQuery.data ?? [];

  async function runScan(input: { rootId?: string; path?: string }) {
    setScanning(true);
    setError("");
    setCandidates(null);
    setSelected(new Set());
    try {
      const list = await scanRoot(input);
      setCandidates(list);
      setSelected(new Set(list.map((candidate) => candidate.path)));
      const refreshed = await rootsQuery.refetch();
      if (refreshed.data) setRoots(refreshed.data);
    } catch (cause) {
      setError(errorText(cause));
      setCandidates([]);
    } finally {
      setScanning(false);
    }
  }

  useEffect(() => {
    if (roots !== null) return;
    if (!rootsQuery.isSuccess) {
      if (rootsQuery.isError) setRoots([]);
      return;
    }
    setRoots(rootsQuery.data);
  }, [roots, rootsQuery.isSuccess, rootsQuery.isError, rootsQuery.data]);

  useEffect(() => {
    if (started.current || roots === null) return;
    started.current = true;
    const recent = roots[roots.length - 1];
    if (recent) {
      setRootChoice(recent.id);
      void runScan({ rootId: recent.id });
    } else {
      setRootChoice("__pick__");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots]);

  async function pickRoot() {
    setError("");
    const picked = await chooseDirectoryPath("选择放代码的目录");
    if (!picked.supported) {
      setManualOpen(true);
      return;
    }
    if (!picked.path) return;
    setRootChoice("__pick__");
    await runScan({ path: picked.path });
  }

  function toggle(path: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function confirm() {
    const picked = (candidates ?? []).filter((candidate) => selected.has(candidate.path));
    if (!picked.length || busy) return;
    setBusy(true);
    setError("");
    try {
      for (const candidate of picked) {
        await addSource({
          kind: "project",
          locator: candidate.path,
          name: candidate.name,
          botIds: [],
        });
      }
      await onAdded(picked.length);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const pickedCount = (candidates ?? []).filter((candidate) => selected.has(candidate.path)).length;

  return (
    <div>
      <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-border p-2.5">
        <select
          aria-label="代码目录"
          value={rootChoice}
          onChange={(event) => {
            const value = event.target.value;
            setRootChoice(value);
            if (value === "__pick__") {
              setManualOpen(true);
              return;
            }
            void runScan({ rootId: value });
          }}
          className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-sm outline-none focus:border-ring"
        >
          {knownRoots.map((root) => (
            <option key={root.id} value={root.id}>
              {root.path}
            </option>
          ))}
          <option value="__pick__">选一个目录…</option>
        </select>
        <Button variant="outline" size="sm" onClick={() => void pickRoot()}>
          选择目录…
        </Button>
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11.5px] text-muted-foreground">
          扫描目录
        </span>
      </div>

      {manualOpen ? (
        <div className="mt-2 flex items-center gap-2">
          <input
            aria-label="目录的绝对路径"
            placeholder="输入目录的绝对路径"
            value={manualPath}
            onChange={(event) => setManualPath(event.target.value)}
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm outline-none focus:border-ring"
          />
          <Button
            variant="outline"
            size="sm"
            disabled={!manualPath.trim() || scanning}
            onClick={() => void runScan({ path: manualPath.trim() })}
          >
            扫描
          </Button>
        </div>
      ) : null}

      <p className="mt-3 text-xs text-muted-foreground">
        {scanning
          ? "正在扫描…"
          : candidates === null
            ? "选一个放代码的目录或项目文件夹，会找出带 .git 或 package.json 的项目"
            : candidates.length
              ? `找到 ${candidates.length} 个候选项目`
              : "这个目录里没有找到还没收的项目"}
      </p>

      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {candidates?.length ? (
        <div className="mt-2 flex flex-col gap-1.5">
          {candidates.map((candidate) => {
            const checked = selected.has(candidate.path);
            return (
              // biome-ignore lint/a11y/useSemanticElements: 整行是自定义样式的复选按钮，需要整行可点。
              <button
                key={candidate.path}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggle(candidate.path)}
                className="flex w-full items-center gap-2.5 rounded-xl border border-border bg-background p-2.5 text-left transition hover:bg-accent"
              >
                <span
                  aria-hidden="true"
                  className={`grid size-4 shrink-0 place-items-center rounded-[5px] border ${
                    checked
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border text-transparent"
                  }`}
                >
                  <Check className="size-3" strokeWidth={2.8} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13px] font-medium leading-tight">
                    {candidate.name}
                  </span>
                  <span className="truncate text-[11.5px] leading-snug text-muted-foreground">
                    {candidateMeta(candidate)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <p className="mt-3 text-[11.5px] text-muted-foreground">
        只登记，不搬动你的代码；以后这个目录里新加的项目，再扫一下就能收。
      </p>

      <footer className="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button disabled={pickedCount === 0 || busy || scanning} onClick={() => void confirm()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          收进来（{pickedCount}）
        </Button>
      </footer>
    </div>
  );
}
