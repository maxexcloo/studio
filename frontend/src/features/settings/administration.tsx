import { useNavigate } from "@solidjs/router";
import { createEffect, lazy, Loading, Show } from "solid-js";

import { keys } from "../../data/cache/queries";
import { settingsKeys } from "../../data/cache/settings";
import { libraryKeys } from "../../data/library/library-keys";
import { cloudKeys } from "../../data/plugin-cache/cloud";
import { dreamKeys } from "../../data/plugin-cache/dream";
import { desktop, inApp } from "../../lib/screen/viewport";
import { isAdmin, useMe } from "../../queries/account/settings";
import { queryClient } from "../../queries/client/client";
import { Editor } from "../library/record/editor";
import { Sections } from "./layer";
import { ADMINISTRATION } from "./sections";

const RestartBanner = lazy(() => import("./studio/restart-banner"));

/** What Administration's pages read, which a pull down reads again; the pages beneath it keep theirs. */
const READS = [
  settingsKeys.all,
  libraryKeys.all,
  cloudKeys.all,
  dreamKeys.quality,
  keys.admin,
  keys.deployment,
  keys.models,
  keys.queue,
  keys.services,
];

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
        onRefresh={() =>
          Promise.all(
            READS.map((queryKey) => queryClient.refetchQueries({ queryKey, type: "active" })),
          )
        }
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
