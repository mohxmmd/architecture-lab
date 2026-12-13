/** Deterministic option order for a question: the same question and attempt always look the same. */
export function optionOrder(id: string, attempt: number, count: number): number[] {
  let h = 2166136261;
  for (const ch of `${id}:${attempt}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
