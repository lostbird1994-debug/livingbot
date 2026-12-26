/** Small tag marking a shared group in the sidebar and chat header. */
export function SharedGroupBadge({ className = "" }: { className?: string }) {
  return (
    <span
      data-testid="shared-group-badge"
      title="共享群：群成员的 Bot 越界访问需要你审批"
      className={`inline-flex shrink-0 cursor-default items-center rounded-[5px] bg-muted px-1.5 py-px text-[10px] font-medium leading-[15px] text-muted-foreground ${className}`}
    >
      共享群
    </span>
  );
}
