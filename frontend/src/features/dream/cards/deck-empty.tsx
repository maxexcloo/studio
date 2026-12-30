import { Match, Switch } from "solid-js";

import { count as counted, timeLabel } from "../../../lib/values/format";
import { useDreamCount, useDreamState } from "../../../queries/dream";
import { Button } from "../../../ui/buttons/button";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { prefs, savePrefs } from "./deck-prefs";
import { activeFilters } from "./state";

/** Ready cards Studio counts of a kind, or of both (`""`), the deck's own by default. */
export const readyOf = (
  { image, video }: ReturnType<typeof useDreamCount>["data"],
  kind = prefs.kind,
) => (kind === "video" ? 0 : image.ready) + (kind === "image" ? 0 : video.ready);

/**
 * An empty deck says that there are no more results (or no matches while filtered), when more come if
 * today's limit is reached, and offers the other kind while it has some; the rest of Dream's status
 * lives in its menu. While Studio still counts ready cards the deck fetches them.
 */
export function DeckEmpty() {
  const count = useDreamCount();
  const filtered = () => activeFilters(prefs) > 0;
  const state = useDreamState();
  const other = () => (prefs.kind === "video" ? "image" : "video");
  const label = () => (prefs.kind ? (prefs.kind === "video" ? "Videos" : "Images") : "Results");
  const limited = () =>
    !state.data.paused &&
    (["image", "video"] as const)
      .filter((k) => !prefs.kind || k === prefs.kind)
      .every((k) => state.data[k].limit > 0 && state.data[k].used >= state.data[k].limit);
  const waiting = () => (prefs.kind ? readyOf(count.data, other()) : 0);
  return (
    <Switch>
      <Match when={filtered()}>
        <Empty>No Matches</Empty>
      </Match>
      <Match when={readyOf(count.data)}>
        <LoadingState label="Loading Dream" />
      </Match>
      <Match when>
        <Empty
          hint={
            limited()
              ? `Today's limit is reached. More from ${timeLabel(Date.parse(state.data.resetsAt))}.`
              : undefined
          }
          action={
            waiting() ? (
              <Button onClick={() => savePrefs({ kind: other() })}>
                {`Show ${counted(waiting(), other() === "video" ? "Video" : "Image")}`}
              </Button>
            ) : undefined
          }
        >
          {`No More ${label()}`}
        </Empty>
      </Match>
    </Switch>
  );
}
