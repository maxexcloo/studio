// Takes a prompt found elsewhere, such as a Civitai image's or one a vision model wrote, into the
// composer and opens Create to run it.
import { router } from "expo-router";

import { setPrompt, setSettings } from "@/state/compose";
import { tap } from "@/ui/feedback";

export function composeFrom(prompt: string, negative?: string) {
  setPrompt(prompt);
  if (negative) setSettings({ negative_prompt: negative });
  tap();
  router.navigate("/create");
}
