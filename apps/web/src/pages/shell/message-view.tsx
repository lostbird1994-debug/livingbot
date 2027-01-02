import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown, FigureView, withBlockMentions } from "@livingbot/chat-ui/web";
import type { BotAvatarSet, LoginFieldInput, ThreadMessage } from "@livingbot/contracts";
import type { ChildBotBlock, PeerExchange } from "@livingbot/core";
import { isPeerReceiptBlocks, isSecretAskBlock, isToolActivityBlock } from "@livingbot/core";
import { BotAvatar, Button, cn, resolvePersonaColorDef } from "@livingbot/ui-web";
import type { InteractionDraft } from "@livingbot/ui-web/native-interaction";
import { InteractionCard } from "@livingbot/ui-web/native-interaction";
import { Phone, UserRound } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArtifactFileCard } from "../../components/ArtifactFileCard";
import { AskCard } from "../../components/AskCard";
import { CollaborationMarker } from "../../components/ai/CollaborationMarker";
import { CloudAgentCard } from "../../components/CloudAgentCard";
import { FileChangeCard, FileChangesCard } from "../../components/FileChangeCard";
import { FeedbackVizCard } from "../../components/feedback-viz";
import { LocalDocumentPreview } from "../../components/LocalDocumentPreview";
import { LocalMessageFileLink } from "../../components/LocalMessageFileLink";
import { MessageDeliveryFiles } from "../../components/MessageDeliveryFiles";
import { PacedMarkdown } from "../../components/PacedMarkdown";
import { SubagentCard } from "../../components/SubagentCard";
import { VoiceTaskCard } from "../../components/call/VoiceTaskCard";
import {
  ActivityTimeline,
  LIVE_TOOL_STEP_WINDOW,
  ReasoningActivity,
  StandaloneToolActivity,
  ToolActivityDisclosure,
  ToolOnlyNarration,
  ToolSteps,
} from "../../components/ToolActivityDisclosure";
import { SkillDraftCard } from "../../components/teach/SkillDraftCard";
import { groupActivityBlocks, needsTimeline } from "../../lib/activity-timeline";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { localConnected, localInteraction, localInteractionClient } from "../../lib/local-workbench";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";
import { messageProviderLabel } from "../../lib/messaging";
import { foldPeerSendBlocks } from "../../lib/peer-send-view";
import { readableMessageBlocks } from "../../lib/readable-error";
import {
  isToolOnlyNarration,
  renderableMessageBlocks,
  shouldRenderToolCard,
  toolStepCount,
} from "../../lib/tool-activity-view";
import { ReplyLine } from "./chat-context";
import { FALLBACK_BOT_COLOR, previewMessageText } from "./chat-shared";
import type { ImportSetupTarget } from "./import-setup-card";
import { ImportSetupCard } from "./import-setup-card";
import {
  AppConnectCard,
  ArtifactImage,
  ChartBlockView,
  ChoiceCard,
  McpApprovalCard,
  UserMessageImages,
} from "./message-cards";
import { MessageHoverActions } from "./message-hover-actions";
import { UserMessageContextSources, UserMessageText } from "./user-message-body";

function LocalInteraction({ id, onRefresh }: { id: string; onRefresh: () => Promise<void> }) {
  const [draft, setDraft] = useState<InteractionDraft>();
  const prompt = localInteraction(id);
  return prompt ? (
    <InteractionCard
      prompt={prompt}
      client={localInteractionClient}
      draft={draft}
      onDraftChange={setDraft}
      onResolved={() => void onRefresh()}
    />
  ) : null;
}

