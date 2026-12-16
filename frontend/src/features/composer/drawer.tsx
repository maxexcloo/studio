import { createSignal, Show, lazy, Loading, onSettled } from "solid-js";

import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { composer, draft, updateDraft } from "./draft";
import { PromptMentions } from "./mentions";
import { AssistStatus, changePrompt, PromptTools, sendKey } from "./prompt-tools";

const Panel = lazy(() => import("./panel"));

/**
 * The composer on phones: a tall drawer over the gallery, the prompt first and large, the chips
 * wrapped so all show, and Generate at the bottom, above the keyboard (the sheet follows the visual viewport).
 */
export function ComposerDrawer(props: { onClose: () => void }) {
  let prompt!: HTMLTextAreaElement;
  // The panel builds once the sheet has slid in, so building it doesn't drop the slide's frames.
  const [slid, setSlid] = createSignal(false);
  onSettled(() => {
    requestAnimationFrame(() => {
      const sheet = prompt.closest("[role=dialog]")!;
      void Promise.allSettled(sheet.getAnimations().map((a) => a.finished)).then(() =>
        setSlid(true),
      );
    });
  });
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && props.onClose()}
      title="Composer"
      tall
      routed
      keyboard
    >
      <form
        aria-label="Composer"
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => sendKey(e, e.currentTarget)}
        class="relative -mb-3 flex min-h-[calc(var(--visual-viewport-height)-8rem)] flex-col"
      >
        <AssistStatus class="pb-1" />
        {/* The prompt takes only the spare height, whatever its auto-resize sets, so the Panel stays in view. */}
        <div
          class="relative flex min-h-32 flex-1 flex-col *:flex *:min-h-0 *:flex-1 *:flex-col"
          onClick={() => prompt.focus()}
        >
          <TextArea
            label="Prompt"
            ref={(el) => (prompt = el)}
            value={draft().prompt}
            onChange={changePrompt}
            rows={4}
            placeholder={composer.kind === "video" ? "Describe a video…" : "Describe an image…"}
            class="min-h-0 flex-1 border-0! bg-transparent! pr-10! pl-0! text-base! shadow-none! focus:ring-0!"
          />
          <div class="absolute top-0 right-0">
            <PromptTools />
          </div>
        </div>
        <PromptMentions below field={() => prompt} onChange={(prompt) => updateDraft({ prompt })} />
        <Show when={slid()}>
          <Loading fallback={<LoadingState compact label="Loading Models" />}>
            <Guard what="the composer">
              <Panel flush onSent={props.onClose} />
            </Guard>
          </Loading>
        </Show>
      </form>
    </Sheet>
  );
}
