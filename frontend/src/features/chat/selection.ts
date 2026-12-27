import { ticked } from "../../lib/ticked";

/** The conversations ticked in the list. */
export const { selecting, setSelecting, selected, setSelected, exitSelecting, toggleSelected } =
  ticked();
