import { persisted } from "../saved/persisted";

/** Video mute choice, shared per account across the viewer, Dream and comparisons. */
export const [sound, saveSound] = persisted("sound", { muted: false });
