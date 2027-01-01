import type { JSX } from "@solidjs/web";
import { SquareCheck } from "lucide";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";

import { useDismiss } from "../../../lib/history/back";
import { SelectionBar, Tick } from "../../../ui/bars/selection-bar";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";

/** A Library list's selection: what is ticked among the rows it still lists. */
export function useSelection(ids: () => string[]) {
  const [selecting, setSelecting] = createSignal(false, { ownedWrite: true });
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set<string>(), {
    ownedWrite: true,
  });
  const selected = createMemo(() => ids().filter((id) => picked().has(id)));
  const exit = () => {
    setSelecting(false);
    setPicked(new Set<string>());
  };
  useDismiss(selecting, exit);
  onCleanup(exit);
  return {
    selecting,
    selected,
    has: (id: string) => picked().has(id),
    toggle: (id: string) =>
      setPicked((s) => {
        const next = new Set(s);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    start: () => setSelecting(true),
    all: () => setPicked(new Set(ids())),
    exit,
  };
}
export type Selection = ReturnType<typeof useSelection>;

/** Select, in a Library toolbar. */
export const SelectButton = (props: { selection: Selection; disabled?: boolean }) => (
  <Button
    variant="ghost"
    label="Select"
    aria-pressed={props.selection.selecting() ? "true" : "false"}
    disabled={props.disabled}
    onClick={() => (props.selection.selecting() ? props.selection.exit() : props.selection.start())}
  >
    <Icon of={SquareCheck} />
  </Button>
);

/** A row's props while its list is selected: a tap ticks it, and its menu and controls give way. */
export const selectable = (selection: Selection, id: string, onOpen?: () => void) =>
  selection.selecting()
    ? {
        onOpen: () => selection.toggle(id),
        mark: <Tick inline on={selection.has(id)} />,
        menu: undefined,
        trailing: undefined,
      }
    : { onOpen };

/** The selection's bar, floating over the list's foot, with the bulk actions that apply once anything is ticked. */
export const Selected = (props: {
  selection: Selection;
  total: number;
  children?: JSX.Element;
}) => (
  <Show when={props.selection.selecting()}>
    {/* Held above the keyboard, or clear of the home indicator, with the rows passing beneath it. */}
    <div class="pointer-events-none sticky bottom-(--kb) z-(--layer-raised) mt-auto pb-[max(--spacing(3),calc(env(safe-area-inset-bottom)-var(--kb)))]">
      <SelectionBar
        inline
        count={props.selection.selected().length}
        onExit={props.selection.exit}
        total={props.total}
        onAll={props.selection.all}
      >
        <Show when={props.selection.selected().length}>{props.children}</Show>
      </SelectionBar>
    </div>
  </Show>
);

/** A bulk action in the selection's bar. */
export const BulkButton = (props: {
  children: JSX.Element;
  onClick: () => void;
  danger?: boolean;
  pressed?: boolean;
  disabled?: boolean;
  /** Why it can't be pressed, or what it does. */
  title?: string;
}) => (
  <Button
    variant="ghost"
    size="sm"
    title={props.title}
    class="shrink-0"
    tone={props.danger ? "danger" : undefined}
    aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
    disabled={props.disabled}
    onClick={() => props.onClick()}
  >
    {props.children}
  </Button>
);
