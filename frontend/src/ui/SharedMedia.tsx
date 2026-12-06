import { type ReactNode, ViewTransition, createContext, use } from "react";

import { useMotionDuration } from "./Appearance";

/** The item a viewer has claimed from its list, or null before it has; absent outside a list. */
const OpenMedia = createContext<string | null | undefined>(undefined);
export const OpenMediaProvider = OpenMedia.Provider;

/**
 * Whether a viewer shares its media with a list's tiles. It then renders in place rather than
 * through a portal, which mounts its content a commit later, outside the transition that morphs.
 */
export const useSharesMedia = () => use(OpenMedia) !== undefined;

/**
 * Media that morphs between a list's tile and the viewer showing it: the tile holds the name
 * until the viewer claims it in a transition, and gets it back as the viewer closes. Nothing
 * else animates, and Motion Off (reduced motion included) skips it.
 */
export function SharedMedia({
  id,
  viewer = false,
  children,
}: {
  id: string;
  /** The viewer's side; otherwise a tile's. */
  viewer?: boolean;
  children: ReactNode;
}) {
  const open = use(OpenMedia);
  const motion = useMotionDuration();
  if (open === undefined || !motion) return children;
  // The viewer's media mounts as it claims the tile's, so the tile's flies into its place.
  if ((open === id) !== viewer) return viewer ? null : children;
  return (
    // A name lasts its boundary's life, so the viewer's starts afresh with each item.
    <ViewTransition key={id} name={`media-${id}`} default="none" share="studio-media">
      {children}
    </ViewTransition>
  );
}
