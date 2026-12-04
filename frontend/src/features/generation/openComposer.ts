import { useLocation, useNavigate } from "react-router";

import type { MediaKind } from "../../../../shared/media";
import { type GalleryState, galleryKind, galleryPath } from "../gallery/viewerLink";

/** Navigation state asking the gallery composer to open and take focus (`ComposerDock`). */
export interface OpenComposerState {
  openComposer?: boolean;
  returnToSource?: string;
}

/**
 * Every action that stages a draft opens the composer through this: going to the page for `kind`
 * opens the composer there. Result actions can keep the source as the previous history entry.
 */
export function useOpenComposer() {
  const navigate = useNavigate();
  const location = useLocation();
  return (kind: MediaKind, { returnToSource = false } = {}) => {
    const here = galleryKind(location.pathname) === kind;
    const { set, similar } = (here && (location.state as GalleryState | null)) || {};
    navigate(galleryPath(kind), {
      replace: here && !returnToSource,
      state: {
        set,
        similar,
        openComposer: true,
        returnToSource: returnToSource ? crypto.randomUUID() : undefined,
      } satisfies GalleryState & OpenComposerState,
    });
  };
}
