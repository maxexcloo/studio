import { Match, Switch } from "solid-js";

import { useDreamCount } from "../../queries/dream";
import { Empty, LoadingState } from "../../ui/empty";
import { KINDS } from "./deck-head";
import { prefs } from "./state";

/** Ready cards Studio counts among those the deck shows, of its kind or both. */
export const readyOf = (count: ReturnType<typeof useDreamCount>["data"]) =>
  prefs.kind ? count[prefs.kind].ready : count.image.ready + count.video.ready;

/**
 * An empty deck says only that there are no more results (or no matches while filtered); status,
 * Resume and limits live in Dream's menu. While Studio still counts ready cards the deck fetches them.
 */
export function DeckEmpty() {
  const count = useDreamCount();
  const filtered = () => !!(prefs.source || prefs.model || prefs.project);
  const label = () => KINDS.find((k) => k.value === prefs.kind)!.label;
  return (
    <Switch>
      <Match when={filtered()}>
        <Empty>No Matches</Empty>
      </Match>
      <Match when={readyOf(count.data)}>
        <LoadingState label="Loading Dream" />
      </Match>
      <Match when>
        <Empty>{`No More ${prefs.kind ? label() : "Results"}`}</Empty>
      </Match>
    </Switch>
  );
}
