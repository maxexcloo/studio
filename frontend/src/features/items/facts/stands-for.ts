// What a tile stands for in the gallery's grouped views, apart from the stacks that show it.
import type { StoreMedia } from "../../../api/types.gen";
import { choices, galleryOf } from "../../../app/gallery/gallery-state";

/** Whether a folded list's tile stands for a run, a chat or a comparison of several items. */
export const stacked = (m: StoreMedia) => (m.stack ?? 0) > 1;

/** Whether the gallery's stacks are chats (View › Chats) rather than runs. */
export const ofChats = (m: StoreMedia) => choices(galleryOf(m.kind)).view === "chats";

/** The comparison a tile stands for (View › Comparisons): its address, for Open Comparison. */
export const comparisonOf = (m: StoreMedia) =>
  choices(galleryOf(m.kind)).view === "comparisons" && m.comparisonId
    ? `/compare/${m.comparisonId}`
    : undefined;

/** The chat an item came from, as the gallery narrows to it; none for Iterate's or another origin's. */
export const chatOf = (m: StoreMedia) =>
  m.origin === "chat" && m.originRef && !m.originRef.startsWith("trail:")
    ? { origin: ["chat"], ref: m.originRef, title: m.originDetail }
    : undefined;
