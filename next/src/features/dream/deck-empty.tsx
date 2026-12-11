import { useNavigate } from "@solidjs/router";
import { Match, Switch } from "solid-js";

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
import { prefs } from "./state";

/** An empty deck says why, and offers the one thing that fills it. */
export function DeckEmpty() {
  const state = useDreamState();
  const count = useDreamCount();
  const save = useSaveDreamSettings();
  const pause = usePause();
  const retry = useRetryFailed();
  const me = useMe(),
    navigate = useNavigate();
  const kind = () => count.data[prefs.kind];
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
        <Empty action={<Button onClick={() => pause.mutate(false)}>Resume</Button>}>
          Dream is paused. Resume to make new cards.
        </Empty>
      </Match>
      <Match when={kind().failed > 0}>
        <Empty
          action={
            <Button variant="secondary" onClick={() => retry.mutate()}>
              Retry {plural(kind().failed, "Failed Card")}
            </Button>
          }
        >
          You're all caught up. {kind().pending} on the way.
        </Empty>
      </Match>
      <Match when>
        <Empty>
          You're all caught up.{" "}
          {kind().pending
            ? `${kind().pending} on the way.`
            : "New cards arrive as Dream makes them."}
        </Empty>
      </Match>
    </Switch>
  );
}
