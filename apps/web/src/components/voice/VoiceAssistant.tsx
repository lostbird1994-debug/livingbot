import type { Bot } from "@livingbot/contracts";
import { Button } from "@livingbot/ui-web";
import { MicOff } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { announcementLine, announcer } from "../../lib/announcer";
import {
  getSnapshot as getCallSnapshot,
  startCall,
  useCallSession,
} from "../../lib/call-session";
import { dictation } from "../../lib/dictation";
import { useSpaceRpc } from "../../lib/space-rpc";
import { speaker } from "../../lib/tts";
import {
  readBotVoicePreferences,
  subscribeVoiceAssistantPrefs,
  voicePreferencesRevision,
} from "../../lib/voice-assistant-pref";
import { configureVoiceWake, subscribeVoiceWake, type VoiceWakeStatus } from "../../lib/voice-wake";
import { type WakeMatch, type WakeTarget, matchWake } from "../../lib/wake-word";

type WakeHit = WakeMatch<WakeTarget>;

/** A run that is still the bot's own work; the moment it ends is worth hearing about. */
const ACTIVE_RUN = new Set(["queued", "running", "leased"]);

type Flag = { status: string; preview: string; updatedAt: string; enabled: boolean };

/**
 * The two things a voice assistant does when nobody is talking to it: it listens for its own
 * name, and it says the one message that matters.
 *
 * Mounted once by the shell. The local listener is always armed for the Bots that turned on
 * "允许语音唤醒", and it pauses the instant a call, dictation or the Bot's own voice needs the
 * microphone. A wake hit starts a normal call; there is no separate standby panel or shortcut.
 */
