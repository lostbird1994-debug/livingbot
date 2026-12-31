import { ChatMarkdown } from "@livingbot/chat-ui/web";

type ReportMetric = { label: string; value: string; detail?: string };
type ReportPoint = { label: string; value: number };
type ReportLink = { label: string; url: string; detail?: string };

type ReportBlock =
  | { type: "text"; title?: string; text: string }
  | { type: "metrics"; items: ReportMetric[] }
  | { type: "table"; title?: string; columns: string[]; rows: string[][] }
  | { type: "chart"; title?: string; style?: "bar" | "line"; points: ReportPoint[] }
  | { type: "links"; title?: string; items: ReportLink[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseBlocks(props: unknown): ReportBlock[] {
  if (!isRecord(props) || !Array.isArray(props.blocks)) return [];
  const blocks: ReportBlock[] = [];
  for (const raw of props.blocks) {
    if (!isRecord(raw)) continue;
    const title = readString(raw.title);
    switch (raw.type) {
      case "text": {
        const text = readString(raw.text);
        if (text) blocks.push({ type: "text", text, ...(title ? { title } : {}) });
        break;
      }
      case "metrics": {
        if (!Array.isArray(raw.items)) break;
        const items: ReportMetric[] = [];
        for (const item of raw.items) {
          if (!isRecord(item)) continue;
          const label = readString(item.label);
          const value = readString(item.value);
          const detail = readString(item.detail);
          if (label !== undefined && value !== undefined) {
            items.push({ label, value, ...(detail ? { detail } : {}) });
          }
        }
        if (items.length) blocks.push({ type: "metrics", items });
        break;
      }
      case "table": {
        if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) break;
        const columns = raw.columns.filter((entry): entry is string => typeof entry === "string");
        const rows = raw.rows
          .map((row) =>
            Array.isArray(row)
              ? row.map((cell) => (typeof cell === "string" ? cell : String(cell ?? "")))
              : undefined,
          )
          .filter((row): row is string[] => row !== undefined);
        if (columns.length && rows.length) {
          blocks.push({ type: "table", columns, rows, ...(title ? { title } : {}) });
        }
        break;
      }
      case "chart": {
        if (!Array.isArray(raw.points)) break;
        const points: ReportPoint[] = [];
        for (const point of raw.points) {
          if (!isRecord(point)) continue;
          const label = readString(point.label);
          const value = typeof point.value === "number" && Number.isFinite(point.value)
            ? point.value
            : undefined;
          if (label !== undefined && value !== undefined) points.push({ label, value });
        }
        if (points.length) {
          blocks.push({
            type: "chart",
            points,
            ...(title ? { title } : {}),
            ...(raw.style === "line" || raw.style === "bar" ? { style: raw.style } : {}),
          });
        }
        break;
      }
      case "links": {
        if (!Array.isArray(raw.items)) break;
        const items: ReportLink[] = [];
        for (const item of raw.items) {
          if (!isRecord(item)) continue;
          const label = readString(item.label);
          const url = readString(item.url);
          const detail = readString(item.detail);
          if (label !== undefined && url && /^https?:\/\//i.test(url)) {
            items.push({ label, url, ...(detail ? { detail } : {}) });
          }
        }
        if (items.length) blocks.push({ type: "links", items, ...(title ? { title } : {}) });
        break;
      }
      default:
        break;
    }
  }
  return blocks;
}

function blockTitle(title: string | undefined) {
  if (!title) return null;
  return <div className="mb-2 text-xs font-medium text-muted-foreground">{title}</div>;
}

function formatNumber(value: number): string {
  return Number.isInteger(value)
    ? value.toLocaleString("zh-CN")
    : value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

function ReportChart({ block }: { block: Extract<ReportBlock, { type: "chart" }> }) {
  const values = block.points.map((point) => point.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const range = max - min || 1;
  const zero = ((0 - min) / range) * 100;
  return (
    <div>
      {blockTitle(block.title)}
      {block.style === "line" ? (
        <div>
          <svg
            viewBox="0 0 600 164"
            className="h-40 w-full text-primary"
            role="img"
            aria-label={block.title ?? "趋势图"}
            preserveAspectRatio="none"
          >
            <line
              x1="0"
              x2="600"
              y1={164 - ((0 - min) / range) * 148}
              y2={164 - ((0 - min) / range) * 148}
              className="stroke-border"
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              points={block.points
                .map((point, index) => {
                  const x =
                    block.points.length === 1 ? 300 : (index / (block.points.length - 1)) * 600;
                  const y = 164 - ((point.value - min) / range) * 148;
                  return `${x},${y}`;
                })
                .join(" ")}
            />
            {block.points.map((point, index) => {
              const x =
                block.points.length === 1 ? 300 : (index / (block.points.length - 1)) * 600;
              const y = 164 - ((point.value - min) / range) * 148;
              return (
                <circle key={`${index}-${point.label}`} cx={x} cy={y} r="4" fill="currentColor">
                  <title>{`${point.label}: ${formatNumber(point.value)}`}</title>
                </circle>
              );
            })}
          </svg>
          <div className="mt-1 flex gap-1">
            {block.points.map((point, index) => (
              <span
                key={`${index}-${point.label}`}
                className="min-w-0 flex-1 truncate text-center text-[10px] text-muted-foreground"
                title={point.label}
              >
                {point.label}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div>
          <div className="flex h-36 items-stretch gap-1">
            {block.points.map((point, index) => {
              const fraction = (point.value - min) / range;
              const height = Math.max(0, fraction * 100);
              const bottom = point.value >= 0 ? zero : zero + fraction * 100;
              return (
                <div
                  key={`${index}-${point.label}`}
                  className="flex min-w-0 flex-1 flex-col items-center"
                  title={`${point.label}: ${formatNumber(point.value)}`}
                >
                  <div className="relative w-full flex-1">
                    <div
                      className="absolute inset-x-0 h-px bg-border"
                      style={{ bottom: `${zero}%` }}
                    />
                    <div
                      className={`absolute left-1/2 w-3/4 max-w-8 -translate-x-1/2 rounded-t-[3px] ${
                        point.value >= 0 ? "bg-primary/75" : "bg-muted-foreground/40"
                      }`}
                      style={{
                        bottom: `${bottom}%`,
                        height: `${point.value === 0 ? 0 : Math.max(height, 1)}%`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-1 flex gap-1">
            {block.points.map((point, index) => (
              <span
                key={`${index}-${point.label}`}
                className="min-w-0 flex-1 truncate text-center text-[10px] text-muted-foreground"
                title={point.label}
              >
                {point.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Native report widget (`session:report`): text, metrics, tables, charts and links in our theme. */
export function NativeReport({ props }: { props: unknown }) {
  const blocks = parseBlocks(props);
  if (!blocks.length) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
        报表内容为空
      </div>
    );
  }
  return (
    <div className="rk-scroll h-full space-y-4 overflow-y-auto p-3" data-testid="board-report">
      {blocks.map((block, index) => {
        switch (block.type) {
          case "text":
            return (
              <section key={index}>
                {blockTitle(block.title)}
                <div className="text-sm leading-relaxed text-foreground">
                  <ChatMarkdown>{block.text}</ChatMarkdown>
                </div>
              </section>
            );
          case "metrics":
            return (
              <section
                key={index}
                className="grid gap-2"
                style={{ gridTemplateColumns: "repeat(auto-fit, minmax(104px, 1fr))" }}
              >
                {block.items.map((item, itemIndex) => (
                  <div
                    key={`${itemIndex}-${item.label}`}
                    className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2"
                  >
                    <div className="truncate text-[11px] text-muted-foreground" title={item.label}>
                      {item.label}
                    </div>
                    <div className="mt-0.5 truncate text-lg font-semibold text-foreground">
                      {item.value}
                    </div>
                    {item.detail ? (
                      <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={item.detail}>
                        {item.detail}
                      </div>
                    ) : null}
                  </div>
                ))}
              </section>
            );
          case "table":
            return (
              <section key={index}>
                {blockTitle(block.title)}
                <div className="overflow-x-auto rounded-lg border border-border/60">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="bg-muted/40 text-muted-foreground">
                      <tr>
                        {block.columns.map((column, columnIndex) => (
                          <th
                            key={`${columnIndex}-${column}`}
                            className="whitespace-nowrap border-b border-border/60 px-2.5 py-1.5 font-medium"
                          >
                            {column}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {row.map((cell, cellIndex) => (
                            <td
                              key={cellIndex}
                              className="border-b border-border/40 px-2.5 py-1.5 align-top text-foreground break-words last:border-b-0"
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          case "chart":
            return (
              <section key={index}>
                <ReportChart block={block} />
              </section>
            );
          case "links":
            return (
              <section key={index}>
                {blockTitle(block.title)}
                <ul className="space-y-1.5">
                  {block.items.map((item, itemIndex) => (
                    <li key={`${itemIndex}-${item.url}`} className="min-w-0 text-sm">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-words text-primary underline underline-offset-2 hover:opacity-80"
                      >
                        {item.label}
                      </a>
                      {item.detail ? (
                        <div className="text-[11px] text-muted-foreground">{item.detail}</div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
