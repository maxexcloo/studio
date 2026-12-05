// Each space's toolbar, by space, for iOS's shared navigation bar to show the open space's. Spaces
// publish on every render; the bar re-renders only when what it shows changes, so publishing never
// loops back through the pager.
import { createStore } from "@/state/store";

import type { ToolbarProps } from "./types";

const latest = new Map<string, ToolbarProps>();
const shapes = createStore<Record<string, string>>({});

/** What the bar draws, without the callbacks that change on every render. */
const shape = (props: ToolbarProps) =>
  JSON.stringify(props, (_, value) => (typeof value === "function" ? undefined : value));

export function publish(props: ToolbarProps) {
  latest.set(props.space, props);
  const next = shape(props);
  if (shapes.get()[props.space] !== next) shapes.set({ ...shapes.get(), [props.space]: next });
}

export function unpublish(space: string) {
  latest.delete(space);
  const { [space]: _, ...rest } = shapes.get();
  shapes.set(rest);
}

export function useBar(space?: string) {
  shapes.useValue();
  return space === undefined ? undefined : latest.get(space);
}
