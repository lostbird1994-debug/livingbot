/** 切一次会话换一条输入框占位提示：随机换，但不跟上一条重复。 */
export function nextComposerTip(
  previous: number,
  count: number,
  random: () => number = Math.random,
): number {
  if (count <= 1) return 0;
  const start = ((previous % count) + count) % count;
  const offset = 1 + Math.floor(random() * (count - 1));
  return (start + offset) % count;
}
