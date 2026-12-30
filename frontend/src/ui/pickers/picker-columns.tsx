import type { JSX } from "@solidjs/web";
import { Plus } from "lucide";
import { createEffect, createSignal, Show } from "solid-js";

import { desktop } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";

/** A wide picker's scrolling part: on desktop it scrolls alone to the popup's edge, on phones with the sheet. */
export const SCROLLS =
  "md:-mx-1 md:-mb-4 md:min-h-0 md:flex-1 md:overflow-y-auto md:overscroll-contain md:px-1 md:pt-1 md:pb-4";

/**
 * A wide picker's two parts: what there is to choose from beside what is chosen, or on phones one
 * at a time, `adding` showing the choices. Both stay mounted, so each keeps its place.
 */
export function PickerColumns(props: {
  adding: boolean;
  choices: JSX.Element;
  chosen: JSX.Element;
  /** Halves the width between the two, where what is chosen holds as much as the choices. */
  even?: boolean;
  /** Takes files pasted or dropped anywhere in the picker. */
  onFiles?: (files: File[]) => void;
}) {
  const take = (e: Event, data: DataTransfer | null) => {
    const files = [...(data?.files ?? [])];
    if (!props.onFiles || !files.length) return;
    e.preventDefault();
    props.onFiles(files);
  };
  return (
    <div
      onPaste={(e) => take(e, e.clipboardData)}
      onDragOver={(e) =>
        props.onFiles && e.dataTransfer?.types.includes("Files") && e.preventDefault()
      }
      onDrop={(e) => take(e, e.dataTransfer)}
      // On phones the part showing fills the sheet, so its empty line centres in it.
      class={[
        "max-md:flex max-md:min-h-full max-md:flex-col md:grid md:min-h-0 md:flex-1 md:grid-rows-[minmax(0,1fr)] md:gap-4",
        props.even ? "md:grid-cols-2" : "md:grid-cols-[minmax(0,1fr)_20rem]",
      ]}
    >
      <div
        class={["flex min-w-0 flex-col gap-3 max-md:flex-1", { "max-md:hidden": !props.adding }]}
      >
        {props.choices}
      </div>
      <div
        class={[
          "flex min-w-0 flex-col gap-2 max-md:flex-1 md:-my-4 md:border-l md:border-separator md:py-4 md:pl-4",
          { "max-md:hidden": props.adding },
        ]}
      >
        {props.chosen}
      </div>
    </div>
  );
}

/**
 * The chosen part's heading: its name, how many of the most it takes, an action of its own and
 * Clear, which becomes Undo until something is chosen again. `onClear` returns what puts it back.
 */
export function ChosenHeading(props: {
  title: string;
  count: number;
  most: number;
  onClear: () => () => void;
  empty: boolean;
  action?: JSX.Element;
}) {
  const [undo, setUndo] = createSignal<() => void>();
  createEffect(
    () => props.empty,
    (empty) => {
      if (!empty) setUndo(undefined);
    },
  );
  return (
    <div class="flex min-h-9 shrink-0 items-center gap-2">
      <h3 class="flex-1 text-sm font-medium">
        {props.title}
        <span class="ml-2 font-normal text-muted tabular-nums">
          {props.count} of {props.most}
        </span>
      </h3>
      <Show
        when={!props.empty}
        fallback={
          <Show when={undo()}>
            {(back) => (
              <Button size="sm" variant="ghost" class="-mr-3" onClick={() => back()()}>
                Undo
              </Button>
            )}
          </Show>
        }
      >
        {props.action}
        <Button
          size="sm"
          variant="ghost"
          class="-mr-3"
          onClick={() => {
            const back = props.onClear();
            setUndo(() => back);
          }}
        >
          Clear
        </Button>
      </Show>
    </div>
  );
}

/** Switches a phone's picker between its parts, from the sheet's title row. */
export const PickerSwitch = (props: {
  adding: boolean;
  onChange: (adding: boolean) => void;
  /** What is chosen, such as "LoRAs", and the chosen part's name. */
  noun: string;
  title: string;
  count: number;
}) => (
  <Show when={!desktop()}>
    <Button
      size="sm"
      variant="secondary"
      aria-label={props.adding ? undefined : `Add ${props.noun}`}
      onClick={() => props.onChange(!props.adding)}
    >
      <Show
        when={props.adding}
        fallback={
          <>
            <Icon of={Plus} />
            Add
          </>
        }
      >
        {props.title} · {props.count}
      </Show>
    </Button>
  </Show>
);
