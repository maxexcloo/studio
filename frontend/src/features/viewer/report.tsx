import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { ItemDialogs } from "../gallery/dialogs";
import { UpscaleCompare } from "./upscale";

const Report = lazy(() => import("./report-dialog"));

const [reporting, setReporting] = createSignal<StoreMedia>();
/** Opens Report for an item: reasons that fix and rerun, and Inspect Image. */
export const openReport = (m: StoreMedia) => setReporting(m);

/** Mounted once by the shell: Report and the other item dialogs, so they outlive the menus that open them. */
export function ReportDialog() {
  return (
    <>
      <Show when={reporting()}>
        {(m) => (
          <Loading>
            <Report item={m()} onClose={() => setReporting()} />
          </Loading>
        )}
      </Show>
      <ItemDialogs />
      <UpscaleCompare />
    </>
  );
}
