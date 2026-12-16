import { useNavigate } from "@solidjs/router";
import { Match, Show, Switch } from "solid-js";

import { useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { ResetLimit } from "./allocation";
import { KINDS } from "./deck-head";
import { prefs, savePrefs } from "./state";

/** An empty deck says why, and offers the one thing that fills it. */
export function DeckEmpty() {
  const state = useDreamState();
  const count = useDreamCount();
  const me = useMe(),
    navigate = useNavigate();
  const pause = usePause();
  const quota = () => state.data[prefs.kind];
  const other = () => KINDS.find((k) => k.value !== prefs.kind)!;
  const otherReady = () => count.data[other().value].ready;
  const label = () => KINDS.find((k) => k.value === prefs.kind)!.label;
  const own = () => label().toLowerCase();
  const switchKind = (
    <Show when={otherReady()}>
      <Button variant="secondary" onClick={() => savePrefs({ kind: other().value })}>
        Show {other().label} ({otherReady()})
      </Button>
    </Show>
  );
  return (
    <Switch>
      <Match when={state.data.paused && state.data.locked?.includes("paused")}>
        <Empty
          title="Dream Is Off"
          action={
            isAdmin(me) ? (
              <Button onClick={() => navigate("/settings/configuration")}>
                Open Configuration
              </Button>
            ) : (
              switchKind
            )
          }
        >
          An administrator has turned Dream off.
        </Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty
          title="Dream Is Paused"
          action={
            <>
              <Button onClick={() => pause.mutate(false)}>Resume</Button>
              {switchKind}
            </>
          }
        >
          Resume it to make new cards.
        </Empty>
      </Match>
      <Match when={!quota().unlimited && quota().limit > 0 && quota().used >= quota().limit}>
        <Empty
          title="Daily Limit Reached"
          action={
            <>
              <Show when={isAdmin(me) && quota().admitted < quota().ceiling}>
                <ResetLimit kind={prefs.kind} />
              </Show>
              {switchKind}
            </>
          }
        >
          {quota().used} of {quota().limit} {own()} made today.
        </Empty>
      </Match>
      <Match when>
        <Empty title={`No More ${label()}`} />
      </Match>
    </Switch>
  );
}
