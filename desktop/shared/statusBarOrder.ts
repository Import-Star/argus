// Order of status bar items: higher priority is further to the left, on both sides. Items with the same priority
// keep registration order on the left side; on the right side the later one goes further left (the right side fills
// from the edge inwards, as in VS Code).
export interface StatusOrderInput {
  id: string;
  // vscode.StatusBarAlignment: 1 left, 2 right.
  alignment: number;
  priority?: number;
  // Registration sequence number.
  seq: number;
}

export function orderStatusItems<T extends StatusOrderInput>(items: readonly T[]): { left: T[]; right: T[] } {
  const priority = (item: T) => item.priority ?? 0;
  const left = items.filter((item) => item.alignment !== 2).sort((a, b) => priority(b) - priority(a) || a.seq - b.seq);
  const right = items.filter((item) => item.alignment === 2).sort((a, b) => priority(b) - priority(a) || b.seq - a.seq);
  return { left, right };
}
