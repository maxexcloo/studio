import { Text, UnstyledButton } from "@mantine/core";
import { Check } from "lucide-react";
import { type ReactNode, Suspense, useRef } from "react";

import { icons } from "../../ui/icons";
import { ZoomImage } from "../gallery/lazyMedia";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import type { MediaPicture } from "../gallery/ViewerPicture";
import { DeckMedia } from "./DeckMedia";

import classes from "./Deck.module.css";

/**
 * One member of a card. Side by side, a click picks it and a double click shows it alone, its name
 * under its media; alone, a single picture zooms as the viewer's does and a tap shows or hides the
 * chrome.
 */
export function CardPane({
  member,
  index,
  top,
  current,
  solo,
  multi,
  label,
  picked,
  liked,
  bare,
  onDisplayed,
  togglePick,
  toggleLike,
  setSolo,
  toggleBare,
}: {
  member: MediaPicture;
  index: number;
  top: boolean;
  current: boolean;
  solo: boolean;
  multi: boolean;
  label: string;
  picked: boolean;
  liked: boolean;
  bare: boolean;
  onDisplayed?: (item: MediaPicture) => void;
  togglePick: (index: number) => void;
  toggleLike?: (index: number) => void;
  setSolo: (index: number) => void;
  toggleBare: () => void;
}) {
  const pickTimer = useRef(0);
  const displayed = onDisplayed && (() => onDisplayed(member));
  const visible = !solo || current;
  const zoomable = top && solo && current && member.type === "image" && Boolean(member.url);
  const mark = (
    control: ReactNode,
    name: string,
    pressed: boolean,
    act: () => void,
    like = false,
  ) => (
    <UnstyledButton
      className={classes.pick}
      data-like={like || undefined}
      aria-label={`${name} ${label}`}
      aria-pressed={pressed}
      onClick={(event) => {
        event.stopPropagation();
        act();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span className={classes.pickMark}>{control}</span>
    </UnstyledButton>
  );
  return (
    <section
      className={classes.pane}
      data-current={current || undefined}
      data-picked={picked || undefined}
      aria-label={multi ? label : undefined}
      aria-hidden={visible ? undefined : true}
      inert={!visible}
      onClick={(event) => {
        if (!top || event.detail === 0) return;
        if (!solo) {
          // A click picks the side; a double click shows it alone instead.
          window.clearTimeout(pickTimer.current);
          if (event.detail === 1)
            pickTimer.current = window.setTimeout(() => togglePick(index), 250);
        } else if (!zoomable) toggleBare();
      }}
      onDoubleClick={() => {
        if (!top || solo) return;
        window.clearTimeout(pickTimer.current);
        setSolo(index);
      }}
    >
      {zoomable ? (
        <div className={classes.fit}>
          <Suspense fallback={<DeckMedia item={member} onDisplayed={displayed} />}>
            <ZoomImage
              mediaId={member.id}
              src={member.url!}
              original={member.url}
              alt={member.prompt || "Dream image"}
              placeholder={member.thumbnailUrl}
              width={member.width}
              height={member.height}
              onTap={toggleBare}
              hideControls={bare}
              onDisplayed={displayed}
            />
          </Suspense>
        </div>
      ) : (
        <DeckMedia
          item={member}
          hostVideo={top}
          onDisplayed={top && visible ? displayed : undefined}
        />
      )}
      <VideoDurationBadge duration={member.duration ?? ""} />
      {multi && !solo && (
        <Text size="sm" fw={600} className={classes.label}>
          {label}
        </Text>
      )}
      {multi &&
        top &&
        visible &&
        mark(<Check size={16} strokeWidth={3} />, "Pick", picked, () => togglePick(index))}
      {multi &&
        top &&
        visible &&
        toggleLike &&
        mark(<icons.like size={15} />, "Like", liked, () => toggleLike(index), true)}
    </section>
  );
}
