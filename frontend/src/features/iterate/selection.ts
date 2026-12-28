import { ticked } from "../../lib/ticked";

/** The trails ticked in the list, by ref. */
export const { selecting, setSelecting, selected, setSelected, exitSelecting, toggleSelected } =
  ticked();
