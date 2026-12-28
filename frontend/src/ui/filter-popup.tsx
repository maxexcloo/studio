import type { JSX } from "@solidjs/web";
import { SlidersHorizontal } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { CountBadge } from "./count-badge";
import { Icon } from "./icon";
import { Popup } from "./popup";
import { UseDefault } from "./section";

/** Ratings' names wherever one is shown or filtered on. */
export const RATINGS = { star: "Liked", neutral: "Unrated", hide: "Disliked" } as const;
/** The rating filter's options; Any (no rating filter) goes before them. */
export const RATING_OPTIONS = (Object.keys(RATINGS) as (keyof typeof RATINGS)[]).map((value) => ({
  value,
  label: RATINGS[value],
}));

/** The Filters button, its badge counting the filters in use. */
const trigger = (p: object, props: { active: number; disabled?: boolean }): JSX.Element => (
  <Button {...p} variant="ghost" label="Filters" class="relative" disabled={props.disabled}>
    <Icon of={SlidersHorizontal} />
    <Show when={props.active}>
      <CountBadge count={props.active} />
    </Show>
  </Button>
);

/**
 * The Filters button and its panel: every choice in view, applied as made, with no footer; Use
 * Default in the title row clears them all, greyed out while none is in use, beside Save View…
 * where `onSave` keeps them.
 */
export function FilterPopup(props: {
  active: number;
  onReset: () => void;
  onSave?: () => void;
  /** Whether Use Default has anything to put back, where the defaults narrow; else any filter in use. */
  changed?: boolean;
  children: JSX.Element;
  class?: string;
  disabled?: boolean;
}) {
  return (
    <Popup
      title="Filters"
      tall
      class={props.class ?? "w-96"}
      placement="bottom-end"
      actions={(close) => (
        <div class="flex shrink-0 items-center gap-1">
          <Show when={props.onSave}>
            {(save) => (
              <Button
                size="sm"
                variant="ghost"
                tone="muted"
                // The panel would sit over the name's dialog.
                onClick={() => {
                  const ask = save();
                  close();
                  ask();
                }}
              >
                Save View…
              </Button>
            )}
          </Show>
          <UseDefault disabled={!(props.changed ?? props.active)} onClick={props.onReset} />
        </div>
      )}
      trigger={(p) => trigger(p, props)}
    >
      {/* A switch's own padding, for touch, isn't added to the gaps. */}
      {() => <div class="flex flex-col gap-4 [&_.switch]:-my-2.5">{props.children}</div>}
    </Popup>
  );
}
