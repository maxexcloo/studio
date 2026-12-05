// The collapsed composer over the gallery, as legacy had; a run it starts opens in Create.
import { router } from "expo-router";

import { Composer } from "@/compose/Composer";

export function PromptDock() {
  return <Composer onSubmitted={() => router.navigate("/create")} />;
}
