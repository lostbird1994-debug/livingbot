import { Button, toast } from "@livingbot/ui-web";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { relocateSource } from "./api";
import { errorText } from "./format";
import { Modal } from "./Modal";
import { chooseDirectoryPath } from "./picker";
import type { WarehouseSource } from "./types";

/** Reconnect a missing source to its new folder or link, keeping old summaries. */
export function RelocateDialog({
  source,
  onClose,
  onRelocated,
}: {
  source: WarehouseSource;
  onClose: () => void;
  onRelocated: (source: WarehouseSource) => Promise<void> | void;
}) {
  const folderKind = source.kind === "local_dir" || source.kind === "project";
  const [manual, setManual] = useState(!folderKind);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(locator: string) {
    const clean = locator.trim();
    if (!clean) {
      setError(folderKind ? "需要一个新位置" : "请填新的位置或链接");
      return;
    }
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await relocateSource(source.id, clean);
      await onRelocated(next);
      toast.success(`已重新连接「${source.name}」`);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function pick() {
    if (manual) {
      await submit(value);
      return;
    }
    const picked = await chooseDirectoryPath("选择新位置");
    if (!picked.supported) {
      setManual(true);
      return;
    }
    if (picked.path) await submit(picked.path);
  }

  return (
    <Modal
      title={`重新定位「${source.name}」`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button disabled={busy || (manual && !value.trim())} onClick={() => void pick()}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {manual ? "确定" : "选择新位置"}
          </Button>
        </>
      }
    >
      <p className="mb-0 mt-2 text-[13px] leading-relaxed text-muted-foreground">
        原来在 {source.locator}，可能被移动或改名了。重新选一下位置，从前的说明会留着。
      </p>
      {manual ? (
        <input
          aria-label="新位置"
          placeholder={
            source.kind === "files"
              ? "输入新的文件路径"
              : source.kind === "web" ||
                  source.kind === "miaoda" ||
                  source.kind === "feishu_bitable" ||
                  source.kind === "feishu_doc"
                ? "贴上新的链接"
                : "输入新的绝对路径"
          }
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit(value);
            }
          }}
          className="mt-3 h-[34px] w-full rounded-[10px] border border-border bg-background px-3 text-[13px] outline-none focus:border-ring"
        />
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
