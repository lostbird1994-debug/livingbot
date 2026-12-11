import type { MessageBlock } from "@livingbot/contracts";
import { ATTACHMENT_MAX_BYTES } from "@livingbot/contracts";
import { getLogger } from "@livingbot/logging";
import type { ExecutorDeps } from "./executor-deps.js";
import type { RunContext } from "./run-context.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

type ImageBlock = Extract<MessageBlock, { kind: "image" }>;
type WorkspaceReader = NonNullable<ExecutorDeps["nativeWorkspaceFile"]>;

/**
 * A workspace image the reply names. The reader would otherwise get a local-file link to
 * nothing: the path renders as clickable text, and the click finds no attachment to open.
 */
const WORKSPACE_IMAGE =
  /(?<![\p{L}\p{N}_:/])(?:MEDIA:\s*)?(?:\.{1,2}\/)*(?:[\p{L}\p{N}._-]+\/)+[\p{L}\p{N}._-]+\.(?:png|jpe?g|gif|webp)(?=$|[\s`"'<>),，。；;：!?！？\]])/giu;

/** The parts of a run an image needs: where it is filed, whose it is, how to read the workspace. */
export type ReplyImageContext = Pick<RunContext, "deps" | "run" | "bot" | "thread" | "context">;

/**
 * Turn every image this reply points at into a real attachment, so a screenshot the bot took
 * while working shows up as a picture in the message instead of a path. The reference leaves the
 * text: the picture stands in its place.
 *
 * Only files this bot's workspace holds can be delivered, which is the rule both delivery tools
 * follow. A path the workspace cannot read keeps its text and stays what it already was.
 */
export async function attachReplyImages(
  ctx: ReplyImageContext,
  blocks: MessageBlock[],
): Promise<MessageBlock[]> {
  const reader = ctx.deps.nativeWorkspaceFile;
  const artifacts = ctx.deps.artifacts;
  if (!reader || !artifacts) return blocks;
  const limit = ctx.deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES;
  const alreadyAttached = new Map<string, ImageBlock>();
  const shown = new Set<string>();
  const result: MessageBlock[] = [];

  for (const block of blocks) {
    if (block.kind !== "text" || !block.text) {
      result.push(block);
      continue;
    }
    const original = block.text;
    const references = [...original.matchAll(WORKSPACE_IMAGE)];
    const pictures = new Map<string, ImageBlock>();
    const found: Array<{ start: number; end: number }> = [];
    for (const match of references) {
      const path = match[0].replace(/^MEDIA:\s*/i, "").replace(/^(?:\.{1,2}\/)+/, "");
      let picture = alreadyAttached.get(path);
      if (!picture) {
        picture = await attachOnce(ctx, path, reader, artifacts, limit);
        // Not in this workspace, a directory, or past the attachment limit: leave the text as is.
        if (!picture) continue;
        alreadyAttached.set(path, picture);
      }
      pictures.set(picture.artifactId, picture);
      found.push({ start: match.index, end: match.index + match[0].length });
    }
    if (!found.length) {
      result.push(block);
      continue;
    }
    // Remove from the end so the earlier offsets stay valid.
    let text = original;
    for (const reference of found.toReversed())
      text = withoutLineOfPath(text, reference.start, reference.end);
    if (text.trim()) result.push({ ...block, text });
    for (const [artifactId, picture] of pictures) {
      // One picture per message: a second mention loses its path but not a copy of the image.
      if (shown.has(artifactId)) continue;
      shown.add(artifactId);
      result.push(picture);
    }
  }
  return result;
}

async function attachOnce(
  ctx: ReplyImageContext,
  path: string,
  reader: WorkspaceReader,
  artifacts: NonNullable<ExecutorDeps["artifacts"]>,
  limit: number,
): Promise<ImageBlock | undefined> {
  const { deps, run, bot, thread, context } = ctx;
  let bytes: Uint8Array;
  try {
    bytes = await reader(bot.id, path, limit, context);
  } catch {
    return undefined;
  }
  try {
    const { block } = await attachWorkspaceFileToThread(
      { prisma: deps.prisma, artifacts, maxUploadSizeBytes: deps.maxUploadSizeBytes },
      {
        spaceId: run.spaceId,
        userId: run.userId,
        botId: bot.id,
        groupId: thread.groupId ?? undefined,
        runId: run.id,
        filePath: path,
        bytes,
        operationId: `${run.id}:reply-image:${path}`,
      },
    );
    return block.kind === "image" ? block : undefined;
  } catch (error) {
    getLogger().warn("reply image was not attached", {
      runId: run.id,
      path,
      reason: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * Take only the reference out of the reply. A line that held nothing but the path goes with it,
 * because the picture now follows the text as its own block.
 */
function withoutLineOfPath(text: string, start: number, end: number) {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const breakAt = text.indexOf("\n", end);
  const lineEnd = breakAt === -1 ? text.length : breakAt;
  const rest = `${text.slice(lineStart, start)}${text.slice(end, lineEnd)}`.trim();
  if (rest) return `${text.slice(0, start).trimEnd()}${text.slice(end)}`;
  // A line that held only the path leaves with it; the picture now stands after the text.
  return breakAt === -1
    ? text.slice(0, lineStart).trimEnd()
    : `${text.slice(0, lineStart)}${text.slice(breakAt + 1)}`;
}
