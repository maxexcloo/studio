import { createSignal, Show } from "solid-js";

import type { UpdaterStatus } from "../../api/types.gen";
import { TextLink } from "../../ui/buttons/text-link";
import { Confirm } from "../../ui/dialogs/confirm";
import { UpdateNotice } from "../../ui/notices/update-notice";
import { useApplyUpdate, useUpdateStatus } from "../settings/studio/queries";

const [dismissedRelease, setDismissedRelease] = createSignal("");

const busy = (s?: UpdaterStatus) =>
  s?.state === "downloading" || s?.state === "installing" || s?.state === "restarting";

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
        <UpdateNotice
          message={`Studio ${status.data!.latest} is available.`}
          action="Update"
          pending={applyUpdate.isPending}
          onAction={() => setConfirming(true)}
          onLater={() => setDismissedRelease(status.data!.latest!)}
        />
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
