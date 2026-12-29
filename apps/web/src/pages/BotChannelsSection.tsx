import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Spinner,
} from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChannelIcon } from "../components/ChannelIcon";
import {
  CHANNEL_DESCRIPTIONS,
  CHANNEL_IDS,
  CHANNEL_LABELS,
  CHANNEL_PRIVATE_ONLY,
  CHANNEL_SCAN_HINTS,
  botChannelsApi,
  botChannelsQueryKey,
  channelStatusText,
  type ChannelCard,
  type ChannelId,
} from "../lib/local-bot-channels";
import { localConnected } from "../lib/local-workbench";
import { errorText } from "../lib/user-error";

type ManualField = { name: string; label: string; placeholder?: string };

const MANUAL_FIELDS: Partial<Record<ChannelId, ManualField[]>> = {
  feishu: [
    { name: "appId", label: "App ID", placeholder: "cli_..." },
    { name: "appSecret", label: "App Secret" },
  ],
  wecom: [
    { name: "botId", label: "机器人 ID" },
    { name: "secret", label: "Secret" },
  ],
  qqbot: [
    { name: "appId", label: "AppID" },
    { name: "appSecret", label: "AppSecret" },
  ],
};

function statusDotClass(card: ChannelCard): string {
  if (card.status === "error") return "bg-red-500";
  if (card.status === "connected") return card.running === false ? "bg-amber-500" : "bg-emerald-500";
  return "bg-muted-foreground/40";
}

