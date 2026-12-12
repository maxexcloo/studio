/**
 * The Kobalte ↔ HeroUI bridge. Kobalte marks state with empty attributes (data-selected="") and
 * its own names (data-checked, data-pressed); HeroUI's CSS expects React Aria's "true". Kobalte
 * spreads our props last, so wrappers pass this from the state they already hold.
 */
export const dataTrue = (on: boolean) => (on ? "true" : undefined);
