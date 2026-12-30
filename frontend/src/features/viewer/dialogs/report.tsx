import { lazy, Loading, Show } from "solid-js";

import { reported, reporting, setReporting } from "../../../app/openers/report";
import { UpscaleCompare } from "./upscale";

const ItemDialogs = lazy(() =>
  import("../../items/dialogs/item-dialogs").then((m) => ({ default: m.ItemDialogs })),
);
const Report = lazy(() => import("./report-dialog"));

/** Mounted once by the shell: Report and the other item dialogs, so they outlive the menus that open them. */
export function ReportDialog() {
  return (
    <>
      {/* Each item has a dialog of its own, so a late Inspect Image isn't taken for another's. */}
      <Show when={reported()} keyed>
        {(m) => (
          <Loading>
            <Report item={m} open={reporting()} onClose={() => setReporting(false)} />
          </Loading>
        )}
      </Show>
      <Loading fallback={null}>
        <ItemDialogs />
      </Loading>
      <UpscaleCompare />
    </>
  );
}
