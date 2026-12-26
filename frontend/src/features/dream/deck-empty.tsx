import { Match, Switch } from "solid-js";

import { useDreamCount } from "../../queries/dream";
import { Empty, LoadingState } from "../../ui/empty";
import { activeFilters, prefs } from "./state";

/** Ready cards Studio counts among those the deck shows for its kind. */
export const readyOf = (count: ReturnType<typeof useDreamCount>["data"]) =>
  count[prefs.kind === "video" ? "video" : "image"].ready;

/**
 * An empty deck says only that there are no more results (or no matches while filtered); status,
 * Resume and limits live in Dream's menu. While Studio still counts ready cards the deck fetches them.
 */
export function DeckEmpty() {
  const count = useDreamCount();
  const filtered = () => activeFilters(prefs) > 0;
  const label = () => (prefs.kind === "video" ? "Videos" : "Images");
  return (
    <Switch>
      <Match when={filtered()}>
        <Empty>No Matches</Empty>
      </Match>
      <Match when={readyOf(count.data)}>
        <LoadingState label="Loading Dream" />
      </Match>
      <Match when>
        <Empty>{`No More ${label()}`}</Empty>
      </Match>
    </Switch>
  );
}
