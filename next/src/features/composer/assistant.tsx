import { Music, Sparkles, WandSparkles } from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { ChatAssistantInputInput } from "studio-web/types";

import { useChatModels } from "../../queries/chat";
import { askAssistant, useStyles } from "../../queries/composer";
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea } from "../../ui/text-field";
import { applyPatch, Ideas, labelOf, Suggested } from "./assistant-parts";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { busy, propose, setBusy } from "./proposal";
import { useCurrent } from "./submit";

/** The AI tools (prompt help): ideas for an empty prompt, otherwise Improve Prompt, its styles, suggested changes and custom changes. */
export function AssistantChip() {
  const me = useMe();
  return (
    <Show when={hasPlugin(me, "chat")}>
      <Tools />
    </Show>
  );
}

function Tools() {
  const { current } = useCurrent();
  const work = useWorkDefaults(),
    models = useChatModels();
  const styles = useStyles("improve");
  const [custom, setCustom] = createSignal(false);
  const [change, setChange] = createSignal("");
  const model = () =>
    models.data.find((m) => m.id === work.data?.textModel)?.id ?? models.data[0]?.id ?? "";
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
    referenceIds: draft().references,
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
      done(await askAssistant(body));
    } finally {
      setBusy("");
    }
  };
  const askChange = (text: string, close?: () => void) =>
    run(
      "Changing Prompt…",
      input("ask-change", { change: text, ...(mode() && { mode: mode() }) }),
      close,
      (out) => applyPatch(out.patch ?? {}),
    );
  return (
    <>
      <Chip
        label="AI Tools"
        icon={
          <Show when={busy()} fallback={<Icon of={WandSparkles} />}>
            <Spinner />
          </Show>
        }
        class="w-80"
      >
        {(close) => (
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
            <div class="space-y-1">
              <Choice onClick={() => run("Improving Prompt…", input("rewrite"), close)}>
                <span class="flex items-center gap-2">
                  <Icon of={Sparkles} class="size-4" />
                  Improve Prompt
                </span>
              </Choice>
              <Show when={styles.data?.length}>
                <p class="px-3 pt-2 text-xs text-muted">Styles</p>
                <For each={styles.data}>
                  {(s) => (
                    <Choice
                      onClick={() =>
                        run(`Applying ${s.name}…`, input("rewrite", { templateId: s.id }), close)
                      }
                      hint={s.group}
                    >
                      {s.name}
                    </Choice>
                  )}
                </For>
              </Show>
              <Suggested model={model()} pick={(text) => askChange(text, close)} />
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
                    <Icon of={Music} class="size-4" />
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
              <Choice
                onClick={() => {
                  close();
                  setCustom(true);
                }}
              >
                Custom…
              </Choice>
            </div>
          </Show>
        )}
      </Chip>
      <Modal
        open={custom()}
        onOpenChange={setCustom}
        title="Ask for a Change"
        class="w-[min(28rem,calc(100vw-2rem))]"
      >
        <form
          class="space-y-3 px-6 pb-5"
          onSubmit={(e) => {
            e.preventDefault();
            setCustom(false);
            void askChange(change());
            setChange("");
          }}
        >
          <TextArea
            label="Change"
            value={change()}
            onChange={setChange}
            placeholder="Make it a winter scene at dusk"
            rows={3}
            class="text-base md:text-sm"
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
