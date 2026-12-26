/** Small pill chips for source tags; clicking one filters the list by that tag. */
export function TagChips({
  tags,
  onPick,
}: {
  tags: string[];
  onPick?: (tag: string) => void;
}) {
  if (!tags.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {tags.map((tag) =>
        onPick ? (
          <button
            key={tag}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onPick(tag);
            }}
            title={`按标签「${tag}」筛选`}
            className="rounded-full bg-muted px-2 py-0.5 text-[11px] leading-4 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            #{tag}
          </button>
        ) : (
          <span
            key={tag}
            className="rounded-full bg-muted px-2 py-0.5 text-[11px] leading-4 text-muted-foreground"
          >
            #{tag}
          </span>
        ),
      )}
    </div>
  );
}
