import { Match, Show, Switch } from "solid-js";

import { count as plural } from "../../lib/format";
import {
  useDreamCount,
  useDreamState,
  usePause,
  useRetryFailed,
  useSaveDreamSettings,
} from "../../queries/dream";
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
  const me = useMe();
  const save = useSaveDreamSettings();
  const pause = usePause();
  const retry = useRetryFailed();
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
        <Empty action={<Button onClick={() => save.mutate({ enabled: true })}>Turn On</Button>}>
          Dream is off, so nothing new is being made.
        </Empty>
      </Match>
      <Match when={state.data.paused}>
        <Empty action={<Button onClick={() => pause.mutate(false)}>Resume</Button>}>
          Dream is paused. Resume to make new cards.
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
          Daily limit reached: {quota().used}/{quota().limit} {own()} today.
        </Empty>
      </Match>
      <Match when={kind().failed > 0}>
        <Empty
          action={
            <>
              <Button variant="secondary" onClick={() => retry.mutate()}>
                Retry {plural(kind().failed, "Failed Card")}
              </Button>
              {switchKind}
            </>
          }
        >
          {caughtUp()} {kind().pending} on the way.
        </Empty>
      </Match>
      <Match when>
        <Empty action={switchKind}>
          {caughtUp()}{" "}
          {kind().pending
            ? `${kind().pending} on the way.`
            : "New cards arrive as Dream makes them."}
        </Empty>
      </Match>
    </Switch>
  );
}
