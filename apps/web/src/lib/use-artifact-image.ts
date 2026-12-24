import { useEffect, useState } from "react";
import type { ArtifactTarget } from "./artifact-open";
import { decodeArtifactBase64 } from "./artifact-open";
import { rpc } from "./rpc";

type ImageDownload = {
  promise: Promise<string>;
  consumers: number;
  objectUrl: string | null;
  settled: boolean;
};

const downloads = new Map<string, ImageDownload>();

/**
 * A picture that has finished downloading stays in hand after its last consumer leaves, so a
 * row that is rebuilt — a refreshed transcript, a message remounted as the window regains
 * focus — paints its picture on the first frame instead of flashing a placeholder while it
 * fetches the same bytes again. The kept count is bounded, and only idle pictures are dropped.
 */
const KEPT_IMAGES = 60;

function trimDownloads(keepKey: string) {
  for (const [key, download] of downloads) {
    if (downloads.size <= KEPT_IMAGES) return;
    if (key === keepKey || download.consumers || !download.settled) continue;
    if (download.objectUrl) URL.revokeObjectURL(download.objectUrl);
    downloads.delete(key);
  }
}

function releaseDownload(key: string, download: ImageDownload) {
  // Pending work stays reusable even if its consumers leave, and a finished picture stays
  // until something else needs the room.
  if (download.consumers || !download.settled) return;
  trimDownloads(key);
}

function imageKey(botId: string | undefined, groupId: string | undefined, artifactId: string) {
  return JSON.stringify([botId ? "bot" : "group", botId ?? groupId, artifactId]);
}

function cachedUrl(key: string): string | null {
  return downloads.get(key)?.objectUrl ?? null;
}

function acquireDownload(target: ArtifactTarget, artifactId: string) {
  const key = imageKey(
    "botId" in target ? target.botId : undefined,
    "groupId" in target ? target.groupId : undefined,
    artifactId,
  );
  let download = downloads.get(key);
  if (download) {
    // Recent use moves the entry to the end, so trimming drops the least recently drawn one.
    downloads.delete(key);
    downloads.set(key, download);
  } else {
    const entry: ImageDownload = {
      consumers: 0,
      objectUrl: null,
      settled: false,
      promise: rpc.artifacts
        .get({ ...target, artifactId })
        .then((artifact) => {
          const bytes = decodeArtifactBase64(artifact.contentBase64);
          entry.objectUrl = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: artifact.mimeType }),
          );
          return entry.objectUrl;
        })
        .catch((error) => {
          if (downloads.get(key) === entry) downloads.delete(key);
          throw error;
        })
        .finally(() => {
          entry.settled = true;
          releaseDownload(key, entry);
        }),
    };
    download = entry;
    downloads.set(key, download);
  }
  download.consumers++;
  trimDownloads(key);
  const entry = download;
  return {
    promise: entry.promise,
    release: () => {
      entry.consumers--;
      releaseDownload(key, entry);
    },
  };
}

/**
 * Hands the cache the picture the page already holds — the file that was just uploaded — under
 * the artifact id the transcript will name. The landed bubble then paints it on its first frame
 * instead of a placeholder while the server's copy is fetched.
 */
export function primeArtifactImage(target: ArtifactTarget, artifactId: string, picture: Blob) {
  const key = imageKey(
    "botId" in target ? target.botId : undefined,
    "groupId" in target ? target.groupId : undefined,
    artifactId,
  );
  // A download already under way (or finished) owns this id; leave it be.
  if (downloads.has(key)) return;
  const objectUrl = URL.createObjectURL(picture);
  downloads.set(key, {
    promise: Promise.resolve(objectUrl),
    consumers: 0,
    objectUrl,
    settled: true,
  });
  trimDownloads(key);
}

export function useArtifactImage(
  target: ArtifactTarget | undefined,
  artifactId: string,
  enabled = true,
) {
  const botId = target && "botId" in target ? target.botId : undefined;
  const groupId = target && "groupId" in target ? target.groupId : undefined;
  const key = imageKey(botId, groupId, artifactId);
  // A rebuilt row starts from the picture already in hand, so it never paints a placeholder.
  const [state, setState] = useState<{ key: string; src: string | null }>(() => ({
    key,
    src: cachedUrl(key),
  }));
  useEffect(() => {
    const cached = cachedUrl(key);
    setState((prev) => (prev.key === key && prev.src === cached ? prev : { key, src: cached }));
    if (!enabled || (!botId && !groupId)) return;
    let cancelled = false;
    const download = acquireDownload(botId ? { botId } : { groupId: groupId! }, artifactId);
    if (!cached) {
      void download.promise
        .then((objectUrl) => {
          if (!cancelled) setState({ key, src: objectUrl });
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      download.release();
    };
  }, [key, artifactId, botId, groupId, enabled]);
  return state.key === key ? state.src : cachedUrl(key);
}
