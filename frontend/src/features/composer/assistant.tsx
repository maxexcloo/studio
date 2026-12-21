import { CircleMinus, Music, WandSparkles } from "lucide";
import { createSignal, flush, For, Show } from "solid-js";

import type { ChatAssistantInputInput } from "../../api/types.gen";
import { firstLine, recordLine } from "../../lib/record-line";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { CHOICES, Choice, PickerChip } from "../../ui/picker-chip";
import { TextArea } from "../../ui/text-field";
import { useReviewFirst } from "../viewer/change";
import { applyPatch, Ideas, Suggested, Templates } from "./assistant-parts";
import { composer, draft, updateDraft } from "./draft";
import { LEVELS, useEnhance } from "./enhance";
import { busy, propose, setBusy, stoppable } from "./proposal";
import { useGenerate } from "./submit";

/** The AI tools: Review Prompt and Enhance, then ideas for an empty prompt, otherwise templates, custom and suggested changes, a soundtrack and a negative prompt. */
export function AssistantChip() {
  const me = useMe();
  return (
    <Show when={hasPlugin(me, "chat")}>
      <Tools />
    </Show>
  );
}

function Tools() {
  const me = useMe();
  const enhance = useEnhance();
  const gen = useGenerate();
  const review = useReviewFirst();
  const current = gen.current;
  const model = useAssistantModel();
  const [custom, setCustom] = createSignal(false);
  const [change, setChange] = createSignal("");
  const mode = () =>
    current()?.caps.kind === "video" ? undefined : draft().references.length ? "edit" : "recreate";
  const input = (action: string, extra: Partial<ChatAssistantInputInput> = {}) => ({
    action,
    model: model(),
    generationModel: current()?.id,
    prompt: draft().prompt,
    loras: draft()
      .loras.filter((l) => l.enabled)
      .map((l) => l.name),
    referenceIds: [...draft().references, ...draft().pictures].filter(Boolean),
    ...extra,
  });
  const run = async (
    status: string,
    body: ChatAssistantInputInput,
    close?: () => void,
    done: (out: Awaited<ReturnType<typeof askAssistant>>) => void = (out) =>
      out.text && propose(out.text),
  ) => {
    close?.();
    setBusy(status);
    try {
      const out = await stoppable((signal) => askAssistant(body, signal));
      if (out) done(out);
    } finally {
      setBusy("");
    }
  };
  const askChange = (ask: { change?: string; templateId?: string }, close?: () => void) =>
    run(
      "Changing Prompt…",
      input("ask-change", { ...ask, ...(mode() && { mode: mode() }) }),
      close,
      (out) => {
        applyPatch(out.patch ?? {});
        // With Review Prompt off the change runs at once.
        if (!review.first()) {
          setBusy("");
          flush();
          void gen.run();
        }
      },
    );
  // Write Soundtrack and Write Negative, a group of their own.
  const writing = (close: () => void) => (
    <Show when={current()?.caps.audio || current()?.caps.negative}>
      <hr class="my-1 border-separator first:hidden" />
      <Show when={current()?.caps.audio}>
        <Choice
          lead={<Icon of={Music} />}
          onClick={() =>
            run(
              "Writing Soundtrack…",
              input("song"),
              close,
              (out) =>
                out.text && updateDraft({ prompt: `${draft().prompt.trim()} ${out.text.trim()}` }),
            )
          }
        >
          Write Soundtrack
        </Choice>
      </Show>
      <Show when={current()?.caps.negative}>
        <Choice
          lead={<Icon of={CircleMinus} />}
          onClick={() =>
            run(
              "Writing Negative…",
              input("negative"),
              close,
              (out) => out.text && updateDraft({ negative: out.text.trim() }),
            )
          }
        >
          Write Negative
        </Choice>
      </Show>
      <hr class="my-1 border-separator last:hidden" />
    </Show>
  );
  return (
    <>
      <PickerChip
        label="AI Tools"
        panel
        tall
        text="AI Tools"
        icon={
          <Show when={busy()} fallback={<Icon of={WandSparkles} />}>
            <Spinner />
          </Show>
        }
      >
        {(close) => (
          <div class={CHOICES}>
            {/* Writing is what audio and video turn to first; images keep it last. */}
            <Show when={composer.kind !== "image"}>{writing(close)}</Show>
            <Choice on={review.first()} onClick={review.toggle}>
              Review Prompt
            </Choice>
            <hr class="my-1 border-separator" />
            <Show when={me.data?.access.features?.promptAssistant}>
              <p class="px-3 pt-1 pb-1 text-xs text-muted">Enhance</p>
              <For each={[...LEVELS, ...enhance.others()]}>
                {(l) => (
                  <Choice
                    on={enhance.level() === l.id}
                    description={
                      "hint" in l ? l.hint : recordLine(l.description, firstLine(l.instruction))
                    }
                    onClick={() => updateDraft({ enhance: l.id })}
                  >
                    {l.name}
                  </Choice>
                )}
              </For>
            </Show>
            <Show
              when={draft().prompt.trim()}
              fallback={
                <Ideas
                  model={model()}
                  pick={(idea, label) => {
                    propose(idea, label);
                    close();
                  }}
                />
              }
            >
              <Templates mode={mode()} pick={(templateId) => askChange({ templateId }, close)} />
              <Choice
                onClick={() => {
                  close();
                  setCustom(true);
                }}
              >
                Custom…
              </Choice>
              <Suggested model={model()} pick={(change) => askChange({ change }, close)} />
              <Show when={composer.kind === "image"}>{writing(close)}</Show>
            </Show>
          </div>
        )}
      </PickerChip>
      <Modal
        open={custom()}
        onOpenChange={setCustom}
        title="Custom"
        size="md"
        footer={
          <DialogFooter>
            <Button variant="tertiary" onClick={() => setCustom(false)}>
              Cancel
            </Button>
            <Button type="submit" form="custom-change-form" disabled={!change().trim()}>
              Change Prompt
            </Button>
          </DialogFooter>
        }
      >
        <form
          id="custom-change-form"
          onSubmit={(e) => {
            e.preventDefault();
            setCustom(false);
            void askChange({ change: change() });
            setChange("");
          }}
        >
          <TextArea
            label="Change"
            value={change()}
            onChange={setChange}
            placeholder="Make it a winter scene at dusk"
            rows={3}
          />
        </form>
      </Modal>
    </>
  );
}
