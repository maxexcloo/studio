import { useQuery } from "@tanstack/solid-query";
import { createSignal, Show } from "solid-js";

import { settingsQueries } from "../../data/core";
import { desktop } from "../../lib/viewport";
import { useRestart } from "../../queries/admin";
import { noop } from "../../queries/client";
import {
  clearRadianceReloadNeeded,
  radianceReloadNeeded,
  useReloadRadiance,
} from "../../queries/fleet";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { SNACKBAR } from "../../ui/notice-slot";
import { toast } from "../../ui/toast";

const [dismissedRestart, setDismissedRestart] = createSignal("");

const bannerClass = () =>
  desktop()
    ? SNACKBAR
    : "mx-2 mb-1 flex items-center gap-3 nest-bar border-border bg-surface px-3 text-sm [--nest-inset:--spacing(1.5)]";

/**
 * Admin-only notice when saved settings require restarting Studio or when Radiance needs a reload,
 * styled and placed alongside the update banner.
 */
export default function RestartBanner() {
  const config = useQuery(() => ({ ...settingsQueries.configuration(), retry: false }));
  const restart = useRestart();
  const reloadRadiance = useReloadRadiance();
  const [confirming, setConfirming] = createSignal(false);

  const pendingKey = () => {
    const keys = (config.isSuccess ? config.data : [])
      .filter((s) => s.restart && (s.source !== "file" || s.writable) && s.source !== "env")
      .map((s) => `${s.key}=${JSON.stringify(s.value)}`)
      .sort();
    return keys.join("|");
  };
  const showRestart = () => !!pendingKey() && dismissedRestart() !== pendingKey();

  return (
    <>
      <Show when={radianceReloadNeeded()}>
        <div role="status" class={bannerClass()}>
          <span class="flex-1">Radiance needs a reload for your changes.</span>
          <Button size="sm" variant="tertiary" onClick={() => clearRadianceReloadNeeded()}>
            Later
          </Button>
          <Button
            size="sm"
            pending={reloadRadiance.isPending}
            onClick={() =>
              void reloadRadiance
                .mutate()
                .then(() => void toast.success("Radiance reloaded."), noop)
            }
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
