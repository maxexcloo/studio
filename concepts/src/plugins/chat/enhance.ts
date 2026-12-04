import type { Host } from "@/core";

/** Placeholder: the real tool asks the prompt writer to expand the prompt. */
export default function enhance({ prompt, setPrompt }: Host) {
  setPrompt(
    prompt
      ? `${prompt}, soft volumetric light, 35 mm film`
      : "A quiet harbour at dawn, soft volumetric light",
  );
}
