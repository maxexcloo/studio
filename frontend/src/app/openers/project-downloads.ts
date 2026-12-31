// What a pick added to a Dream project was made with and this Studio lacks, offered one at a time.
import { createSignal } from "solid-js";

import type { DreamSourceInputInput, MediaAIResource } from "../../api/types.gen";

/** A LoRA or model a project's pick uses that isn't here. */
export type Wanted = {
  kind: "lora" | "model";
  name: string;
  /** Its link, or words to search for where nothing says where it is from. */
  from: string;
  /** How a LoRA joins the project once installed, by the name it lands under. */
  source?: DreamSourceInputInput;
  /** Whether it was what was picked, so it joins without its file when skipped. */
  picked?: boolean;
};

export const [offered, setOffered] = createSignal<{
  project: { id: number; name: string };
  wanted: Wanted[];
}>();

/** Asks about each in turn: nothing downloads until its own Install is pressed. */
export const offerDownloads = (project: { id: number; name: string }, wanted: Wanted[]) => {
  if (wanted.length) setOffered({ project, wanted });
};

/** What a site's items say they used, by name and file hash, still to be matched to what is here. */
export type Used = () => Promise<MediaAIResource[][]>;

export const [reading, setReading] = createSignal<{
  project: { id: number; name: string };
  used: Used;
}>();
