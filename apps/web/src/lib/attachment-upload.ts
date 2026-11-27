import type { Artifact } from "@livingbot/contracts";
import { localConnection, localUploadAttachment } from "./local-workbench";
import { readFileAsBase64 } from "./pending-attachments";
import type { createSpaceRpc } from "./rpc";

/** The chat an attachment belongs to: the same target its message is sent to. */
export type AttachmentTarget = { groupId: string } | { botId: string };

/**
 * Uploads one picked file. The local service writes its bytes as they are, because the RPC
 * layer carries JSON and a base64 copy has to be decoded on both sides; the hosted API takes
 * base64, so only that path encodes the file.
 */
export async function uploadAttachment(
  rpc: Pick<ReturnType<typeof createSpaceRpc>, "artifacts">,
  target: AttachmentTarget,
  file: File,
  mimeType: string,
): Promise<Artifact> {
  if (await localConnection()) {
    return localUploadAttachment({ ...target, file, name: file.name, mimeType });
  }
  return rpc.artifacts.create({
    ...target,
    name: file.name,
    mimeType,
    contentBase64: await readFileAsBase64(file),
  });
}
