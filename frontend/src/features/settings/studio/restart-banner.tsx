import { useQuery } from "@tanstack/solid-query";
import { createSignal, Show } from "solid-js";

import { settingsQueries } from "../../../data/cache/settings";
import { lockReason } from "../../../queries/account/locked";
import { noop } from "../../../queries/client/client";
import { UpdateNotice } from "../../../ui/notices/update-notice";
import { useFleet, useReloadRadiance } from "../../library/files/fleet-queries";
import { useRestart } from "./queries";
import { confirmRestart } from "./restart";

const [dismissedRestart, setDismissedRestart] = createSignal("");
const [dismissedFleet, setDismissedFleet] = createSignal("");

/**
 * Administrators' notices, beside the update's: `radiance.yaml` changed since Radiance loaded it, or
 * saved settings wait for Studio to restart. `Later` hides one until something else changes.
 */
export default function RestartBanner() {
  const config = useQuery(() => ({ ...settingsQueries.configuration(), retry: false }));
  const restart = useRestart();
  const fleet = useFleet();
  const reloadRadiance = useReloadRadiance();

  const pendingKey = () => {
    const keys = ((config.isSuccess && config.data) || [])
      .filter((s) => s.restart && !lockReason(s))
      .map((s) => `${s.key}=${JSON.stringify(s.value)}`)
      .sort();
    return keys.join("|");
  };
  const showRestart = () => !!pendingKey() && dismissedRestart() !== pendingKey();

  const staleFleet = () => {
    const f = fleet();
    return f?.stale && dismissedFleet() !== f.version ? f.version : "";
  };

  return (
    <>
      <Show when={staleFleet()}>
        <UpdateNotice
          message="Radiance needs a reload."
          action="Reload"
          pending={reloadRadiance.isPending}
          onAction={() => void reloadRadiance.mutate().catch(noop)}
          onLater={() => setDismissedFleet(staleFleet())}
        />
      </Show>
      <Show when={showRestart()}>
        <UpdateNotice
          message="Studio needs a restart."
          action="Restart"
          pending={restart.isPending}
          onAction={() => confirmRestart(config.data, () => restart.mutate())}
          onLater={() => setDismissedRestart(pendingKey())}
        />
      </Show>
    </>
  );
}
