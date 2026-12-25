export type FileChange = {
  path: string;
  backup?: string;
  before: string;
  after: string;
};

/** A file the bot changed: the old text stays in the backup, the card shows both sides. */
export function FileChangeCard({
  path,
  backup,
  before,
  after,
  embedded = false,
}: FileChange & { embedded?: boolean }) {
  const added = after.length - before.length;
  return (
    <section
      className="rounded-[12px] border border-border/60 bg-muted/20 px-3.5 py-2.5 text-[13px]"
      data-testid="file-change-card"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {embedded ? null : <span className="font-medium">已改好</span>}
        <span className={embedded ? "min-w-0 break-all font-medium" : "min-w-0 break-all text-muted-foreground"}>{path}</span>
        {before && (
          <span className={added < 0 ? "text-muted-foreground" : "text-success"}>
            {added >= 0 ? `+${added}` : added} 字
          </span>
        )}
      </div>
      <details className="mt-1.5">
        <summary className="w-fit cursor-pointer text-muted-foreground">修改前后全文</summary>
        <div className="mt-1.5 space-y-2">
          <div>
            <p className="text-[12px] text-muted-foreground">修改前</p>
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[8px] bg-background/70 p-2 text-[12.5px]">
              {before || "（新文件）"}
            </pre>
          </div>
          <div>
            <p className="text-[12px] text-muted-foreground">修改后</p>
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[8px] bg-background/70 p-2 text-[12.5px]">
              {after}
            </pre>
          </div>
        </div>
      </details>
      {backup && <p className="mt-1.5 break-all text-[12px] text-muted-foreground">备份：{backup}</p>}
    </section>
  );
}

/** One file reads like its own change; a burst of edits folds under a single summary. */
export function FileChangesCard({
  changes,
  embedded = false,
}: {
  changes: readonly FileChange[];
  embedded?: boolean;
}) {
  if (changes.length === 0) return null;
  if (changes.length === 1) return <FileChangeCard {...changes[0]!} embedded={embedded} />;
  const files = new Set(changes.map((change) => change.path)).size;
  return (
    <section
      className="rounded-[12px] border border-border/60 bg-muted/20 px-3.5 py-2.5 text-[13px]"
      data-testid="file-change-group"
    >
      <details>
        <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {embedded ? null : <span className="font-medium">已改好</span>}
          <span className={embedded ? "font-medium" : "text-muted-foreground"}>{files} 个文件</span>
        </summary>
        <div className="mt-2 space-y-2">
          {changes.map((change, i) => (
            <FileChangeCard key={`${change.path}:${i}`} {...change} embedded={embedded} />
          ))}
        </div>
      </details>
    </section>
  );
}
