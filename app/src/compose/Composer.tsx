// The composer as the page first paints it: the prompt dock alone, which keeps what is typed while
// the full composer (models, chips, options and AI tools) loads as its own chunk.
import { lazy, Suspense } from "react";

import { setPrompt, useCompose } from "@/state/compose";
import { PromptBar } from "@/ui/PromptBar";

const ComposerFull = lazy(() => import("./ComposerFull"));

export function Composer({ onSubmitted }: { onSubmitted?: () => void }) {
  const { prompt } = useCompose();
  return (
    <Suspense
      fallback={
        <PromptBar
          onChange={setPrompt}
          onSubmit={() => undefined}
          placeholder="Prompt…"
          value={prompt}
        />
      }
    >
      <ComposerFull {...(onSubmitted ? { onSubmitted } : {})} />
    </Suspense>
  );
}
