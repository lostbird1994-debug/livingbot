import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@livingbot/contracts";
import { BotAvatar } from "@livingbot/ui-web";

/**
 * The reply before it has said anything: the bot's own head over three marks that rise in turn,
 * in the same frame the answer will use. It is drawn from the send itself, so pressing Enter
 * shows one movement — the question and the reply already waiting under it — instead of a status
 * line that arrives on its own a moment later.
 */
export function PendingReply({
  botId,
  name,
  color,
  avatarSet,
}: {
  /** The bot the question went to; without one (a group) only the marks are drawn. */
  botId?: string;
  name?: string;
  color?: string;
  avatarSet?: BotAvatarSet;
}) {
  const { t } = useLingui();
  return (
    <div data-testid="pending-reply" className="group/message relative">
      <div className="relative flex justify-start">
        <div className="relative w-full min-w-0 max-w-full">
          {botId ? (
            <div
              data-testid="pending-reply-heading"
              className="mb-3 mt-4 flex items-center gap-2.5 text-sm font-medium text-foreground"
              dir="auto"
            >
              <BotAvatar color={color ?? ""} avatarSet={avatarSet} identity={botId} size={28} />
              {name ?? t`Bot`}
            </div>
          ) : null}
          {/* No words: the marks say it is coming. The label is for assistive tech only. */}
          <div
            role="status"
            aria-label={t`Working…`}
            data-testid="pending-reply-dots"
            className="pending-reply-dots flex min-h-10 items-center gap-1.5 px-1 text-muted-foreground"
          >
            <span />
            <span />
            <span />
          </div>
        </div>
      </div>
    </div>
  );
}
