import { persisted } from "../../lib/persisted";

/** This device's switches, which Studio doesn't store: the gallery reads them too. */
export const [local, saveLocal] = persisted("settings", { doubleTapStar: false, hud: false }, true);
