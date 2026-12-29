export function HighlightedText({ text, query }: { text: string; query: string }) {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length) return <>{text}</>;
  const pattern = new RegExp(`(${terms.join("|")})`, "gi");
  return (
    <>
      {text.split(pattern).map((part, index) =>
        index % 2 ? (
          <mark
            key={`${index}:${part}`}
            className="rounded-[3px] bg-amber-200 px-0.5 font-medium text-foreground dark:bg-amber-400/30"
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}
