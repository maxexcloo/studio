import { useNavigate } from "@solidjs/router";
import { Match, onCleanup, Show, Switch } from "solid-js";

import { count as plural } from "../../lib/format";
import { useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { ResetLimit, statusOf } from "./allocation";
import { KINDS } from "./deck-head";
import { prefs, setResumeInDeck } from "./state";

/**
 * An empty deck says why, and a paused one offers Resume. While Studio still counts ready cards,
 * the deck is fetching them, so it says nothing else; how many are on the way, the daily limit and
 * why Dream waits are only a quiet line.
 */
export function DeckEmpty() {
  const state = useDreamState();
  const count = useDreamCount();
  const pause = usePause();
  const me = useMe(),
    navigate = useNavigate();
  const quota = () => state.data[prefs.kind];
  const label = () => KINDS.find((k) => k.value === prefs.kind)!.label;
  /** How many are being made, with today's use of the daily limit, in place of the status. */
  const onTheWay = () => {
    const n = count.data[prefs.kind].pending;
    if (!n) return;
    const making = `${plural(n, prefs.kind)} on the way`;
    return quota().unlimited ? making : `${making} · ${quota().used} of ${quota().limit} today`;
  };
  return (
    <Switch>
      <Match when={state.data.paused && state.data.locked?.includes("paused")}>
        <Empty
          title="Dream Is Off"
          action={
            <Show when={isAdmin(me)}>
              <Button onClick={() => navigate("/settings/configuration")}>
                Open Configuration
              </Button>
            </Show>
          }
        >
          Turned off by an admin.
        </Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty title="Dream Is Paused" action={<Resume onClick={() => pause.mutate(false)} />}>
          Resume to make more.
        </Empty>
      </Match>
      <Match when={count.data[prefs.kind].ready}>
        <LoadingState label="Loading Dream" />
      </Match>
      <Match when={!quota().unlimited && quota().limit > 0 && quota().used >= quota().limit}>
        <Empty
          title={`No More ${label()}`}
          action={
            <Show when={isAdmin(me) && quota().admitted < quota().ceiling}>
              <ResetLimit kind={prefs.kind} />
            </Show>
          }
        >
          Daily limit reached ({quota().limit}). More tomorrow.
        </Empty>
      </Match>
      <Match when>
        <Empty title={`No More ${label()}`}>{onTheWay() ?? statusOf(state.data)}</Empty>
      </Match>
    </Switch>
  );
}

/** The paused deck's Resume, which takes the toolbar's place while it shows. */
function Resume(props: { onClick: () => void }) {
  setResumeInDeck(true);
  onCleanup(() => setResumeInDeck(false));
  return <Button onClick={props.onClick}>Resume</Button>;
}
