import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { ItemDialogs } from "../gallery/dialogs";
import { UpscaleCompare } from "./upscale";

const Report = lazy(() => import("./report-dialog"));

// Kept mounted with the last item, so the dialog plays its exit.
const [reported, setReported] = createSignal<StoreMedia>();
const [reporting, setReporting] = createSignal(false);
/** Opens Report for an item: reasons that fix and rerun, and Inspect Image. */
export const openReport = (m: StoreMedia) => {
  setReported(m);
  setReporting(true);
};

/** Mounted once by the shell: Report and the other item dialogs, so they outlive the menus that open them. */
export function ReportDialog() {
  return (
    <>
      <Show when={reported()}>
        {(m) => (
          <Loading>
            <Report item={m()} open={reporting()} onClose={() => setReporting(false)} />
          </Loading>
        )}
      </Show>
      <ItemDialogs />
      <UpscaleCompare />
    </>
  );
}
