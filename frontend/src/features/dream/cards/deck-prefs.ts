// The deck's remembered choices, apart from its state so the shell can read the first cards without that.
import { flush } from "solid-js";

import { persisted } from "../../../lib/saved/persisted";
import type { DeckView } from "../../../queries/dream";

/** Fresh seed for a Mixed deck order. */
export const randomSeed = () => String(Math.floor(Math.random() * 2 ** 31));

/** What the deck shows, remembered across visits: images, no filters, mixed. */
export const [prefs, savePrefs] = persisted<DeckView>("dream:deck", {
  kind: "image",
  aspect: "",
  family: "",
  format: "",
  length: "",
  lora: "",
  source: "",
  model: "",
  project: "",
  sort: "mixed",
  seed: "",
});
// A first visit keeps the order it draws. Both kinds, as a project's Show in Dream deals them, last until a reload.
if (!prefs.seed) savePrefs({ seed: randomSeed() });
if (!prefs.kind) savePrefs({ kind: "image" });
// The first cards may be asked for in the same task, as Studio starts on Dream.
flush();
