import { createContext, use } from "react";

export type Scheme = "dark" | undefined;

/** The scheme forced by the nearest media surface; undefined follows the system. */
export const SchemeContext = createContext<Scheme>(undefined);

/**
 * Overlays render in a portal, outside the surface that opened them, so they set
 * `data-scheme={useScheme()}` to keep the opener's scheme.
 */
export function useScheme() {
  return use(SchemeContext);
}
