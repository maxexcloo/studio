import { Match, Switch } from "solid-js";

import { count as plural } from "../../lib/format";
import { useDreamCount, useDreamState } from "../../queries/dream";
import { Empty, LoadingState } from "../../ui/empty";
import { statusOf } from "./allocation";
import { KINDS } from "./deck-head";
import { prefs } from "./state";

/** Ready cards Studio counts among those the deck shows, of its kind or both. */
export const readyOf = (count: ReturnType<typeof useDreamCount>["data"]) =>
  prefs.kind ? count[prefs.kind].ready : count.image.ready + count.video.ready;

/**
 * An empty deck says why in one line; Resume, the limits and why Dream waits are its menu's. While
 * Studio still counts ready cards the deck is fetching them, and while more are being made it says
 * how many, with today's use of the daily limit of the kind shown; a deck held up says by what.
 * Filters that leave nothing say so.
 */
export function DeckEmpty() {
  const state = useDreamState();
  const count = useDreamCount();
  const filtered = () => !!(prefs.source || prefs.model || prefs.project);
  const onTheWay = () => {
    const kind = prefs.kind;
    if (!kind) {
      const n = count.data.image.pending + count.data.video.pending;
      return n ? `${n} on the Way` : undefined;
    }
    const n = count.data[kind].pending;
    if (!n) return;
    const quota = state.data[kind];
    const making = `${plural(n, kind === "image" ? "Image" : "Video")} on the Way`;
    return quota.unlimited ? making : `${making} · ${quota.used} of ${quota.limit} Today`;
  };
  const label = () => KINDS.find((k) => k.value === prefs.kind)!.label;
  const held = () =>
    (state.data.error || ["offline", "quota_reached"].includes(state.data.status)) &&
    statusOf(state.data);
  return (
    <Switch>
      <Match when={state.data.paused && state.data.locked?.includes("paused")}>
        <Empty>Dream Is Off</Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty>Dream Is Paused</Empty>
      </Match>
      <Match when={filtered()}>
        <Empty>No Matches</Empty>
      </Match>
      <Match when={readyOf(count.data)}>
        <LoadingState label="Loading Dream" />
      </Match>
      <Match when>
        <Empty>{onTheWay() ?? (held() || `No More ${prefs.kind ? label() : "Results"}`)}</Empty>
      </Match>
    </Switch>
  );
}