export const MessageView = memo(function MessageView({
  artifactTarget,
  canAnswer,
  canDismiss,
  message,
  mentions,
  onAnswer,
  onOpenBot,
  onOpenPeerMessages,
  peerExchange,
  speakerName,
  memberName,
  peerBot,
  replyParent,
  onJumpToMessage,
  onRefresh,
  onBotChanged,
  onAddRoutine,
  onOpenComputer,
  onOpenImportSetup,
  showToolActivity,
  active = false,
  onReply,
  onSubmitEdit,
  onFeedback,
  turnId,
  canRetry = false,
  onRetryTurn,
}: {
  artifactTarget: ArtifactTarget;
  canAnswer: boolean;
  canDismiss: boolean;
  message: ThreadMessage;
  /** Bots this reply announces, named inline in its text. */
  mentions?: readonly ChildBotBlock[];
  onAnswer: (
    message: ThreadMessage,
    text: string,
    fields?: LoginFieldInput[],
    dismiss?: boolean,
    remember?: false,
  ) => Promise<void>;
  onOpenBot: (botId: string) => void;
  onOpenPeerMessages: (peer: { peerBotId: string; peerBotName: string }) => void;
  /** The adjacent receipts represented by this peer line. */
  peerExchange?: PeerExchange;
  speakerName?: string;
  memberName?: (botId: string | undefined) => string | undefined;
  peerBot: (
    botId: string,
  ) => { name?: string; color: string; status?: string; avatarSet?: BotAvatarSet } | undefined;
  replyParent?: ThreadMessage;
  onJumpToMessage?: (messageId: string) => void;
  onRefresh: () => Promise<void>;
  onBotChanged: () => Promise<void>;
  onAddRoutine: (name: string, prompt: string) => void;
  voiceReady: boolean;
  speaking: boolean;
  onSpeak: (message: ThreadMessage) => void;
  onOpenComputer: (botId?: string) => void;
  /** Opens where an imported item's setup is finished. */
  onOpenImportSetup?: (target: ImportSetupTarget) => void;
  showToolActivity: boolean;
  /** The run that produced this message is still working, so its activity stays open. */
  active?: boolean;
  onReply: (message: ThreadMessage) => void;
  /** Rewrites this question and starts the turn over from it; absent when it can't be. */
  onSubmitEdit?: (message: ThreadMessage, text: string) => Promise<void>;
  onFeedback: MessageFeedbackHandler;
  /** The question that opened this turn; a shared snapshot covers it and everything after. */
  turnId?: string;
  /** Only the newest turn can be run again; history shows no retry button. */
  canRetry?: boolean;
  onRetryTurn?: (message: ThreadMessage) => void | Promise<void>;
}) {
  const { t, i18n } = useLingui();
  const locale = i18n.locale;
  // A question is rewritten where it stands: the turn it opened is replaced, so it is edited
  // in place rather than resent from the composer.
  const [editing, setEditing] = useState(false);
  const writtenText = useMemo(
    () =>
      message.blocks
        .flatMap((block) => (block.kind === "text" ? [block.text] : []))
        .join("\n\n"),
    [message.blocks],
  );
  const carriedFiles = useMemo(
    () => message.blocks.flatMap((block) => (block.kind === "file" ? [block.name] : [])),
    [message.blocks],
  );
  const renderLocalFile = useCallback(
    (path: string, label?: string) => {
      // The desktop service opens only a file the reply carries. Any other path stays as the
      // words the Bot wrote, instead of a link that can only end in an error.
      const name = path.split("/").at(-1) || path;
      if (localConnected() && !carriedFiles.includes(name)) return undefined;
      return (
        <LocalMessageFileLink
          path={path}
          label={label}
          messageId={message.id}
          target={artifactTarget}
          inline
        />
      );
    },
    [message.id, artifactTarget, carriedFiles],
  );
  const isNarration =
    message.role === "bot" &&
    message.blocks.length > 0 &&
    message.blocks.every(
      (block) =>
        block.kind === "text" ||
        block.kind === "progress" ||
        block.kind === "steps" ||
        block.kind === "reasoning" ||
        block.kind === "file_change",
    );
  const isLive = active || message.id.startsWith("progress:");
  // A plain praise makes the speaker's avatar grin for a moment; nothing is sent to the chat.
  const [happy, setHappy] = useState(false);
  const happyTimer = useRef<number | null>(null);
  const praiseSpeaker = useCallback(() => {
    setHappy(true);
    if (happyTimer.current !== null) window.clearTimeout(happyTimer.current);
    happyTimer.current = window.setTimeout(() => {
      setHappy(false);
      happyTimer.current = null;
    }, 1000);
  }, []);
  useEffect(
    () => () => {
      if (happyTimer.current !== null) window.clearTimeout(happyTimer.current);
    },
    [],
  );
  const deliveredFiles =
    message.role === "bot" && !isLive ? (
      <MessageDeliveryFiles message={message} target={artifactTarget} />
    ) : null;
  // Every LivingBot message id is namespaced (`engine:<runId>`, `history:...`), so a row
  // carrying a real message must stay quotable; transcript's lookup drops unknown ids.
  const quoteMessageId = message.id;

  // Only what is drawn names the mentioned bots; copy, quote, and speech keep the original text.
  const blocks = useMemo(
    () =>
      readableMessageBlocks(
        mentions?.length
          ? withBlockMentions(
              message.blocks,
              mentions.map((bot) => ({ id: bot.botId, name: bot.name })),
            )
          : message.blocks,
      ),
    // The locale is a dependency because the status line is rendered in the active language.
    [message.blocks, mentions, locale],
  );
  const displayBlocks = useMemo(() => foldPeerSendBlocks(blocks), [blocks]);
  const visibleNarrationBlocks = renderableMessageBlocks(displayBlocks, showToolActivity);
  const fileChanges = visibleNarrationBlocks.flatMap((block) =>
    block.kind === "file_change" ? [block] : [],
  );
  const renderMention = useCallback(
    (id: string) => {
      const block = mentions?.find((bot) => bot.botId === id);
      return block ? (
        <BotMention
          block={block}
          avatarSet={peerBot(id)?.avatarSet}
          color={peerBot(id)?.color}
          onOpenBot={onOpenBot}
        />
      ) : undefined;
    },
    [mentions, onOpenBot, peerBot],
  );
  const replyBotId = message.replyPreview?.botId ?? replyParent?.botId;
  const speakerBot = message.botId ? peerBot?.(message.botId) : undefined;
  const peerReceipt = isPeerReceiptBlocks(message.blocks);
  const userBubbleBlocks = blocks.filter(
    (block) =>
      message.role === "user" &&
      !peerReceipt &&
      (block.kind === "text" ||
        block.kind === "image" ||
        (block.kind === "file" && block.mimeType.startsWith("image/"))),
  );
  const contextSources = message.contextSources ?? [];
  const messageContext = (
    <>
      {message.role === "bot" && !peerReceipt ? (
        <div
          data-testid="message-bot-heading"
          className="mb-3 mt-4 flex items-center gap-2.5 text-sm font-medium text-foreground"
          dir="auto"
        >
          <BotAvatar
            color={speakerBot?.color ?? FALLBACK_BOT_COLOR}
            avatarSet={speakerBot?.avatarSet}
            identity={message.botId}
            size={28}
            mood={happy ? "happy" : undefined}
          />
          {speakerName ?? speakerBot?.name ?? memberName?.(message.botId) ?? t`Bot`}
        </div>
      ) : null}
      <ReplyLine
        target={artifactTarget}
        message={message}
        fallbackText={replyParent ? previewMessageText(replyParent) : undefined}
        author={
          (message.replyPreview?.role ?? replyParent?.role) === "user"
            ? t`You`
            : ((replyBotId ? peerBot(replyBotId)?.name : undefined) ??
              memberName?.(replyBotId) ??
              t`Bot`)
        }
        onJump={onJumpToMessage}
      />
      {message.role === "user" && !peerReceipt && contextSources.length ? (
        <UserMessageContextSources sources={contextSources} className="mb-1" />
      ) : null}
    </>
  );
  const hoverActions = peerReceipt ? null : (
    <MessageHoverActions
      message={message}
      active={active}
      align={message.role === "user" ? "end" : "start"}
      onReply={onReply}
      // A question restored from the session's own history has no dispatch to cut back to,
      // so rewriting is offered only where the turn that sent it is still known.
      onEdit={onSubmitEdit && message.role === "user" && message.id.startsWith("input:")
        ? () => setEditing(true)
        : undefined}
      onFeedback={onFeedback}
      onPraised={praiseSpeaker}
      turnId={turnId}
      canRetry={canRetry}
      onRetry={onRetryTurn}
    />
  );
  const renderUserBubble = (key: string | number) => {
    const pictures = userBubbleBlocks.flatMap((part) =>
      part.kind === "image" || part.kind === "file"
        ? [{ artifactId: part.artifactId, name: part.name }]
        : [],
    );
    const written = userBubbleBlocks
      .flatMap((part) => (part.kind === "text" ? [part.text] : []))
      .join("\n\n");
    return (
      <div
        key={key}
        className="relative flex w-fit max-w-full flex-col items-end [@media(hover:none)]:w-full"
      >
        <div
          data-testid="message-user-bubble"
          data-quote-message-id={quoteMessageId}
          className={
            // A message that is only pictures is the picture: a bubble behind it would
            // only draw a ring of colour around the screenshot.
            written
              ? "max-w-full whitespace-pre-wrap wrap-anywhere rounded-[20px] rk-bubble-user px-[18px] py-3 text-body1 text-chat-user-foreground"
              : "max-w-full text-chat-user-foreground"
          }
          dir="auto"
        >
          {pictures.length ? (
            <div className={written ? "mb-2" : ""}>
              <UserMessageImages target={artifactTarget} images={pictures} />
            </div>
          ) : null}
          {written ? (
            <UserMessageText
              text={written}
              mentions={message.botMentions}
              mentionRefs={message.mentionRefs}
              resolveBot={(id) => {
                const bot = peerBot(id);
                return bot ? { color: bot.color, avatarSet: bot.avatarSet } : undefined;
              }}
              onOpenBot={onOpenBot}
            />
          ) : null}
        </div>
      </div>
    );
  };
  if (message.taskResult && message.botId) {
    const result = message.taskResult;
    const summary = message.blocks[1];
    const fileCount = message.blocks.filter(
      (block) => block.kind === "file" || block.kind === "image",
    ).length;
    // Same geometry as a normal reply bubble — only the tint marks it as its own session.
    return (
      <div
        data-testid="message-task-bubble"
        className="w-full max-w-full space-y-2.5 rounded-[20px] rk-bubble-bot rk-bubble-task px-[18px] py-3 text-body1 text-foreground"
        dir="auto"
      >
        <div className="flex items-start justify-between gap-4">
          <span className="min-w-0">{result.title}</span>
          <span className="shrink-0 text-[13px] text-muted-foreground">
            {result.status === "completed"
              ? "已完成"
              : result.status === "failed"
                ? "失败"
                : "已停止"}
          </span>
        </div>
        {summary?.kind === "text" ? (
          <p className="whitespace-pre-wrap text-muted-foreground">{summary.text}</p>
        ) : null}
        <Link
          className="inline-block font-medium underline-offset-4 hover:underline"
          to={`/app/${message.botId}?task=${result.taskSessionId}`}
        >
          查看结果{fileCount ? ` · ${fileCount} 个文件` : ""} →
        </Link>
      </div>
    );
  }
  if (isNarration) {
    if (visibleNarrationBlocks.length === 0) return null;
    if (isToolOnlyNarration(message.blocks, showToolActivity)) {
      return (
        <>
          {messageContext}
          <div className="relative">
            <ToolOnlyNarration blocks={visibleNarrationBlocks} live={isLive} />
            {hoverActions}
          </div>
        </>
      );
    }
    return (
      <>
        {messageContext}
        <div className="relative w-full min-w-0">
          <div className="flex w-full min-w-0 justify-start">
            <div
              data-testid="message-bot-bubble"
              className={cn("w-full min-w-0 space-y-2.5 text-body1 text-foreground")}
              dir="auto"
            >
              {message.routineName && (
                <div className="flex justify-end">
                  <span
                    data-testid="message-routine-label"
                    className="rounded-full border border-border/60 bg-background/70 px-2 py-0.5 text-[11px] leading-4 text-muted-foreground"
                  >
                    ◷ {message.routineName}
                  </span>
                </div>
              )}
              {!message.runId &&
              fileChanges.length > 0 &&
              fileChanges.length === visibleNarrationBlocks.length ? (
                <FileChangesCard changes={fileChanges} />
              ) : (
                groupActivityBlocks(visibleNarrationBlocks).map((segment, i) => {
                if (segment.kind === "activity" && needsTimeline(segment))
                  return (
                    <ActivityTimeline
                      key={i}
                      blocks={segment.blocks}
                      live={isLive}
                      activeBlock={visibleNarrationBlocks.at(-1)}
                      renderText={(block) => (
                        <div
                          data-quote-message-id={block.kind === "text" ? quoteMessageId : undefined}
                        >
                          <ChatMarkdown
                            streaming={
                              isLive &&
                              block.kind === "progress" &&
                              block === visibleNarrationBlocks.at(-1)
                            }
                            renderMention={renderMention}
                            renderLocalFile={!isLive ? renderLocalFile : undefined}
                          >
                            {block.text}
                          </ChatMarkdown>
                        </div>
                      )}
                    />
                  );
                const block = segment.kind === "activity" ? segment.blocks[0]! : segment.block;
                if (block.kind === "reasoning")
                  return (
                    <ReasoningActivity
                      key={i}
                      text={block.text}
                      live={isLive && block === visibleNarrationBlocks.at(-1)}
                    />
                  );
                if (block.kind === "figure")
                  return (
                    <FigureView
                      key={i}
                      visual={{
                        version: 1, kind: "figure", title: block.title, description: block.title, ref: block.ref,
                      }}
                    />
                  );
                if (block.kind === "steps") {
                  return (
                    <ToolActivityDisclosure
                      key={i}
                      live={isLive}
                      toolCount={toolStepCount(block.steps)}
                      durationMs={block.durationMs}
                    >
                      <ToolSteps
                        steps={block.steps}
                        currentIndex={isLive ? block.steps.length - 1 : undefined}
                        limit={isLive ? LIVE_TOOL_STEP_WINDOW : undefined}
                      />
                    </ToolActivityDisclosure>
                  );
                }
                if (block.kind === "file_change")
                  return (
                    <FileChangeCard
                      key={i}
                      path={block.path}
                      backup={block.backup}
                      before={block.before}
                      after={block.after}
                    />
                  );
                if (block.kind === "text" && block.preview)
                  return <LocalDocumentPreview key={i} preview={block.preview} message={message} />;
                if (block.kind === "text" || block.kind === "progress") {
                  return (
                    <div
                      key={i}
                      data-quote-message-id={block.kind === "text" ? quoteMessageId : undefined}
                    >
                      <PacedMarkdown
                        text={block.text}
                        streamKey={`${message.runId ?? message.id}:${visibleNarrationBlocks.indexOf(block)}`}
                        streaming={
                          isLive &&
                          message.role === "bot" &&
                          block === visibleNarrationBlocks.at(-1)
                        }
                        renderMention={renderMention}
                        renderLocalFile={
                          message.role === "bot" && !isLive ? renderLocalFile : undefined
                        }
                      />
                    </div>
                  );
                }
                return null;
                })
              )}
              {message.feedbackCard?.viz ? (
                <FeedbackVizCard viz={message.feedbackCard.viz} />
              ) : null}
            </div>
          </div>
          {deliveredFiles}
          {hoverActions}
        </div>
      </>
    );
  }
  return (
    <>
      {messageContext}
      <div
        className={cn(
          "relative flex flex-col gap-2",
          message.role === "user" && !peerReceipt && "items-end",
        )}
      >
        {groupActivityBlocks(visibleNarrationBlocks).map((segment, i) => {
          if (showToolActivity && segment.kind === "activity" && needsTimeline(segment))
            return (
              <ActivityTimeline
                key={i}
                blocks={segment.blocks}
                live={isLive}
                activeBlock={visibleNarrationBlocks.at(-1)}
                renderText={(block) => (
                  <PacedMarkdown
                    text={block.text}
                    streamKey={`${message.runId ?? message.id}:${visibleNarrationBlocks.indexOf(block)}`}
                    streaming={
                      isLive &&
                      message.role === "bot" &&
                      block === visibleNarrationBlocks.at(-1)
                    }
                    renderMention={renderMention}
                    renderLocalFile={!isLive ? renderLocalFile : undefined}
                  />
                )}
              />
            );
          const block = segment.kind === "activity" ? segment.blocks[0]! : segment.block;
          if (userBubbleBlocks.includes(block)) {
            if (block !== userBubbleBlocks[0]) return null;
            if (editing && onSubmitEdit)
              return (
                <QuestionEditor
                  key={`edit:${message.id}`}
                  initial={writtenText}
                  onCancel={() => setEditing(false)}
                  onSubmit={async (text) => {
                    await onSubmitEdit(message, text);
                    setEditing(false);
                  }}
                />
              );
            return renderUserBubble(i);
          }
          if (block.kind === "reasoning" && showToolActivity)
            return (
              <ReasoningActivity
                key={i}
                text={block.text}
                live={isLive && block === visibleNarrationBlocks.at(-1)}
              />
            );
          if (block.kind === "figure")
            return (
              <FigureView
                key={i}
                visual={{
                  version: 1, kind: "figure", title: block.title, description: block.title, ref: block.ref,
                }}
              />
            );
          if (block.kind === "steps" && shouldRenderToolCard(block, showToolActivity)) {
            return (
              <StandaloneToolActivity
                key={i}
                live={isLive}
                steps={block.steps}
                toolCount={toolStepCount(block.steps)}
                durationMs={block.durationMs}
              />
            );
          }
          if (isToolActivityBlock(block)) return null;
          if (block.kind === "handoff") {
            const from = memberName?.(block.fromBotId) ?? t`bot`;
            const to = memberName?.(block.toBotId) ?? t`bot`;
            return (
              <div
                key={i}
                className="flex items-center justify-center gap-2 py-1 text-[13.5px] text-muted-foreground"
              >
                <span>
                  ↪ {to} ← {from}
                </span>
                <span>{block.text}</span>
              </div>
            );
          }
          if (block.kind === "bot_message_sent" || block.kind === "bot_message_received") {
            const sent = block.kind === "bot_message_sent";
            if (
              block !==
              blocks.find((b) => b.kind === "bot_message_sent" || b.kind === "bot_message_received")
            )
              return null;
            const peer = peerExchange?.peerBotName ?? (sent ? block.toBotName : block.fromBotName);
            const peerBotId = sent ? block.toBotId : block.fromBotId;
            const count = peerExchange?.count ?? 1;
            const label =
              count > 1
                ? t`${plural(count, { one: `# message with ${peer}`, other: `# messages with ${peer}` })}`
                : sent
                  ? t`Messaged ${peer}`
                  : t`Message from ${peer}`;
            return (
              <CollaborationMarker
                key={i}
                peerName={peer}
                color={peerBot(peerBotId)?.color ?? FALLBACK_BOT_COLOR}
                avatarSet={peerBot(peerBotId)?.avatarSet}
                identity={peerBotId}
                label={label}
                onClick={() => onOpenPeerMessages({ peerBotId, peerBotName: peer })}
              />
            );
          }
          if (block.kind === "channel_message") {
            return (
              <div
                key={i}
                className="flex items-center justify-center gap-2 py-1 text-[13.5px] text-muted-foreground"
              >
                <span className="shrink-0">
                  {messageProviderLabel(block.provider, block.transport)}
                </span>
                <span>
                  {block.fromLabel}: {block.text}
                </span>
              </div>
            );
          }
          if (block.kind === "meta") {
            return (
              <div
                key={i}
                className="flex items-center justify-center gap-2 py-1 text-[13.5px] text-muted-foreground"
              >
                <span className="text-warning">◷</span>
                <span>{block.text}</span>
              </div>
            );
          }
          if (block.kind === "progress") {
            return (
              <div key={i} className="flex w-full min-w-0 justify-start">
                <div
                  data-testid="message-bot-bubble"
                  className={cn("w-full min-w-0 text-body1 text-foreground")}
                  dir="auto"
                >
                  <PacedMarkdown
                    text={block.text}
                    streamKey={`${message.runId ?? message.id}:${visibleNarrationBlocks.indexOf(block)}`}
                    streaming={isLive && block === visibleNarrationBlocks.at(-1)}
                    renderMention={renderMention}
                    renderLocalFile={
                      message.role === "bot" && !isLive ? renderLocalFile : undefined
                    }
                  />
                </div>
              </div>
            );
          }
          if (block.kind === "subagent") {
            return <SubagentCard key={i} block={block} />;
          }
          if (block.kind === "child_bot") {
            return (
              <div key={i} className="flex items-center gap-1.5 text-[15.5px]">
                <BotMention
                  block={block}
                  color={peerBot(block.botId)?.color}
                  avatarSet={peerBot(block.botId)?.avatarSet}
                  onOpenBot={onOpenBot}
                />
                {block.status === "created" ? null : (
                  <span className="text-muted-foreground">
                    {block.status === "archived" ? <Trans>archived</Trans> : <Trans>deleted</Trans>}
                  </span>
                )}
              </div>
            );
          }
          if (block.kind === "choice") {
            const botId = "botId" in artifactTarget ? artifactTarget.botId : message.botId;
            if (!botId) return null;
            return <ChoiceCard key={i} botId={botId} block={block} onBotChanged={onBotChanged} />;
          }
          if (block.kind === "app_connect") {
            const botId = "botId" in artifactTarget ? artifactTarget.botId : message.botId;
            if (!botId) return null;
            return (
              <div key={i} className="flex justify-start">
                <AppConnectCard
                  botId={botId}
                  threadId={message.threadId}
                  messageId={message.id}
                  block={block}
                />
              </div>
            );
          }
          if (block.kind === "chart") {
            return (
              <div key={i} className="flex justify-start">
                <ChartBlockView name={block.name} spec={block.spec} data={block.data} />
              </div>
            );
          }
          if (block.kind === "import_setup") {
            return (
              <div key={i} className="flex justify-start">
                <ImportSetupCard
                  botId={"botId" in artifactTarget ? artifactTarget.botId : message.botId}
                  block={block}
                  onOpen={onOpenImportSetup}
                />
              </div>
            );
          }
          if (block.kind === "mcp_approval") {
            const botId = "botId" in artifactTarget ? artifactTarget.botId : message.botId;
            if (!botId) return null;
            return (
              <div key={i} className="flex justify-start">
                <McpApprovalCard botId={botId} threadId={message.threadId} block={block} />
              </div>
            );
          }
          if (block.kind === "image") {
            return (
              <div
                key={i}
                className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <ArtifactImage
                  target={artifactTarget}
                  artifactId={block.artifactId}
                  name={block.name}
                />
              </div>
            );
          }
          if (block.kind === "file") {
            if (message.role === "bot") return null;
            return (
              <div
                key={i}
                className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <ArtifactFileCard
                  target={artifactTarget}
                  artifactId={block.artifactId}
                  name={block.name}
                  mimeType={block.mimeType}
                  size={block.size}
                />
              </div>
            );
          }
          if (block.kind === "file_change") {
            return (
              <div key={i} className="flex justify-start">
                <FileChangesCard changes={[block]} embedded={Boolean(message.runId) || isLive} />
              </div>
            );
          }
          if (block.kind === "text" && block.preview)
            return <LocalDocumentPreview key={i} preview={block.preview} message={message} />;
          if (block.kind === "text") {
            return (
              <div key={i} className="relative flex w-full min-w-0 flex-wrap justify-start">
                <div
                  data-testid="message-bot-bubble"
                  className={cn("w-full min-w-0 text-body1 text-foreground")}
                  dir="auto"
                >
                  <div data-quote-message-id={quoteMessageId}>
                    <PacedMarkdown
                      text={block.text}
                      streamKey={`${message.runId ?? message.id}:${visibleNarrationBlocks.indexOf(block)}`}
                      streaming={
                        isLive &&
                        message.role === "bot" &&
                        block === visibleNarrationBlocks.at(-1)
                      }
                      renderMention={renderMention}
                      renderLocalFile={
                        message.role === "bot" && !isLive ? renderLocalFile : undefined
                      }
                    />
                  </div>
                </div>
              </div>
            );
          }
          if (block.kind === "card") {
            return (
              <div key={i} className="flex justify-start">
                <div className="flex flex-col gap-2 rounded-[20px] rk-bubble-card px-5 py-4">
                  {block.lines.map((line) => (
                    <div key={line.k} className="flex items-baseline gap-2.5 text-[15px]">
                      <span className="text-success">✓</span>
                      <span className="font-semibold text-foreground">{line.k}</span>
                      <span className="text-muted-foreground">→</span>
                      <span>{line.v}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          }
          if (block.kind === "ask") {
            if (
              !isSecretAskBlock(block) &&
              !block.signInConnection &&
              block.approvalRequestId &&
              localInteraction(block.approvalRequestId)
            ) {
              return (
                <LocalInteraction
                  key={block.approvalRequestId}
                  id={block.approvalRequestId}
                  onRefresh={onRefresh}
                />
              );
            }
            return (
              <div
                key={i}
                className={`relative w-full min-w-0 ${isSecretAskBlock(block) ? "" : "max-w-xl"}`}
              >
                <AskCard
                  block={block}
                  canAnswer={canAnswer}
                  canDismiss={canDismiss}
                  onRefresh={onRefresh}
                  onAnswer={(text, fields, remember) =>
                    onAnswer(message, text, fields, undefined, remember)
                  }
                  onDismiss={() => onAnswer(message, "", undefined, true)}
                />
              </div>
            );
          }
          if (block.kind === "voice_task") {
            return (
              <div key={i} className="flex justify-start">
                <VoiceTaskCard block={block} botId={message.botId} />
              </div>
            );
          }
          if (block.kind === "voice_call") {
            // A call card normally lives in the voiceChat group; one that arrives
            // outside a group still renders as a card instead of an empty bubble.
            const seconds = block.durationSeconds;
            const duration =
              seconds !== undefined
                ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
                : "";
            return (
              <div key={i} className="flex justify-start">
                <div
                  data-testid="voice-chat-card"
                  className="flex items-center gap-2 rounded-[16px] border border-border/60 bg-card/60 px-3 py-2 text-sm text-muted-foreground"
                >
                  <Phone className="size-4 shrink-0" aria-hidden="true" />
                  <span className="font-medium text-foreground">{block.title || t`Phone call`}</span>
                  {duration ? <span className="tabular-nums">{duration}</span> : null}
                </div>
              </div>
            );
          }
          if (block.kind === "cloud_agent") return <CloudAgentCard key={i} block={block} />;
          if (block.kind === "skill_draft") {
            return (
              <div key={i} className="flex justify-start">
                <SkillDraftCard block={block} onRefresh={onRefresh} onAddRoutine={onAddRoutine} />
              </div>
            );
          }
          if (block.kind === "computer") {
            return (
              <div
                key={i}
                data-testid="computer-card"
                className="w-[340px] max-w-full rounded-[18px] border border-border rk-bubble-quote px-[18px] py-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[15px] font-medium text-foreground">
                    <Trans>Computer</Trans>
                  </span>
                  <span
                    className={
                      block.state === "Needs you"
                        ? "rounded-full bg-warning/15 px-[11px] py-1 text-[13px] text-warning"
                        : block.state === "Skipped"
                          ? "rounded-full bg-foreground/10 px-[11px] py-1 text-[13px] text-muted-foreground"
                          : block.state === "Done"
                            ? "rounded-full bg-success/15 px-[11px] py-1 text-[13px] text-success"
                            : "rounded-full bg-status-working/15 px-[11px] py-1 text-[13px] text-status-working"
                    }
                  >
                    {block.state === "Needs you"
                      ? t`Needs you`
                      : block.state === "Skipped"
                        ? t`Skipped`
                        : block.state === "Done"
                          ? t`Done`
                          : block.state}
                  </span>
                </div>
                <div className="my-2.5 text-[14.5px] leading-[1.5] text-foreground/75">
                  <ChatMarkdown
                    renderLocalFile={
                      message.role === "bot" && !isLive ? renderLocalFile : undefined
                    }
                  >
                    {block.text}
                  </ChatMarkdown>
                </div>
                <Button
                  type="button"
                  size="sm"
                  data-testid="computer-card-open"
                  onClick={() => onOpenComputer(message.botId)}
                >
                  <Trans>Open</Trans>
                </Button>
              </div>
            );
          }
          return null;
        })}
        {deliveredFiles}
        {hoverActions}
      </div>
    </>
  );
});

/** A bot named inline in its color. A deleted, archived, or missing bot keeps only its name. */
function BotMention({
  block,
  color,
  avatarSet,
  onOpenBot,
}: {
  block: ChildBotBlock;
  color: string | undefined;
  avatarSet?: BotAvatarSet;
  onOpenBot: (botId: string) => void;
}) {
  const live = block.status === "created" && color;
  const name = (
    <span
      dir="auto"
      className="font-medium"
      style={live ? { color: resolvePersonaColorDef(block.botId, color).light } : undefined}
    >
      {block.name}
    </span>
  );
  if (!live) {
    return (
      <span data-testid="bot-mention" className="inline-flex items-baseline gap-1.5">
        <UserRound className="size-4 self-center text-muted-foreground" aria-hidden="true" />
        {name}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-testid="bot-mention"
      onClick={() => onOpenBot(block.botId)}
      className="-mx-1 inline-flex items-baseline gap-1.5 rounded-md px-1 transition-colors hover:bg-accent"
    >
      <span className="self-center">
        <BotAvatar avatarSet={avatarSet} color={color} identity={block.botId} size={18} />
      </span>
      {name}
    </button>
  );
}

/**
 * Rewriting a question in place. The turn it opened is replaced, so the hint says what
 * happens to the conversation after it before the reader commits.
 */
function QuestionEditor({
  initial,
  onCancel,
  onSubmit,
}: {
  initial: string;
  onCancel: () => void;
  onSubmit: (text: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    try {
      await onSubmit(text.trim());
    } catch {
      // The caller reports the failure; the words stay here to be sent again.
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      data-testid="message-question-editor"
      className="flex w-full max-w-full flex-col items-end gap-2"
    >
      <textarea
        autoFocus
        dir="auto"
        value={text}
        aria-label={t`Edit message`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
        }}
        rows={Math.min(12, Math.max(2, text.split("\n").length))}
        className="w-full resize-none rounded-[20px] border border-border bg-background px-[18px] py-3 text-body1 text-foreground outline-none focus-visible:border-ring"
      />
      <p className="text-[12.5px] text-muted-foreground">
        <Trans>Editing restarts the conversation here. Later messages and files are removed.</Trans>
      </p>
      <div className="flex items-center gap-2">
        <Button variant="text" size="sm" disabled={busy} onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send()}>
          <Trans>Send</Trans>
        </Button>
      </div>
    </div>
  );
}
