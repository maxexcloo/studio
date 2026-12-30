import { useNavigate } from "@solidjs/router";
import { createEffect, Show } from "solid-js";

import { hasPlugin, useMe } from "../../queries/account/settings";
import { Sections } from "./layer";
import { DREAM } from "./sections";

/** Dream: the account's Dream records, settings and suggestions, and its Taste; with Dream off, Taste and its suggestions, under that name. */
export default function DreamScreen() {
  const me = useMe();
  const navigate = useNavigate();
  const available = () => hasPlugin(me, "dream") || hasPlugin(me, "taste");
  createEffect(
    () => me.data && !available(),
    (off) => void (off && navigate("/images", { replace: true })),
  );
  return (
    <Show when={available()}>
      <Sections
        name={hasPlugin(me, "dream") ? "Dream" : "Taste"}
        base="/dream-settings"
        sections={DREAM}
        first="projects"
      />
    </Show>
  );
}
