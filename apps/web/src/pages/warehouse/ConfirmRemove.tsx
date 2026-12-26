import { Button, toast } from "@livingbot/ui-web";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { removeSource } from "./api";
import { errorText } from "./format";
import { Modal } from "./Modal";
import type { WarehouseSource } from "./types";

/** Confirm removing a registration; files on disk are never touched. */
export function ConfirmRemove({
  source,
  onClose,
  onRemoved,
}: {
  source: WarehouseSource;
  onClose: () => void;
  onRemoved: (source: WarehouseSource) => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await removeSource(source.id);
      await onRemoved(source);
      toast.success(`已移除「${source.name}」的登记，文件还在原处`);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="移除来源"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            移除
          </Button>
        </>
      }
    >
      <p className="mb-0 mt-2 text-[13px] leading-relaxed text-muted-foreground">
        {source.kind === "project"
          ? `移除「${source.name}」只会从资料仓库里拿掉这条登记，不会动你的文件，也不会删掉代码。正在运行的进程会先停掉。`
          : `移除「${source.name}」只会从资料仓库里拿掉这条登记，不会动你的文件，也不会删除或移动它们。`}
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
