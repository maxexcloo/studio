import { useNavigate } from "@solidjs/router";
import { Match, Show, Switch } from "solid-js";

import { useDreamState } from "../../queries/dream";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { ResetLimit } from "./allocation";
import { KINDS } from "./deck-head";
import { prefs } from "./state";

/** An empty deck says why; the header switches kind and resumes Dream. */
export function DeckEmpty() {
  const state = useDreamState();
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
        <Empty title="Dream Is Paused">Resume it to make new cards.</Empty>
      </Match>
      <Match when={!quota().unlimited && quota().limit > 0 && quota().used >= quota().limit}>
        <Empty
          title="Daily Limit Reached"
          action={
            <Show when={isAdmin(me) && quota().admitted < quota().ceiling}>
              <ResetLimit kind={prefs.kind} />
            </Show>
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
