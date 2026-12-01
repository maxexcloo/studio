import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import { type CardKind, type ResultContext, cardKinds } from "../../../../shared/characters";
import { post } from "../../api";
import type { MediaItem, ReferenceAsset } from "../../types";

/** What a chat called a result's character, outfit or scene, which a new card starts with. */
export interface CardNamed {
  name: string;
  description?: string;
}

/**
 * Gallery card actions open Library Cards with
 * `cardFrom` (a gallery image's ID) and any `cardNamed` in the route state (useStartCard); this
 * takes the image as a reference asset and hands it to `start`, which opens a new card with it.
 */
export function useCardFrom(
  active: boolean,
  start: (asset: ReferenceAsset, named?: CardNamed) => void,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as { cardFrom?: string; cardNamed?: CardNamed } | null;
  const from = state?.cardFrom;
  // The name travels with the call: the route state is cleared before the image is taken.
  const take = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ galleryItemId }: { galleryItemId: string; named?: CardNamed }) =>
      post<{ asset: ReferenceAsset }>("/api/reference-assets/from-gallery", { galleryItemId }),
  });
  const started = useRef("");
  const opened = useRef<typeof take.data>(undefined);
  useEffect(() => {
    if (!active || !from || started.current === location.key) return;
    started.current = location.key;
    take.mutate({ galleryItemId: from, named: state?.cardNamed });
    // The image is taken; a reload or Back opens the section without starting another card.
    navigate(location, {
      replace: true,
      state: { ...location.state, cardFrom: undefined, cardNamed: undefined },
    });
  }, [active, from, location.key]);
  useEffect(() => {
    if (!active || from || !take.data || opened.current === take.data) return;
    opened.current = take.data;
    start(take.data.asset, take.variables?.named);
  }, [active, from, start, take.data, take.variables]);
  return {
    error: take.error,
    retry: () => {
      if (take.variables) take.mutate(take.variables);
    },
  };
}

/**
 * Opens Library Cards over the gallery with a new card started from `item`'s image,
 * with any explicit context saved by Chat or Dream.
 */
export function useStartCard() {
  const location = useLocation();
  const navigate = useNavigate();
  return (kind: CardKind, item: MediaItem) =>
    navigate(libraryCardsPath(kind), {
      state: {
        // The gallery under Library, without its viewer.
        backgroundLocation: location.state?.backgroundLocation || {
          ...location,
          pathname: location.pathname.replace(/^(\/(?:images|videos))\/.*/, "$1"),
          state: { ...location.state, viewer: undefined, ask: undefined },
        },
        cardFrom: item.id,
        cardNamed: itemCardContext(item)[cardKinds[kind].name],
      },
    });
}

const libraryCardsPath = (kind: CardKind) => `/library#${kind}`;

export const itemCardContext = (item: MediaItem): ResultContext => ({
  ...(item.resultSet?.character && { character: { name: item.resultSet.character.name } }),
  ...item.dream?.cardContext,
  ...item.resultSet?.context,
});
