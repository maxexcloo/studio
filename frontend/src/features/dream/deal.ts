/**
 * The deck's order: cards Undo brought back on top, the latest first, then the cards already on
 * screen in the order they showed, then the rest in Studio's order. A card arriving while you judge
 * waits behind the ones showing rather than jumping on top, and a card brought back stays whether or
 * not a refetch has caught up with its Undo yet. Sorted, `cards` holds only Studio's newest (or
 * oldest), so a card showing beyond their far end was pushed out by others and stays; one missing
 * from among them was decided elsewhere and goes. Mixed, Studio draws `cards` afresh each time, so a
 * card showing stays unless it is `gone`.
 */
export function deal<T extends { id: number }>(
  cards: T[],
  revived: T[],
  showing: T[],
  sort: "mixed" | "newest" | "oldest",
  gone: Set<number>,
): T[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const out = new Map<number, T>();
  for (const c of revived) out.set(c.id, byId.get(c.id) ?? c);
  const ids = [...byId.keys()];
  const kept = (id: number) =>
    sort === "mixed"
      ? !gone.has(id)
      : ids.length > 0 && (sort === "oldest" ? id > Math.max(...ids) : id < Math.min(...ids));
  for (const c of showing) {
    const now = byId.get(c.id) ?? (kept(c.id) ? c : undefined);
    if (now && !out.has(c.id)) out.set(c.id, now);
  }
  for (const c of cards) if (!out.has(c.id)) out.set(c.id, c);
  return [...out.values()];
}
