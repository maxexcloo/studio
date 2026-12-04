import { useRef, useState } from "react";

import { Media, type SlideRenderer, toast, type ViewerHandle } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import { useItemActions } from "./actions";
import { Compare, comparisonFor } from "./Compare";
import { Details } from "./Details";
import type { ViewerProps } from "./types";
import { VideoBar } from "./VideoBar";

/**
 * What every viewer concept shares around the kit Viewer: the current item, its actions,
 * compare mode, slides that play the active video through `VideoBar`, and the details panel
 * (beside the media where it fits, a swipe up below it on portrait phones).
 */
export function useViewer({ index, items, library, onIndexChange, onOpenChange }: ViewerProps) {
  const item = items[index] as MediaItem;
  const video = useRef<HTMLVideoElement>(null);
  const [comparing, setComparing] = useState(false);
  const viewer = useRef<ViewerHandle>(null);
  const [sound, setSound] = useState(false);
  const other = comparisonFor(item);

  const go = (position: number) => {
    setComparing(false);
    onIndexChange(position);
  };
  const select = (next: MediaItem) => {
    const position = items.indexOf(next);
    if (position === -1) toast({ title: "That one is in Trash." });
    else go(position);
  };
  const close = () => {
    setComparing(false);
    onOpenChange(false);
  };
  const showDetails = () => viewer.current?.showPanel();
  const actions = useItemActions(item, {
    close,
    library,
    onCompare: () =>
      other ? setComparing(!comparing) : toast({ title: "Nothing to compare this with yet." }),
    onDetails: showDetails,
  });

  const slide: SlideRenderer = (entry, { active }) =>
    active && comparing && other ? (
      <Compare item={entry} other={other} />
    ) : (
      <Media
        active={active}
        fit="contain"
        item={entry}
        quality="full"
        sound={sound}
        videoRef={active ? video : undefined}
      />
    );

  const videoBar = item.kind === "video" && (
    <VideoBar itemId={item.id} onSoundChange={setSound} sound={sound} video={video} />
  );

  /** The details panel; `strips` off where the concept shows the set and versions itself. */
  const details = (strips = true) => (
    <Details item={item} onLeave={close} onSelect={select} strips={strips} />
  );

  return {
    actions,
    comparing,
    details,
    go,
    item,
    select,
    showDetails,
    slide,
    videoBar,
    viewer,
  };
}