/** Bot settings → Channels: one card per chat channel, with QR or credential connection. */
export function BotChannelsSection({ botId }: { botId: string }) {
  const queryClient = useQueryClient();
  const [dialogChannel, setDialogChannel] = useState<ChannelId | null>(null);
  const [bindChannel, setBindChannel] = useState<ChannelId | null>(null);
  const [pending, setPending] = useState<{ channel: ChannelId; action: "disconnect" | "retry" } | null>(
    null,
  );
  const [actionError, setActionError] = useState("");
  const cardsQuery = useQuery({
    queryKey: botChannelsQueryKey(botId),
    queryFn: async () => (await botChannelsApi.cards(botId)).cards,
    enabled: localConnected(),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: botChannelsQueryKey(botId) }),
    [queryClient, botId],
  );

  if (!localConnected()) {
    return <p className="text-sm text-muted-foreground">本机服务未连接。</p>;
  }

  async function disconnect(channel: ChannelId) {
    setPending({ channel, action: "disconnect" });
    setActionError("");
    try {
      await botChannelsApi.disconnect(botId, channel);
      await refresh();
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setPending(null);
    }
  }

  async function retry(channel: ChannelId) {
    setPending({ channel, action: "retry" });
    setActionError("");
    try {
      await botChannelsApi.retry(botId, channel);
      await refresh();
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setPending(null);
    }
  }

  const cards = cardsQuery.data ?? [];
  const byChannel = new Map(cards.map((card) => [card.channel, card]));

  return (
    <div className="space-y-3" data-testid="bot-channels-section">
      {actionError ? (
        <p role="alert" className="text-sm text-destructive">
          {actionError}
        </p>
      ) : null}
      {cardsQuery.isPending ? (
        <p className="text-sm text-muted-foreground">加载中…</p>
      ) : cardsQuery.isError && !cardsQuery.data ? (
        <p role="alert" className="text-sm text-destructive">
          读取渠道状态失败：{errorText(cardsQuery.error)}
        </p>
      ) : (
        CHANNEL_IDS.map((channel) => {
          const card = byChannel.get(channel);
          const busy = pending?.channel === channel;
          return (
            <section
              key={channel}
              data-testid={`channel-card-${channel}`}
              className="rounded-xl border border-border bg-card/40 p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <ChannelIcon channel={channel} className="size-4 text-muted-foreground" />
                    <span className="text-sm font-medium">{CHANNEL_LABELS[channel]}</span>
                    {CHANNEL_PRIVATE_ONLY.has(channel) ? (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        仅私聊
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">{CHANNEL_DESCRIPTIONS[channel]}</p>
                  <p
                    data-testid={`channel-status-${channel}`}
                    className={`flex items-center gap-1.5 text-xs ${
                      card?.status === "error" ? "text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`inline-block size-1.5 shrink-0 rounded-full ${statusDotClass(card ?? { channel, status: "disconnected" })}`}
                    />
                    <span className="break-words">{channelStatusText(card)}</span>
                  </p>
                  {card && card.status !== "disconnected" ? (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span
                        data-testid={`channel-owner-${channel}`}
                        className={card.owner?.confirmed ? "text-emerald-600" : "text-muted-foreground"}
                      >
                        {card.owner?.confirmed
                          ? "主人：已确认"
                          : "主人：未确认，其他人发消息按访客处理"}
                      </span>
                      <button
                        type="button"
                        data-testid={`channel-bind-${channel}`}
                        className="text-primary hover:underline"
                        onClick={() => setBindChannel(channel)}
                      >
                        {card.owner?.confirmed ? "换绑" : "确认是我"}
                      </button>
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!card || card.status === "disconnected" ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => setDialogChannel(channel)}
                    >
                      连接
                    </Button>
                  ) : card.status === "connected" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void disconnect(channel)}
                    >
                      {busy ? "断开中…" : "断开"}
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void disconnect(channel)}
                      >
                        断开
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => void retry(channel)}
                      >
                        {busy ? "重试中…" : "重试"}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </section>
          );
        })
      )}
      {dialogChannel ? (
        <ChannelConnectDialog
          key={dialogChannel}
          botId={botId}
          channel={dialogChannel}
          onClose={() => setDialogChannel(null)}
          onDone={async () => {
            setDialogChannel(null);
            await refresh();
          }}
        />
      ) : null}
      {bindChannel ? (
        <ChannelOwnerBindDialog
          key={bindChannel}
          botId={botId}
          channel={bindChannel}
          onClose={() => setBindChannel(null)}
          onBound={refresh}
        />
      ) : null}
    </div>
  );
}

/** Let the Bot recognise its owner: the desktop shows a short code to send from the owner's chat once. */
function ChannelOwnerBindDialog({
  botId,
  channel,
  onClose,
  onBound,
}: {
  botId: string;
  channel: ChannelId;
  onClose: () => void;
  onBound: () => Promise<void> | void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const startedAtRef = useRef(Date.now());

  const generate = useCallback(async () => {
    setLoading(true);
    setError("");
    setCopied(false);
    startedAtRef.current = Date.now();
    try {
      const generated = await botChannelsApi.ownerCode(botId, channel);
      setCode(generated.code);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [botId, channel]);

  useEffect(() => {
    void generate();
  }, [generate]);

  // While the dialog is open, watch for the owner finishing the bind in their chat.
  useEffect(() => {
    if (confirmed) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const status = await botChannelsApi.ownerStatus(botId, channel);
        if (stopped) return;
        if (status.confirmed && (status.decidedAt ?? 0) >= startedAtRef.current) {
          setConfirmed(true);
          await onBound();
          return;
        }
      } catch {
        // Transient poll failure: try again on the next tick.
      }
      if (!stopped) timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 2000);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [botId, channel, confirmed, onBound]);

  const command = code ? `/bindowner ${code}` : "";

  async function copy() {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      // Clipboard unavailable; the command stays visible to type.
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-[420px]">
        <div data-testid="channel-bind-dialog" data-channel={channel} className="space-y-4">
          <DialogHeader>
            <DialogTitle>让 Bot 认出你</DialogTitle>
            <DialogDescription>
              {confirmed
                ? `以后在${CHANNEL_LABELS[channel]}里，你就是这个 Bot 的主人；其他人发消息按访客处理。`
                : `在${CHANNEL_LABELS[channel]}里私聊这个 Bot，发送下面这条命令，10 分钟内有效。发送成功的账号就是它的主人，其他人发消息按访客处理。`}
            </DialogDescription>
          </DialogHeader>
          {confirmed ? (
            <p
              data-testid="channel-bind-success"
              className="py-6 text-center text-sm font-medium text-emerald-600"
            >
              已确认，这个 Bot 认识你了
            </p>
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Spinner />
              <span>正在生成确认命令…</span>
            </div>
          ) : error ? (
            <p role="alert" className="py-4 text-center text-sm text-destructive break-words">
              {error}
            </p>
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
              <code data-testid="channel-bind-command" className="text-sm font-medium select-all">
                {command}
              </code>
              <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
                {copied ? "已复制" : "复制"}
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            {confirmed ? (
              <Button type="button" onClick={onClose}>
                完成
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={loading}
                  onClick={() => void generate()}
                >
                  重新生成
                </Button>
                <Button type="button" onClick={onClose}>
                  关闭
                </Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Connect flow for one channel: QR scan when available, credentials as the fallback path. */
function ChannelConnectDialog({
  botId,
  channel,
  onClose,
  onDone,
}: {
  botId: string;
  channel: ChannelId;
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const fields = MANUAL_FIELDS[channel];
  const scanAvailable = channel !== "wecom";
  const [phase, setPhase] = useState<"loading" | "qr" | "expired" | "error" | "done">(
    scanAvailable ? "loading" : "done",
  );
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [error, setError] = useState("");
  const [manualOpen, setManualOpen] = useState(!scanAvailable);
  const [values, setValues] = useState<Record<string, string>>({});
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState("");
  const sessionKeyRef = useRef<string | undefined>(undefined);
  const qrRef = useRef("");
  const cancelledRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const startLogin = useCallback(async () => {
    setPhase("loading");
    setError("");
    try {
      const started = await botChannelsApi.loginStart(botId, channel);
      if (cancelledRef.current) return;
      qrRef.current = started.qrDataUrl;
      setQrDataUrl(started.qrDataUrl);
      sessionKeyRef.current = (started as { sessionKey?: string }).sessionKey;
      setPhase("qr");
    } catch (cause) {
      if (cancelledRef.current) return;
      setPhase("error");
      setError(errorText(cause));
    }
  }, [botId, channel]);

  useEffect(() => {
    cancelledRef.current = false;
    if (scanAvailable) void startLogin();
    return () => {
      cancelledRef.current = true;
    };
  }, [scanAvailable, startLogin]);

  useEffect(() => {
    if (phase !== "qr") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped || cancelledRef.current) return;
      try {
        const result = await botChannelsApi.loginWait(botId, channel, sessionKeyRef.current);
        if (stopped || cancelledRef.current) return;
        if (result.status === "done") {
          setPhase("done");
          await onDoneRef.current();
          return;
        }
        if (result.status === "expired") {
          setPhase("expired");
          setError(result.error ?? "二维码已过期，请刷新");
          return;
        }
        if (result.status === "error") {
          setPhase("error");
          setError(result.error ?? "连接失败，请重试");
          return;
        }
        if (result.qrDataUrl && result.qrDataUrl !== qrRef.current) {
          qrRef.current = result.qrDataUrl;
          setQrDataUrl(result.qrDataUrl);
        }
      } catch {
        // Transient poll failure: try again on the next tick.
      }
      if (!stopped) timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 600);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, botId, channel]);

  async function connectManual(event: FormEvent) {
    event.preventDefault();
    if (manualBusy || !fields) return;
    setManualBusy(true);
    setManualError("");
    try {
      const payload: Record<string, string> = {};
      for (const field of fields) payload[field.name] = (values[field.name] ?? "").trim();
      await botChannelsApi.connect(botId, channel, payload);
      await onDoneRef.current();
    } catch (cause) {
      setManualError(errorText(cause));
    } finally {
      setManualBusy(false);
    }
  }

  const manualForm = fields ? (
    <form onSubmit={connectManual} className="space-y-3" data-testid="channel-manual-form">
      {fields.map((field) => (
        <label key={field.name} className="block space-y-1 text-xs text-muted-foreground">
          <span>{field.label}</span>
          <Input
            aria-label={field.label}
            name={field.name}
            value={values[field.name] ?? ""}
            placeholder={field.placeholder}
            autoComplete="off"
            disabled={manualBusy}
            onChange={(event) =>
              setValues((current) => ({ ...current, [field.name]: event.target.value }))
            }
          />
        </label>
      ))}
      {manualError ? (
        <p role="alert" className="text-xs text-destructive break-words">
          {manualError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={manualBusy}>
          取消
        </Button>
        <Button type="submit" disabled={manualBusy}>
          {manualBusy ? "连接中…" : "连接"}
        </Button>
      </div>
    </form>
  ) : null;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-[420px]">
        <div data-testid="channel-dialog" data-channel={channel} className="space-y-4">
          <DialogHeader>
            <DialogTitle>连接{CHANNEL_LABELS[channel]}</DialogTitle>
            {scanAvailable && !manualOpen && CHANNEL_SCAN_HINTS[channel] ? (
              <DialogDescription>{CHANNEL_SCAN_HINTS[channel]}</DialogDescription>
            ) : null}
          </DialogHeader>

          {scanAvailable && !manualOpen ? (
            <div className="space-y-3">
              {phase === "loading" ? (
                <div className="flex flex-col items-center gap-2 py-10 text-sm text-muted-foreground">
                  <Spinner />
                  <span>正在生成二维码…</span>
                </div>
              ) : null}
              {phase === "qr" ? (
                <div className="flex flex-col items-center gap-2">
                  <img
                    data-testid="channel-qr"
                    src={qrDataUrl}
                    alt={`${CHANNEL_LABELS[channel]}二维码`}
                    className="size-56 rounded-lg border border-border bg-white p-2"
                  />
                  <span className="text-xs text-muted-foreground">等待扫码确认…</span>
                </div>
              ) : null}
              {phase === "expired" || phase === "error" ? (
                <div className="flex flex-col items-center gap-3 py-8 text-center">
                  <p role="alert" className="text-sm text-destructive">
                    {error || (phase === "expired" ? "二维码已过期" : "生成二维码失败")}
                  </p>
                  <Button type="button" variant="outline" onClick={() => void startLogin()}>
                    刷新二维码
                  </Button>
                </div>
              ) : null}
              {phase === "done" ? (
                <p className="py-8 text-center text-sm text-muted-foreground">连接成功</p>
              ) : null}
              <div className="flex justify-center">
                <Button type="button" variant="outline" onClick={onClose}>
                  取消
                </Button>
              </div>
            </div>
          ) : null}

          {manualOpen ? (
            manualForm
          ) : (
            <button
              type="button"
              data-testid="channel-manual-toggle"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setManualOpen(true)}
            >
              ▸ 手动配置
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
