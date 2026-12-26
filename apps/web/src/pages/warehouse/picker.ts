type DesktopBridge = {
  dialog?: {
    chooseDirectory?: (options?: { title?: string }) => Promise<string | null>;
  };
  paths?: {
    forFile?: (file: File) => string;
  };
};

/** Absolute path of a dropped or picked File; empty when the browser hides it. */
export function pathForFile(file: File): string {
  const bridge = (window as unknown as { livingbotDesktop?: DesktopBridge }).livingbotDesktop;
  const resolve = bridge?.paths?.forFile;
  if (typeof resolve === "function") {
    try {
      return resolve(file) ?? "";
    } catch {
      return "";
    }
  }
  const legacy = (file as unknown as { path?: string }).path;
  return typeof legacy === "string" ? legacy : "";
}

/**
 * Ask the Electron shell for a folder. Browser builds report `supported: false`, so the
 * caller can fall back to a path input instead of pretending the picker exists.
 */
export async function chooseDirectoryPath(
  title: string,
): Promise<{ supported: boolean; path: string | null }> {
  const bridge = (window as unknown as { livingbotDesktop?: DesktopBridge }).livingbotDesktop;
  const choose = bridge?.dialog?.chooseDirectory;
  if (typeof choose !== "function") return { supported: false, path: null };
  try {
    const path = await choose({ title });
    return { supported: true, path: path ?? null };
  } catch {
    return { supported: true, path: null };
  }
}

/** Last path segment of a POSIX path, used as the default source name. */
export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}
