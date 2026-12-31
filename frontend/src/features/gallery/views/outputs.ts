// The Videos page's outputs: which it offers, what it calls them and how many of each it holds.
import { createEffect, createMemo } from "solid-js";

import type { StoreGalleryCounts } from "../../../api/types.gen";
import { galleryPage, type Kind, output, type Output } from "../../../app/gallery/gallery-state";
import { TABS } from "../../../app/pages/pages";
import { persisted } from "../../../lib/saved/persisted";
import { shared } from "../../../queries/client/client";
import { usePageCounts } from "../../../queries/media/media";
import { useMediaModels } from "../../../queries/models/models";
import { audioShows } from "./audio-shows";
import { withBoth } from "./both";

export const OUTPUTS: { value: Output; label: string }[] = [
  { value: "", label: "All" },
  { value: "video", label: "Videos" },
  { value: "audio", label: "Audio" },
];
/** What a gallery lists, in a word: its page's name, or Audio while it lists audio alone. */
export const galleryName = (kind: Kind) =>
  output(kind) === "audio" ? "Audio" : TABS[galleryPage(kind)].label;

/** Whether audio was offered when Studio was last open, so its choice doesn't come or go as the page loads. */
const [last, setLast] = persisted("audio-page", { shown: true });
/** Whether the gallery holds any audio or a model can make some; until both are known, as last time. */
export const useAudible = shared(() => {
  const counts = usePageCounts(() => "audio"),
    models = useMediaModels();
  const now = createMemo(() =>
    audioShows(
      counts.isSuccess ? counts.data : undefined,
      models.loaded("audio").length,
      models.settled(),
    ),
  );
  createEffect(now, (shown) => {
    if (shown !== undefined && shown !== last.shown) setLast({ shown });
  });
  return () => now() ?? last.shown;
});

/** How many items each view of a gallery lists as it stands, and how many each output holds; undefined until known. */
export function useGalleryCounts(kind: () => Kind) {
  const own = usePageCounts(kind),
    audio = usePageCounts(
      () => "audio",
      () => kind() === "video",
    );
  const of = (counts: typeof own) => (counts.isSuccess ? counts.data : undefined);
  const both = (): StoreGalleryCounts | undefined => {
    const [videos, sounds] = [of(own), of(audio)];
    return videos && sounds && withBoth(videos, sounds);
  };
  const held = (what: Output) =>
    kind() === "image" || what === "video" ? of(own) : what === "audio" ? of(audio) : both();
  return { held, views: () => held(output(kind())) };
}
