import { Music, WandSparkles } from "lucide";
import { createSignal, flush, For, Show } from "solid-js";

import type { ChatAssistantInputInput } from "../../api/types.gen";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea } from "../../ui/text-field";
import { useReviewFirst } from "../viewer/change";
import { applyPatch, Ideas, labelOf, Suggested, Templates } from "./assistant-parts";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { LEVELS, useEnhance } from "./enhance";
import { busy, propose, setBusy, stoppable } from "./proposal";
import { useGenerate } from "./submit";

/** The AI tools: Review Prompt and Enhance, then ideas for an empty prompt, otherwise templates, suggested and custom changes, a soundtrack and a negative prompt. */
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
    referenceIds: draft().references.filter(Boolean),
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
  return (
    <>
      <Chip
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
          // In a phone's sheet the rows' text lines up with the sheet's title, as other sheets' content does.
          <div class="max-md:-mx-3">
            <Choice on={review.first()} onClick={review.toggle}>
              Review Prompt
            </Choice>
            <Show when={me.data?.access.features?.promptAssistant}>
              <p class="px-3 pt-2 pb-1 text-xs text-muted">Enhance</p>
              <For each={[...LEVELS, ...enhance.others()]}>
                {(l) => (
                  <Choice
                    on={enhance.level() === l.id}
                    hint={"hint" in l ? l.hint : l.group}
                    onClick={() => updateDraft({ enhance: l.id })}
                  >
                    {l.name}
                  </Choice>
                )}
              </For>
              <hr class="my-1 border-separator last:hidden" />
            </Show>
            <Show
              when={draft().prompt.trim()}
              fallback={
                <Ideas
                  model={model()}
                  pick={(idea) => {
                    propose(idea, labelOf(idea));
                    close();
                  }}
                />
              }
            >
              <div>
                <Templates mode={mode()} pick={(templateId) => askChange({ templateId }, close)} />
                <Suggested model={model()} pick={(change) => askChange({ change }, close)} />
                <Choice
                  onClick={() => {
                    close();
                    setCustom(true);
                  }}
                >
                  Custom…
                </Choice>
                <Show when={current()?.caps.audio || current()?.caps.negative}>
                  <hr class="my-1 border-separator" />
                </Show>
                <Show when={current()?.caps.audio}>
                  <Choice
                    onClick={() =>
                      run(
                        "Writing Soundtrack…",
                        input("song"),
                        close,
                        (out) =>
                          out.text &&
                          updateDraft({ prompt: `${draft().prompt.trim()} ${out.text.trim()}` }),
                      )
                    }
                  >
                    <span class="flex items-center gap-2">
                      <Icon of={Music} />
                      Write Soundtrack
                    </span>
                  </Choice>
                </Show>
                <Show when={current()?.caps.negative}>
                  <Choice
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
              </div>
            </Show>
          </div>
        )}
      </Chip>
      <Modal open={custom()} onOpenChange={setCustom} title="Custom" size="md">
        <form
          class="space-y-3"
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
          <DialogFooter>
            <Button variant="tertiary" onClick={() => setCustom(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!change().trim()}>
              Change Prompt
            </Button>
          </DialogFooter>
        </form>
      </Modal>
    </>
  );
}
