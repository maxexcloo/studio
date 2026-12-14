import { useNavigate } from "@solidjs/router";
import { Match, Show, Switch } from "solid-js";

import { useDreamCount, useDreamState, usePause } from "../../queries/dream";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { ResetLimit } from "./allocation";
import { KINDS } from "./deck-head";
import { Note } from "./note";
import { prefs, savePrefs, setStatusOpen } from "./state";

/** An empty deck says why, and offers the one thing that fills it. */
export function DeckEmpty() {
  const state = useDreamState();
  const count = useDreamCount();
  const me = useMe(),
    navigate = useNavigate();
  const pause = usePause();
  const kind = () => count.data[prefs.kind];
  const quota = () => state.data[prefs.kind];
  const other = () => KINDS.find((k) => k.value !== prefs.kind)!;
  const otherReady = () => count.data[other().value].ready;
  const label = () => KINDS.find((k) => k.value === prefs.kind)!.label;
  const own = () => label().toLowerCase();
  const caughtUp = () => (otherReady() ? `No More ${label()}` : "All Caught Up");
  const progress = () => {
    const { pending, failed } = kind();
    if (failed) return pending ? `${pending} on the way, ${failed} failed.` : `${failed} failed.`;
    return pending ? `${pending} on the way.` : "New cards arrive as Dream makes them.";
  };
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
          action={
            isAdmin(me) ? (
              <Button onClick={() => navigate("/settings/dream-policy")}>Open Dream Policy</Button>
            ) : (
              switchKind
            )
          }
        >
          <Note title="Dream Is Off">An administrator has turned Dream off.</Note>
        </Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty
          action={
            <>
              <Button onClick={() => pause.mutate(false)}>Resume</Button>
              {switchKind}
            </>
          }
        >
          <Note title="Dream Is Paused">Resume it to make new cards.</Note>
        </Empty>
      </Match>
      <Match when={quota().limit > 0 && quota().used >= quota().limit}>
        <Empty
          action={
            <>
              <Show when={isAdmin(me) && quota().admitted < quota().ceiling}>
                <ResetLimit kind={prefs.kind} />
              </Show>
              {switchKind}
            </>
          }
        >
          <Note title="Daily Limit Reached">
            {quota().used} of {quota().limit} {own()} made today.
          </Note>
        </Empty>
      </Match>
      <Match when>
        <Empty
          action={
            <>
              <Show when={kind().failed}>
                <Button variant="secondary" onClick={() => setStatusOpen(true)}>
                  Dream Status
                </Button>
              </Show>
              {switchKind}
            </>
          }
        >
          <Note title={caughtUp()}>{progress()}</Note>
        </Empty>
      </Match>
    </Switch>
  );
}
