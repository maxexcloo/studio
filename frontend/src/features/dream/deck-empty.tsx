import { useNavigate } from "@solidjs/router";
import { Match, Show, Switch } from "solid-js";

import { useDreamCount, useDreamState, useSaveDreamSettings } from "../../queries/dream";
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
  const save = useSaveDreamSettings();
  const kind = () => count.data[prefs.kind];
  const quota = () => state.data[prefs.kind];
  const other = () => KINDS.find((k) => k.value !== prefs.kind)!;
  const otherReady = () => count.data[other().value].ready;
  const own = () => KINDS.find((k) => k.value === prefs.kind)!.label.toLowerCase();
  const caughtUp = () => (otherReady() ? `No more ${own()}.` : "You're all caught up.");
  const switchKind = (
    <Show when={otherReady()}>
      <Button variant="secondary" onClick={() => savePrefs({ kind: other().value })}>
        Show {other().label} ({otherReady()})
      </Button>
    </Show>
  );
  return (
    <Switch>
      <Match when={!state.data.settings.enabled}>
        <Empty
          action={
            !state.data.locked?.includes("enabled") ? (
              <Button onClick={() => save.mutate({ enabled: true })}>Turn On</Button>
            ) : isAdmin(me) ? (
              <Button onClick={() => navigate("/settings/dream-policy")}>Open Dream Policy</Button>
            ) : undefined
          }
        >
          Dream is off, so nothing new is being made.
          {state.data.locked?.includes("enabled") && !isAdmin(me)
            ? " An administrator controls this."
            : ""}
        </Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty action={switchKind}>Dream is paused. Resume it above to make new cards.</Empty>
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
          Daily limit reached: {quota().used}/{quota().limit} {own()} today.
        </Empty>
      </Match>
      <Match when>
        <Empty action={switchKind}>
          {caughtUp()}{" "}
          {kind().pending
            ? `${kind().pending} on the way.`
            : "New cards arrive as Dream makes them."}
          {kind().failed ? ` ${kind().failed} failed; see Dream Status.` : ""}
        </Empty>
      </Match>
    </Switch>
  );
}
