// The deck's remembered choices, apart from its state so the shell can read the first cards without that.
import { persisted } from "../../lib/persisted";
import type { DeckView } from "../../queries/dream";

/** Fresh seed for a Mixed deck order. */
export const randomSeed = () => String(Math.floor(Math.random() * 2 ** 31));

/** What the deck shows, remembered across visits: images, no filters, mixed. */
export const [prefs, savePrefs] = persisted<DeckView>("dream:deck", {
  kind: "image",
  status: "",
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
// First visit or upgrade from an older saved state: persist one seed and keep Dream on Images or Videos.
if (!prefs.seed) savePrefs({ seed: randomSeed() });
if (!prefs.kind) savePrefs({ kind: "image" });
if (prefs.status === undefined) savePrefs({ status: "" });
