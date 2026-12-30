import { Dynamic, type JSX } from "@solidjs/web";
import { type Component, createEffect, createSignal, Loading, Show } from "solid-js";

import { Guard } from "../../app/pages/guard";
import { desktop, keyboard } from "../../lib/screen/viewport";
import { unanswered, useModels } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { TextArea } from "../../ui/fields/text-field";
import { Sheet } from "../../ui/layers/sheet";
import { LoadingState } from "../../ui/marks/empty";
import { AssistantChip } from "./assistant/assistant";
import {
  AssistStatus,
  changePrompt,
  EditStatus,
  PromptTools,
  sendKey,
  useEnterSends,
} from "./assistant/prompt-tools";
import { composer, draft, type Kind } from "./draft/draft";
import { FieldClear } from "./draft/field-clear";
import { undoProposal } from "./prompt/proposal";
import { recentKey, RecentChip } from "./prompt/recent";
import { usePromptText } from "./submit/submit";

type PanelComponent = Component<{
  flush?: boolean;
  shown: boolean;
  onSent: () => void;
  onSwitchKind: (kind: Kind) => void;
}>;

/** As tall as an image's controls on a phone, four rows of chips and actions or a wider one's three, so what loads takes their place without a jump. */
export const CONTROLS = "min-h-[14.2rem] min-[25rem]:min-h-[11.4rem]";

/**
 * The composer on phones: a sheet as tall as its content, the prompt, the chips wrapped so all
 * show, then the footer with Generate. While the prompt is being typed into it fills the sheet
 * above the keyboard with one bar of prompt tools and Done, and nothing else.
 */
export function ComposerDrawer(props: {
  open: boolean;
  panel: PanelComponent;
  /** Over a viewer rather than as its page, on desktop too. */
  over?: boolean;
  onClose: () => void;
  onSwitchKind: (kind: Kind) => void;
}) {
  let prompt!: HTMLTextAreaElement;
  const text = usePromptText();
  const enter = useEnterSends();
  const [typing, setTyping] = createSignal(false);
  createEffect(
    () => props.open,
    (open) => {
      if (!open) setTyping(false);
    },
  );
  // Android's Back drops the keyboard and leaves focus in the prompt, so typing ends with it.
  createEffect(keyboard, (up, was) => {
    if (was && !up && document.activeElement === prompt) {
      setTyping(false);
      prompt.blur();
    }
  });
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title="Composer"
      untitled={!desktop()}
      fill={typing()}
      routed={!props.over}
      wide
    >
      <form
        aria-label="Composer"
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (sendKey(e, e.currentTarget, enter()) || recentKey(e, prompt, e.currentTarget)) return;
          // As the dock's: an assistant proposal goes first, and a popup keeps its own Escape.
          if (e.key === "Escape" && e.currentTarget.contains(e.target) && undoProposal())
            e.preventDefault();
        }}
        class={["flex flex-col gap-1", { "h-full": typing() }]}
      >
        <EditStatus class="pb-1" />
        <AssistStatus class="pb-1" />
        {/* Typing ends when focus leaves the prompt within the sheet, or the keyboard closes; a popup over it keeps it. */}
        <div
          class={[
            "flex",
            desktop() ? "items-start" : "flex-col",
            { "min-h-0 flex-1 *:min-h-0 *:flex-1": typing() },
          ]}
          onFocusIn={() => !desktop() && setTyping(true)}
          onFocusOut={(e) => {
            const to = e.relatedTarget as Node | null;
            if (!to || e.currentTarget.closest("[role=dialog]")!.contains(to)) setTyping(false);
          }}
        >
          <TextArea
            hideLabel
            label={text().label}
            ref={(el) => (prompt = el)}
            value={draft().prompt}
            onChange={changePrompt}
            rows={3}
            placeholder={text().placeholder}
            bare
            class={`px-0! text-base! ${typing() ? "flex-1" : "max-h-[40dvh]"}`}
          />
          <Show when={desktop()}>
            <RecentChip />
            <PromptTools />
          </Show>
        </div>
        <Loading fallback={<ModelsLoading class={CONTROLS} />}>
          <ModelsGuard class={CONTROLS}>
            <Dynamic
              component={props.panel}
              flush
              shown={!typing()}
              onSent={props.onClose}
              onSwitchKind={props.onSwitchKind}
            />
          </ModelsGuard>
        </Loading>
        <Show when={typing()}>
          {/* The bar's controls leave focus, and so the keyboard, in the prompt. Presses in a popup opened from it bubble here too, and keep their own. */}
          <div
            role="group"
            aria-label="Prompt Tools"
            class="flex shrink-0 items-center gap-1 border-t border-separator pt-2"
            onMouseDown={(e) => e.currentTarget.contains(e.target as Node) && e.preventDefault()}
          >
            <Show when={composer.kind !== "audio"}>
              <AssistantChip />
            </Show>
            <RecentChip />
            <PromptTools />
            <span class="flex-1" />
            <FieldClear label="Prompt" value={draft().prompt} onChange={changePrompt} />
            <Button
              onClick={() => {
                setTyping(false);
                prompt.blur();
              }}
            >
              Done
            </Button>
          </div>
        </Show>
      </form>
    </Sheet>
  );
}

/** What stands for the composer's controls until the models load, saying so while Radiance isn't answering; the read is tried again by itself. */
export function ModelsLoading(props: { class?: string }) {
  const models = useModels();
  return (
    <LoadingState
      compact
      label={unanswered(models) ? "Radiance isn't answering." : "Loading Models"}
      class={props.class}
    />
  );
}

/** The composer's controls, which a failure replaces with one line where `ModelsLoading` stood, as tall. */
export function ModelsGuard(props: { class?: string; children: JSX.Element }) {
  return (
    <Guard compact what="the models" class={`justify-center! text-sm! ${props.class ?? "py-4"}`}>
      {props.children}
    </Guard>
  );
}
