import { useNavigate } from "@solidjs/router";
import { createEffect, Show } from "solid-js";

import { isAdmin, useMe } from "../../queries/settings";
import { Editor } from "../library/editor";
import { Sections } from "./layer";
import { ADMINISTRATION } from "./sections";

/** Administration: Studio's library and settings, for administrators; any other account lands on Settings. */
export default function Administration() {
  const me = useMe();
  const navigate = useNavigate();
  createEffect(
    () => me.data && !isAdmin(me),
    (other) => void (other && navigate("/settings", { replace: true })),
  );
  return (
    <Show when={isAdmin(me)}>
      <Sections
        name="Administration"
        base="/administration"
        sections={ADMINISTRATION}
        first="models"
      >
        <Editor />
      </Sections>
    </Show>
  );
}
