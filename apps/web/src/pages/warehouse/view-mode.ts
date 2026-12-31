import { useEffect, useState } from "react";

export type WarehouseViewMode = "detail" | "compact";

export const WAREHOUSE_VIEW_KEY = "lb-warehouse-view";
const VIEW_CHANGE_EVENT = "lb-warehouse-view-change";

export function readWarehouseViewMode(): WarehouseViewMode {
  try {
    return window.localStorage.getItem(WAREHOUSE_VIEW_KEY) === "compact" ? "compact" : "detail";
  } catch {
    return "detail";
  }
}

export function writeWarehouseViewMode(mode: WarehouseViewMode): void {
  try {
    window.localStorage.setItem(WAREHOUSE_VIEW_KEY, mode);
  } catch {
    // Storage may be disabled; switching still works for this session.
  }
  window.dispatchEvent(new Event(VIEW_CHANGE_EVENT));
}

/** Shared between the warehouse page and the settings page so a change shows up on return. */
export function useWarehouseViewMode(): [WarehouseViewMode, (mode: WarehouseViewMode) => void] {
  const [mode, setMode] = useState<WarehouseViewMode>(readWarehouseViewMode);
  useEffect(() => {
    const sync = () => setMode(readWarehouseViewMode());
    window.addEventListener(VIEW_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(VIEW_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [mode, writeWarehouseViewMode];
}
