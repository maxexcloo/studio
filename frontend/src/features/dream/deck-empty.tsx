import { Match, Switch } from "solid-js";

import { count as counted, timeLabel } from "../../lib/format";
import { useDreamCount, useDreamState } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { prefs, savePrefs } from "./deck-prefs";
import { activeFilters } from "./state";

/** Ready cards Studio counts among those the deck shows for its kind. */
export const readyOf = (count: ReturnType<typeof useDreamCount>["data"]) =>
  count[prefs.kind === "video" ? "video" : "image"].ready;

/**
 * An empty deck says that there are no more results (or no matches while filtered), when more come if
 * today's limit is reached, and offers the other kind while it has some; the rest of Dream's status
 * lives in its menu. While Studio still counts ready cards the deck fetches them.
 */
export function DeckEmpty() {
  const count = useDreamCount();
  const filtered = () => activeFilters(prefs) > 0;
  const state = useDreamState();
  const kind = () => (prefs.kind === "video" ? "video" : "image");
  const other = () => (prefs.kind === "video" ? "image" : "video");
  const label = () => (prefs.kind === "video" ? "Videos" : "Images");
  const limited = () => {
    const today = state.data[kind()];
    return !state.data.paused && today.limit > 0 && today.used >= today.limit;
  };
  const waiting = () => count.data[other()].ready;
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
