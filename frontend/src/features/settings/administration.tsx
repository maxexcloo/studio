import { useNavigate } from "@solidjs/router";
import { createEffect, lazy, Loading, Show } from "solid-js";

import { desktop, inApp } from "../../lib/viewport";
import { isAdmin, useMe } from "../../queries/settings";
import { Editor } from "../library/editor";
import { Sections } from "./layer";
import { ADMINISTRATION } from "./sections";

const RestartBanner = lazy(() => import("../shell/restart-banner"));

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
        // A phone's layer covers the shell's own, which the native app leaves out, and what needs a restart or reload changes here.
        notice={
          <Show when={inApp || !desktop()}>
            <Loading fallback={null}>
              <RestartBanner />
            </Loading>
          </Show>
        }
      >
        <Editor />
      </Sections>
    </Show>
  );
}
