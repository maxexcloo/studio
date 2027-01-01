import { createSignal, Show } from "solid-js";

import type { UpdaterStatus } from "../../api/types.gen";
import { UpdateNotice } from "../../ui/notices/update-notice";
import { useApplyUpdate, useUpdateStatus } from "../settings/studio/queries";
import { ConfirmUpdate } from "../settings/studio/update";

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
      <ConfirmUpdate
        open={confirming()}
        onConfirm={() => applyUpdate.mutate()}
        onOpenChange={setConfirming}
        status={status.data}
      />
    </>
  );
}