export function VoiceAssistant({
  bots,
  activeBotId,
  onWake,
}: {
  bots: Bot[];
  /** The bot whose chat is on screen: its own news is not read out while you look at it. */
  activeBotId?: string | null;
  onWake?: (botId: string) => void;
}) {
  const rpc = useSpaceRpc();
  const call = useCallSession();
  const prefsRevision = useSyncExternalStore(
    subscribeVoiceAssistantPrefs,
    voicePreferencesRevision,
    () => 0,
  );
  const [restart, setRestart] = useState(0);
  const [wakeStatus, setWakeStatus] = useState<VoiceWakeStatus | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [dictating, setDictating] = useState(false);

  const botsRef = useRef(bots);
  botsRef.current = bots;
  const wakeHandler = useRef(onWake);
  wakeHandler.current = onWake;
  const viewing = useRef(activeBotId);
  viewing.current = activeBotId;
  const callRef = useRef(call);
  callRef.current = call;
  const targets = () =>
    botsRef.current
      .filter((bot) => !bot.archivedAt && readBotVoicePreferences(bot.id).wakeEnabled)
      .map((bot) => ({
        id: bot.id,
        name: bot.name,
        aliases: readBotVoicePreferences(bot.id).aliases,
      }));
  const startBot = (hit: WakeHit) => {
    const bot = botsRef.current.find((item) => item.id === hit.bot.id);
    if (!bot) return;
    // Same full-duplex call the Call button starts; the wake remainder is the first turn.
    startCall({
      botId: bot.id,
      botName: bot.name,
      botColor: bot.color,
      botAvatarSet: bot.avatarSet,
      realtime: true,
      firstUtterance: hit.rest,
    });
    wakeHandler.current?.(bot.id);
  };
  const startBotRef = useRef(startBot);
  startBotRef.current = startBot;

  // Tell the backend which Bots want a wake word (and pause it while the mic belongs to a call,
  // dictation or the Bot's own voice). Listening starts as soon as any Bot has "允许语音唤醒" on.
  const wakePaused = Boolean(call) || speaking || dictating;
  const wakePausedRef = useRef(wakePaused);
  wakePausedRef.current = wakePaused;
  const lastConfig = useRef("");
  useEffect(() => {
    const bots = targets();
    const key = `${JSON.stringify(bots)}\u0000${wakePaused}\u0000${restart}`;
    if (key === lastConfig.current) return;
    lastConfig.current = key;
    let cancelled = false;
    const timer = setTimeout(() => {
      void configureVoiceWake({ bots, paused: wakePaused }).then((status) => {
        if (!cancelled && status) setWakeStatus(status);
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bots, prefsRevision, wakePaused, restart]);

  // Own playback and the caller's dictation make the mic useless as ears: anything heard then is
  // the app talking to itself.
  useEffect(() => {
    const offSpeaker = speaker.subscribe((snapshot) => {
      setSpeaking(snapshot.status !== "idle");
    });
    const offDictation = dictation.subscribe((snapshot) => {
      setDictating(snapshot.status === "listening");
    });
    return () => {
      offSpeaker();
      offDictation();
    };
  }, []);

  // The backend's local listener outlives renders; a wake hit starts that Bot's call directly.
  // A wake call is just a call: once it is hung up nothing lingers on screen.
  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = async () => {
      while (!controller.signal.aborted) {
        try {
          await subscribeVoiceWake((event) => {
            if (controller.signal.aborted || wakePausedRef.current || callRef.current) return;
            const hit = matchWake(event.word, targets());
            if (!hit) return;
            startBotRef.current(hit);
          }, controller.signal);
        } catch {
          // Backend restarted or unreachable: try again shortly.
        }
        if (controller.signal.aborted) return;
        await new Promise<void>((resolve) => {
          retry = setTimeout(resolve, 1500);
        });
      }
    };
    void connect();
    return () => {
      controller.abort();
      if (retry) clearTimeout(retry);
    };
  }, []);

  useEffect(() => {
    announcer.setBlockedCheck(() => Boolean(getCallSnapshot()));
    return () => {
      announcer.clear();
      announcer.setBlockedCheck(() => true);
    };
  }, []);

  const seen = useRef(new Map<string, Flag>());
  const lastObserved = useRef(new Map<string, string | null>());
  const requests = useRef(new Map<string, number>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      requests.current.clear();
    };
  }, []);
  useEffect(() => {
    const next = new Map<string, Flag>();
    for (const bot of bots) {
      const enabled = !bot.archivedAt && readBotVoicePreferences(bot.id).notifyEnabled;
      next.set(bot.id, {
        status: bot.status,
        preview: bot.preview,
        updatedAt: bot.updatedAt,
        enabled,
      });
      const previous = seen.current.get(bot.id);
      const prime = !previous?.enabled;
      if (!enabled || (!prime && ACTIVE_RUN.has(bot.status))) continue;
      if (
        !prime &&
        previous.preview === bot.preview &&
        previous.status === bot.status &&
        previous.updatedAt === bot.updatedAt
      )
        continue;
      const allowed = () =>
        readBotVoicePreferences(bot.id).notifyEnabled &&
        !(
          viewing.current === bot.id &&
          document.visibilityState === "visible" &&
          document.hasFocus()
        ) &&
        !getCallSnapshot();
      const request = (requests.current.get(bot.id) ?? 0) + 1;
      requests.current.set(bot.id, request);
      void rpc.threads
        .get({ botId: bot.id })
        .then(async (snapshot) => {
          if (
            !alive.current ||
            requests.current.get(bot.id) !== request ||
            !readBotVoicePreferences(bot.id).notifyEnabled
          )
            return;
          const message = [...snapshot.messages]
            .reverse()
            .find(
              (message) =>
                message.role === "bot" &&
                !message.id.startsWith("progress:") &&
                !message.id.startsWith("subagent:") &&
                message.blocks.some((block) => block.kind === "text"),
            );
          const hadBaseline = lastObserved.current.has(bot.id);
          const previousId = lastObserved.current.get(bot.id);
          lastObserved.current.set(bot.id, message?.id ?? null);
          if (snapshot.run && ACTIVE_RUN.has(snapshot.run.status)) return;
          if (!message || prime || !hadBaseline || previousId === message.id || !allowed()) return;
          const text = message.blocks
            .filter((block) => block.kind === "text")
            .map((block) => block.text)
            .join("\n\n");
          const notification = await rpc.voice.prepare({
            botId: bot.id,
            text: text.slice(0, 20000),
            purpose: "notification",
          });
          if (
            !alive.current ||
            requests.current.get(bot.id) !== request ||
            !allowed() ||
            !notification.ready
          )
            return;
          const line = notification.announcement ?? announcementLine(bot.name, notification.utterances.join(""));
          if (line) announcer.announce(line, bot.id, allowed);
        })
        .catch(() => {
          /* The chat remains authoritative when a notification cannot load. */
        });
    }
    seen.current = next;
  }, [bots, prefsRevision, rpc]);

  const trouble =
    wakeStatus?.state === "error" || wakeStatus?.state === "unavailable"
      ? (wakeStatus.error ?? "语音唤醒不可用")
      : null;

  // The only surface left: when the wake listener cannot run, say so where the user can retry.
  if (!trouble) return null;

  return (
    <section
      data-testid="voice-wake-error"
      aria-label="语音唤醒"
      className="fixed bottom-4 start-4 z-[60] flex max-w-96 items-center gap-3 rounded-2xl border border-border bg-card/95 p-3 shadow-sm backdrop-blur"
    >
      <MicOff className="size-5 text-destructive" />
      <div className="min-w-0" role="status">
        <p className="truncate text-sm">语音唤醒失败</p>
        <p className="truncate text-xs text-muted-foreground">{trouble}</p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          lastConfig.current = "";
          setRestart((value) => value + 1);
        }}
      >
        重试
      </Button>
    </section>
  );
}
