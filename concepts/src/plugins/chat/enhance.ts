import type { Host } from "@/core";
import { toast } from "@/kit";

/** Placeholder: the real tool asks the prompt writer to expand what was written. */
export default function enhance({ prompt, setPrompt }: Host) {
  if (!prompt.trim()) {
    toast({
      description: "Enhance builds on what you have written.",
      title: "Write a prompt first",
    });
    return;
  }
  setPrompt(`${prompt}, soft volumetric light, 35 mm film`);
}
