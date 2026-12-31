import { CircleMinus, PenLine, WandSparkles } from "lucide";
import { flush, For, Show, snapshot } from "solid-js";

import { useReviewFirst } from "../../../app/items/review-first";
import { useMe } from "../../../queries/account/settings";
import { useAssistantModel } from "../../../queries/models/assistant";
import { askText } from "../../../ui/dialogs/dialogs";
import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { undoable } from "../../../ui/notices/undo";
import { PickerHeading } from "../../../ui/pickers/grouped-picker";
import { CHOICES, Choice, PickerChip } from "../../../ui/pickers/picker-chip";
import { changeDraft, composer, draft, updateDraft } from "../draft/draft";
import { shortened, stepped } from "../draft/prompt-steps";
import { NEGATIVE, useEnhance } from "../prompt/enhance";
import { applyPatch, busy, propose, setBusy } from "../prompt/proposal";
import { useGenerate } from "../submit/submit";
import {
  askChange,
  assist,
  changeMode,
  draftInput,
  Ideas,
  Suggested,
  Templates,
} from "./assistant-parts";

/** The AI tools: Check Prompt First and Enhance's level and add-ons, then ideas for an empty prompt, otherwise templates, custom and suggested changes, and a negative prompt. */
export function AssistantChip() {
  const me = useMe();
  return (
    <Show when={me.data?.access.features?.promptAssistant}>
      <Tools />
    </Show>
  );
}

function Tools() {
  const enhance = useEnhance();
  const gen = useGenerate();
  const review = useReviewFirst();
  const current = gen.current;
  const model = useAssistantModel();
  const change = (ask: { change?: string; templateId?: string }, name = ask.change) =>
    askChange(model(), current(), ask, (out, kind) => {
      applyPatch(out, {
        kind,
        review: review.first() || gen.reasons().length > 0,
        summary: out.summary,
        made: { step: "changed", model: out.writer, detail: shortened(name) },
      });
      // With Check Prompt First off the change runs at once, unless another output is open by now.
      if (!review.first() && composer.kind === kind) {
        setBusy("");
        flush();
        void gen.run();
      }
    });
  // Write Negative, a group of its own.
  const writing = (close: () => void) => (
    <Show when={current()?.caps.negative}>
      <hr class="my-1 border-separator first:hidden" />
      <Choice
        lead={<Icon of={CircleMinus} />}
        description="Writes what to keep out."
        onClick={() => {
          close();
          void assist(
            "Writing Negative…",
            draftInput("negative", model(), current()),
            (out, kind) => {
              if (!out.text) return;
              const { negative, prompt, history } = snapshot(composer[kind]),
                written = out.text.trim();
              const undo = changeDraft(
                {
                  negative: written,
                  history: prompt.trim()
                    ? stepped(
                        { negative, prompt, history },
                        { step: "negative", model: out.writer },
                        { negative: written },
                      )
                    : undefined,
                },
                kind,
              );
              if (negative.trim()) undoable("Negative prompt replaced.", undo);
            },
          );
        }}
      >
        Write Negative
      </Choice>
      <hr class="my-1 border-separator last:hidden" />
    </Show>
  );
  return (
    <>
      <PickerChip
        label="AI Tools"
        panel
        text="AI Tools"
        icon={
          <Show when={busy()} fallback={<Icon of={WandSparkles} />}>
            <Spinner />
          </Show>
        }
      >
        {(close) => (
          <div class={CHOICES}>
            <Choice toggle on={review.first()} onClick={review.toggle}>
              Check Prompt First
            </Choice>
            <hr class="my-1 border-separator" />
            <PickerHeading>Enhance Prompts</PickerHeading>
            <For each={enhance.levels()} keyed={(l) => l.id}>
              {(l) => (
                <>
                  <Show when={l().section}>
                    {(section) => <PickerHeading>{section()}</PickerHeading>}
                  </Show>
                  <Choice
                    on={enhance.level() === l().id}
                    description={l().hint}
                    onClick={() => updateDraft({ enhance: l().id })}
                  >
                    {l().name}
                  </Choice>
                </>
              )}
            </For>
            <PickerHeading>Add-Ons</PickerHeading>
            <For
              each={enhance.addOns().filter((a) => a.id !== NEGATIVE || current()?.caps.negative)}
              keyed={(a) => a.id}
            >
              {(a) => (
                <Choice
                  toggle
                  on={enhance.addOnsOn().includes(a().id)}
                  description={a().hint}
                  onClick={() => enhance.toggle(a().id)}
                >
                  {a().name}
                </Choice>
              )}
            </For>
            <Show
              when={draft().prompt.trim()}
              fallback={
                <Ideas
                  model={model()}
                  pick={({ label, steps, text }) => {
                    propose(text, { summary: label, history: steps });
                    close();
                  }}
                />
              }
            >
              <Templates
                mode={changeMode(current())}
                pick={(templateId, name) => {
                  close();
                  void change({ templateId }, name);
                }}
              />
              <Choice
                lead={<Icon of={PenLine} />}
                description="Applies a change you describe."
                onClick={() => {
                  close();
                  askText({
                    title: "Custom Change",
                    label: "Change",
                    action: "Change",
                    placeholder: "Make it a winter scene at dusk",
                    long: true,
                    enter: true,
                    run: (words) => void change({ change: words }),
                  });
                }}
              >
                Custom…
              </Choice>
              <Suggested
                model={model()}
                pick={(words) => {
                  close();
                  void change({ change: words });
                }}
              />
              {writing(close)}
            </Show>
          </div>
        )}
      </PickerChip>
    </>
  );
}
