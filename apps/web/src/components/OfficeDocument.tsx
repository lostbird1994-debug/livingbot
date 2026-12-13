import { useLingui } from "@lingui/react/macro";
import { Spinner } from "@livingbot/ui-web";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { desktopBridge } from "../lib/desktop";

/**
 * A Word, Excel or PowerPoint file laid out by this computer's editor engine. The page cannot
 * draw one itself, and a browser has no engine to ask, so `fallback` answers instead — the same
 * download offer these files had before. `undefined` is still asking, `null` is nothing to ask.
 */
function useOfficePreviewUrl(name: string, bytes: Uint8Array): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(() =>
    desktopBridge()?.office ? undefined : null,
  );
  useEffect(() => {
    const office = desktopBridge()?.office;
    if (!office) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    setUrl(undefined);
    office.preview({ name, bytes }).then(
      (value) => {
        if (!cancelled) setUrl(value ?? null);
      },
      // An engine that refuses a file leaves the page its own answer, never a broken frame.
      () => {
        if (!cancelled) setUrl(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [name, bytes]);
  return url;
}

export function OfficeDocument({
  name,
  bytes,
  fallback,
}: {
  name: string;
  bytes: Uint8Array;
  fallback: ReactNode;
}) {
  const { t } = useLingui();
  const url = useOfficePreviewUrl(name, bytes);
  if (url === null) return <>{fallback}</>;
  if (url === undefined)
    return (
      <div className="grid h-full place-items-center">
        <Spinner aria-label={t`Loading…`} />
      </div>
    );
  return <iframe title={name} src={url} className="h-full w-full border-0" />;
}
