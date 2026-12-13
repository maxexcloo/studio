/**
 * The deck's order: cards Undo brought back on top, the latest first, then the cards already on
 * screen in the order they showed, then the rest as Studio sends them. A card arriving while you
 * judge waits behind the ones showing rather than jumping on top, and a card brought back stays
 * whether or not a refetch has caught up with its Undo yet.
 */
export function deal<T extends { id: number }>(cards: T[], revived: T[], showing: number[]): T[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const out = new Map<number, T>();
  for (const c of revived) out.set(c.id, byId.get(c.id) ?? c);
  for (const id of showing) {
    const c = byId.get(id);
    if (c && !out.has(id)) out.set(id, c);
  }
  for (const c of cards) if (!out.has(c.id)) out.set(c.id, c);
  return [...out.values()];
}
