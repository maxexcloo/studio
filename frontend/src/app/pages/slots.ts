// Screens a feature shows that a feature above it owns, so neither imports the other's folder.
// The shell fills them as it loads (`features/shell/slots.tsx`).
import { createComponent, type JSX } from "@solidjs/web";
import type { Component } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import type { Page } from "./pages";

type Lazy<P extends object> = Component<P> & { preload: () => Promise<unknown> };
type Slots = {
  /** Studio's top bar, which Civitai and Reddit share: `children` centred in it. */
  bar: Component<{ children?: JSX.Element }>;
  /** A reference at full size over whatever it opened from, paging through `ids`. */
  referencePreview: Component<{
    id: number | null;
    ids?: number[];
    onClose: () => void;
    onDeleted: (id: number) => void;
  }>;
  /** Gallery Review's deck, which is Dream's. */
  review: Lazy<{
    items: StoreMedia[];
    scope: string;
    empty: JSX.Element;
    page: Page;
    onLow?: () => void;
  }>;
};

let filled: Slots | undefined;
export const fillSlots = (slots: Slots) => void (filled = slots);
const slots = () => {
  if (!filled) throw new Error("The shell hasn't filled its slots");
  return filled;
};
const slot = <K extends keyof Slots>(name: K): Slots[K] =>
  ((props: never) => createComponent(slots()[name] as Component<never>, props)) as Slots[K];

export const Bar = slot("bar");
export const ReferencePreview = slot("referencePreview");
export const Review = Object.assign(slot("review"), { preload: () => slots().review.preload() });
