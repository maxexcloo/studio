import { useNavigate } from "@solidjs/router";
import { Match, onCleanup, Show, Switch } from "solid-js";

import { useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { ResetLimit } from "./allocation";
import { KINDS } from "./deck-head";
import { prefs, setResumeInDeck } from "./state";

/**
 * An empty deck says why, and a paused one offers Resume. While Studio still counts ready cards,
 * the deck is fetching them, so it says nothing else; the daily limit is only a quiet line.
 */
export function DeckEmpty() {
  const state = useDreamState();
  const count = useDreamCount();
  const pause = usePause();
  const me = useMe(),
    navigate = useNavigate();
  const quota = () => state.data[prefs.kind];
  const label = () => KINDS.find((k) => k.value === prefs.kind)!.label;
  const own = () => label().toLowerCase();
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
          An administrator has turned Dream off.
        </Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty title="Dream Is Paused" action={<Resume onClick={() => pause.mutate(false)} />}>
          Resume it to make new cards.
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
          Today's {quota().limit} {own()} are made; more come tomorrow.
        </Empty>
      </Match>
      <Match when>
        <Empty title={`No More ${label()}`} />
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
