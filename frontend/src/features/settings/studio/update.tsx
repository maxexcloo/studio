import { Show } from "solid-js";

import type { UpdaterStatus } from "../../../api/types.gen";
import { TextLink } from "../../../ui/buttons/text-link";
import { Confirm } from "../../../ui/dialogs/confirm";

/** A link to a release's notes after a sentence, once Studio knows their address. */
export const ReleaseNotes = (props: { status?: UpdaterStatus }) => (
  <Show when={props.status?.releaseUrl}>
    {(url) => (
      <>
        {" "}
        <TextLink href={url()} target="_blank" rel="noreferrer">
          Release Notes
        </TextLink>
      </>
    )}
  </Show>
);

/** Asks before replacing a standalone Studio with its latest release. */
export const ConfirmUpdate = (props: {
  open: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  status?: UpdaterStatus;
}) => (
  <Confirm
    open={props.open}
    onOpenChange={(open) => props.onOpenChange(open)}
    title="Update Studio"
    action="Update"
    onConfirm={() => props.onConfirm()}
  >
    Studio downloads Studio {props.status?.latest}, verifies its SHA-256 checksum, replaces the
    binary and restarts. Unfinished work then resumes.
    <ReleaseNotes status={props.status} />
  </Confirm>
);
