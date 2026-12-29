import { useEffect, useMemo, useState } from "react";
import type { Snapshot } from "../../../../packages/workbench/src/contracts";
import { ConnectionSettings } from "../components/local-workbench/ConnectionSettings";
import { WorkbenchClient } from "../components/local-workbench/client";
import { MemoryCenter } from "../components/local-workbench/MemoryCenter";
import { localConnection } from "../lib/local-workbench";
import "./local-knowledge-settings.css";

/** Reuse the existing native-service views inside the selected product shell. */
export function LocalKnowledgeSettings({
  botId,
  spaceId,
  view = "memory",
  onBusyChange,
}: {
  botId?: string;
  /** Limits a workspace page to the bots of this space; absent on account-wide pages. */
  spaceId?: string;
  view?: "memory" | "connections";
  onBusyChange?: (busy: boolean) => void;
}) {
  const [connection, setConnection] = useState<{ origin: string; token: string }>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  const client = useMemo(
    () => connection && new WorkbenchClient(connection.origin, connection.token),
    [connection],
  );
  useEffect(() => {
    let active = true;
    void localConnection()
      .then((value) => {
        if (!value) throw new Error("本机服务未连接");
        if (active) setConnection(value);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!client || view !== "memory") return;
    let active = true;
    void client
      .request<Snapshot>("/api/snapshot")
      .then((value) => {
        if (active) setSnapshot(value);
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
    };
  }, [client, view]);
  return (
    <div className="local-knowledge space-y-6">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {view === "memory" && client && snapshot && (
        <MemoryCenter
          client={client}
          bots={snapshot.bots.filter(
            (bot) =>
              !bot.archivedAt &&
              (!botId || bot.id === botId) &&
              (!spaceId || (bot.spaceId ?? "local") === spaceId),
          )}
          conversations={snapshot.conversations}
          initialBotId={botId}
          onBusyChange={onBusyChange}
        />
      )}
      {client && view === "connections" && (
        <ConnectionSettings
          client={client}
          embedded
          onBusyChange={onBusyChange}
          onChanged={() => undefined}
        />
      )}
    </div>
  );
}
