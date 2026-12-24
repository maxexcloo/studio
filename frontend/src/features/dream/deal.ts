/**
 * The deck's order: cards Undo brought back on top, the latest first, then the cards already on
 * screen in the order they showed, then the rest. A card arriving while you judge waits behind the
 * ones showing rather than jumping on top, and a card brought back stays whether or not a refetch
 * has caught up with its Undo yet. `cards` holds only Studio's newest (or oldest, `oldestFirst`),
 * so a card showing beyond their far end was pushed out by others and stays; one missing from among
 * them was decided elsewhere and goes.
 *
 * Dream writes its ideas in runs, so Studio's order groups cards by idea, project and model. Given a
 * `seed`, the rest are shuffled by it, which stays the same while the page is open so cards keep
 * their places across refetches, and images and videos are spread evenly through them; without
 * one they keep Studio's order.
 */
export function deal<T extends { id: number; kind: string }>(
  cards: T[],
  revived: T[],
  showing: T[],
  order: { seed?: number; oldestFirst?: boolean },
): T[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const out = new Map<number, T>();
  for (const c of revived) out.set(c.id, byId.get(c.id) ?? c);
  const ids = [...byId.keys()];
  const pushedOut = (id: number) =>
    ids.length > 0 && (order.oldestFirst ? id > Math.max(...ids) : id < Math.min(...ids));
  for (const c of showing) {
    const now = byId.get(c.id) ?? (pushedOut(c.id) ? c : undefined);
    if (now && !out.has(c.id)) out.set(c.id, now);
  }
  const rest = cards.filter((c) => !out.has(c.id));
  for (const c of order.seed === undefined ? rest : shuffle(rest, order.seed)) out.set(c.id, c);
  return [...out.values()];
}

/** A stable shuffle by `seed` that spreads each kind evenly through the whole. */
function shuffle<T extends { id: number; kind: string }>(cards: T[], seed: number): T[] {
  const kinds = new Map<string, T[]>();
  for (const c of [...cards].sort((a, b) => rank(a.id, seed) - rank(b.id, seed))) {
    kinds.set(c.kind, [...(kinds.get(c.kind) ?? []), c]);
  }
  // Each card sits at its share of the way through its kind, so a kind with half the cards takes
  // every other place.
  return [...kinds.values()]
    .flatMap((list) => list.map((c, i) => ({ c, at: (i + 0.5) / list.length })))
    .sort((a, b) => a.at - b.at || rank(a.c.id, seed) - rank(b.c.id, seed))
    .map((x) => x.c);
}

/** A well-mixed 32-bit hash of a card ID and the seed. */
function rank(id: number, seed: number): number {
  let h = Math.imul(id ^ seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}
