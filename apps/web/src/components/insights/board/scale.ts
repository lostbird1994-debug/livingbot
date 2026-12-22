/** Smallest 1/2/5·10ⁿ bound that covers the data, for chart axes. */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

/** Indices whose x labels fit without crowding (always keeps the last one). */
export function tickIndexes(count: number, maxLabels = 8): number[] {
  if (count <= 0) return [];
  if (count <= maxLabels) return Array.from({ length: count }, (_, index) => index);
  const step = Math.ceil(count / maxLabels);
  const out: number[] = [];
  for (let index = 0; index < count; index += step) out.push(index);
  if (out[out.length - 1] !== count - 1) out.push(count - 1);
  return out;
}

/** Compact axis numbers: 万 / 亿 for Chinese readers, k only for small counts. */
export function formatAxisNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs >= 100_000_000) {
    const scaled = value / 100_000_000;
    return `${abs >= 1_000_000_000 ? scaled.toFixed(0) : scaled.toFixed(1)}亿`;
  }
  if (abs >= 10_000) {
    const scaled = value / 10_000;
    return `${abs >= 100_000 ? scaled.toFixed(0) : scaled.toFixed(1)}万`;
  }
  if (abs >= 1000) return `${(value / 1000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1);
}
