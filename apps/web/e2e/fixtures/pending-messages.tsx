import { I18nProvider } from "@lingui/react";
import type { ThreadMessage } from "@livingbot/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import type { PendingSend } from "../../src/lib/pending-send";
import { FixtureTranscript } from "./thread-fixture";
import "../../src/styles.css";

const date = "2026-01-01T00:00:00.000Z";
const messages: ThreadMessage[] = [
  {
    id: "earlier",
    threadId: "thread",
    seq: 1,
    role: "bot",
    createdAt: date,
    blocks: [{ kind: "text", text: "You can send a picture while continuing the conversation." }],
  },
  {
    id: "newer",
    threadId: "thread",
    seq: 2,
    role: "user",
    replyToMessageId: "earlier",
    replyPreview: {
      role: "bot",
      botId: "bot-1",
      text: "You can send a picture while continuing the conversation.",
    },
    createdAt: date,
    blocks: [{ kind: "text", text: "A newer message remains below the failed picture." }],
  },
];
const picture = new File(
  [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="white"/><circle cx="600" cy="330" r="220" fill="seagreen"/><text x="600" y="680" text-anchor="middle" font-size="72">Preview before upload</text></svg>',
  ],
  "picture.svg",
  { type: "image/svg+xml" },
);

function Screen() {
  const [send, setSend] = useState<PendingSend>({
    nonce: "pending-picture",
    threadKey: "bot-1",
    afterSeq: 1,
    createdAt: date,
    startedAt: performance.now(),
    text: "Here is the original picture.",
    status: "failed",
    error: "This model cannot read images.",
    imageConfirmation: true,
    attachments: [
      {
        id: "picture",
        name: picture.name,
        mimeType: picture.type,
        size: picture.size,
        file: picture,
      },
    ],
    request: { target: { botId: "bot-1" }, imageHandling: "confirm", replyToMessageId: "earlier" },
    replyPreview: {
      role: "bot",
      botId: "bot-1",
      text: "You can send a picture while continuing the conversation.",
    },
  });
  return (
    <FixtureTranscript
      messages={messages}
      pendingSends={[send]}
      onRetryPendingSend={(_nonce, imageHandling) =>
        setSend((current) => ({
          ...current,
          status: "sending",
          error: undefined,
          imageConfirmation: false,
          request: {
            ...current.request,
            imageHandling: imageHandling ?? current.request.imageHandling,
          },
        }))
      }
      running={false}
      showToolActivity={false}
    />
  );
}

void bootstrapI18n("en").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <Screen />
    </I18nProvider>,
  );
});
