import { persisted } from "../../../lib/saved/persisted";

/** What the list shows: chats, Iterate sessions or, unset, both. */
export type Kind = "" | "chats" | "iterate";
export const NO_FILTERS = { media: false, videos: false, pinned: false, model: "" };
/** What the list shows, how it is sorted and its filters, as last left. */
export const [shown, setShown] = persisted("chat-list", {
  show: "" as Kind,
  sort: "",
  ...NO_FILTERS,
});
/** Lists one kind alone, or both; filters only another kind has go. */
export const showKind = (show: Kind) => setShown({ show, media: false, videos: false, model: "" });
/** Lists Iterate's sessions alone, as its own page did. */
export const showIterate = () => showKind("iterate");
