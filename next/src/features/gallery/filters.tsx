import type { JSX } from "@solidjs/web";
import { lazy, Loading } from "solid-js";

import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Popup } from "../../ui/popup";
import { clearFilters, type Kind } from "./state";

const FilterBody = lazy(() => import("./filter-body").then((m) => ({ default: m.FilterBody })));

/** The Filters button's panel: anchored on desktop, a sheet on phones. */
export function FilterPanel(props: {
  kind: Kind;
  count?: number;
  trigger: (props: Record<string, unknown>) => JSX.Element;
}) {
  return (
    <Popup
      title="Filters"
      class="w-[30rem]"
      trigger={props.trigger}
      placement="bottom-end"
      footer={(close) => (
        <div class="flex w-full justify-between gap-2">
          <Button variant="ghost" onClick={() => clearFilters(props.kind)}>
            Reset
          </Button>
          <Button onClick={close}>
            {props.count === undefined ? "Done" : `Show ${props.count}`}
          </Button>
        </div>
      )}
    >
      {() => (
        <Loading fallback={<LoadingState label="Loading Filters" />}>
          <FilterBody kind={props.kind} />
        </Loading>
      )}
    </Popup>
  );
}
