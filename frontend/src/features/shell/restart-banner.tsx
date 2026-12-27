import { useQuery } from "@tanstack/solid-query";
import { createSignal, Show } from "solid-js";

import { settingsQueries } from "../../data/core";
import { desktop } from "../../lib/viewport";
import { useRestart } from "../../queries/admin";
import { noop } from "../../queries/client";
import { useFleet, useReloadRadiance } from "../../queries/fleet";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { SNACKBAR } from "../../ui/notice-slot";

const [dismissedRestart, setDismissedRestart] = createSignal("");
const [dismissedFleet, setDismissedFleet] = createSignal("");

const bannerClass = () =>
  desktop()
    ? SNACKBAR
    : "mx-2 mb-1 flex items-center gap-3 nest-bar border-border bg-surface px-3 text-sm [--nest-inset:--spacing(1.5)]";

/**
 * Administrators' notices, beside the update's: `radiance.yaml` changed since Radiance loaded it, or
 * saved settings wait for Studio to restart. `Later` hides one until something else changes.
 */
export default function RestartBanner() {
  const config = useQuery(() => ({ ...settingsQueries.configuration(), retry: false }));
  const restart = useRestart();
  const fleet = useFleet();
  const reloadRadiance = useReloadRadiance();
  const [confirming, setConfirming] = createSignal(false);

  const pendingKey = () => {
    const keys = ((config.isSuccess && config.data) || [])
      .filter((s) => s.restart && (s.source !== "file" || s.writable) && s.source !== "env")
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
        <div role="status" class={bannerClass()}>
          <span class="flex-1">Radiance needs a reload for your changes.</span>
          <Button size="sm" variant="tertiary" onClick={() => setDismissedFleet(staleFleet())}>
            Later
          </Button>
          <Button
            size="sm"
            pending={reloadRadiance.isPending}
            onClick={() => void reloadRadiance.mutate().catch(noop)}
          >
            Reload
          </Button>
        </div>
      </Show>
      <Show when={showRestart()}>
        <div role="status" class={bannerClass()}>
          <span class="flex-1">Restart Studio to apply your changed settings.</span>
          <Button size="sm" variant="tertiary" onClick={() => setDismissedRestart(pendingKey())}>
            Later
          </Button>
          <Button size="sm" pending={restart.isPending} onClick={() => setConfirming(true)}>
            Restart
          </Button>
        </div>
      </Show>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Restart Studio"
        action="Restart"
        onConfirm={() => void restart.mutate()}
      >
        Studio restarts to apply your changed settings. Unfinished work resumes once it is back.
      </Confirm>
    </>
  );
}
