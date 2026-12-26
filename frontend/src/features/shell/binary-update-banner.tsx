import { createSignal, Show } from "solid-js";

import type { UpdaterStatus } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { useApplyUpdate, useUpdateStatus } from "../../queries/admin";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { SNACKBAR } from "../../ui/notice-slot";
import { TextLink } from "../../ui/text-link";

const [dismissedRelease, setDismissedRelease] = createSignal("");

const busy = (s?: UpdaterStatus) =>
  s?.state === "downloading" || s?.state === "installing" || s?.state === "restarting";

const bannerClass = () =>
  desktop()
    ? SNACKBAR
    : "mx-2 mb-1 flex items-center gap-3 nest-bar border-border bg-surface px-3 text-sm [--nest-inset:--spacing(1.5)]";

/** Admin-only standalone binary update notice, loaded lazily only when self-updates are supported. */
export default function BinaryUpdateBanner() {
  const status = useUpdateStatus(() => true);
  const applyUpdate = useApplyUpdate();
  const [confirming, setConfirming] = createSignal(false);
  const ready = () => {
    const s = status.data;
    return !!s?.available && !s.dev && !!s.latest && !busy(s) && dismissedRelease() !== s.latest;
  };
  return (
    <>
      <Show when={ready()}>
        <div role="status" class={bannerClass()}>
          <span class="flex-1">Studio {status.data!.latest} is available.</span>
          <Button
            size="sm"
            variant="tertiary"
            onClick={() => setDismissedRelease(status.data!.latest!)}
          >
            Later
          </Button>
          <Button size="sm" pending={applyUpdate.isPending} onClick={() => setConfirming(true)}>
            Update
          </Button>
        </div>
      </Show>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Update Studio"
        action="Update"
        onConfirm={() => applyUpdate.mutate()}
      >
        Studio downloads Studio {status.data?.latest}, verifies its SHA-256 checksum, replaces the
        binary and restarts. Unfinished work then resumes.
        <Show when={status.data?.releaseUrl}>
          {(url) => (
            <>
              {" "}
              <TextLink href={url()} target="_blank" rel="noreferrer">
                Release Notes
              </TextLink>
            </>
          )}
        </Show>
      </Confirm>
    </>
  );
}
