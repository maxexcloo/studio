import { Lightbulb, Music, RefreshCw, Sparkles, WandSparkles } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";
import type { ChatAssistantInputInput } from "studio-web/types";

import { useAssist, useSuggestions } from "../../queries/composer";
import { useLibraryItems } from "../../queries/library";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { TextArea } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { busy, propose, setBusy } from "./proposal";
import { useCurrent } from "./submit";

const TEXT_MODEL = "studio-text";

/** The AI tools (prompt help): Improve Prompt and its styles, suggested changes, Custom…, Prompt Ideas, Write Soundtrack and Negative. */
export function AssistantChip() {
  const { current } = useCurrent();
  const assist = useAssist();
  const templates = useLibraryItems(() => "template");
  const [custom, setCustom] = createSignal(false);
  const [change, setChange] = createSignal("");
  const input = (
    action: string,
    extra: Partial<ChatAssistantInputInput> = {},
  ): ChatAssistantInputInput => ({
    action,
    model: TEXT_MODEL,
    generationModel: current()?.id,
    prompt: draft().prompt,
    referenceIds: draft().references,
    ...extra,
  });
  const run = async (
    status: string,
    body: ChatAssistantInputInput,
    close?: () => void,
    into: "prompt" | "negative" = "prompt",
  ) => {
    close?.();
    setBusy(status);
    try {
      const out = await assist.mutate(body);
      if (out.text) {
        if (into === "negative") updateDraft({ negative: out.text });
        else propose(out.text);
      }
    } finally {
      setBusy("");
    }
  };
  const styles = () =>
    (templates.data ?? []).filter((t) => (t.data as { type?: string }).type === "improve");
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
                pick={(prompt) => {
                  propose(prompt, "Prompt idea");
                  close();
                }}
                input={input("ideas")}
              />
            }
          >
            <div class="space-y-1">
              <Choice onClick={() => run("Improving Prompt…", input("improve"), close)}>
                <span class="flex items-center gap-2">
                  <Icon of={Sparkles} class="size-4" />
                  Improve Prompt
                </span>
              </Choice>
              <p class="px-3 pt-2 text-xs text-muted">Styles</p>
              <For each={styles()}>
                {(t) => (
                  <Choice
                    onClick={() =>
                      run(`Applying ${t.name}…`, input("improve", { templateId: t.id }), close)
                    }
                    hint={(t.data as { group?: string }).group}
                  >
                    {t.name}
                  </Choice>
                )}
              </For>
              <Suggested
                input={input("suggest")}
                pick={(label) => run("Changing Prompt…", input("change", { change: label }), close)}
              />
              <Show when={current()?.caps.audio}>
                <Choice onClick={() => run("Writing Soundtrack…", input("soundtrack"), close)}>
                  <span class="flex items-center gap-2">
                    <Icon of={Music} class="size-4" />
                    Write Soundtrack
                  </span>
                </Choice>
              </Show>
              <Show when={current()?.caps.negative}>
                <Choice
                  onClick={() => run("Writing Negative…", input("negative"), close, "negative")}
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
            void run("Changing Prompt…", input("change", { change: change() }));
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
          <div class="flex justify-end gap-2">
            <Button variant="tertiary" onClick={() => setCustom(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!change().trim()}>
              Change Prompt
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

/** Suggested changes, loaded as the tools open, with Refresh. */
function Suggested(props: { input: ChatAssistantInputInput; pick: (label: string) => void }) {
  const [round, setRound] = createSignal(0);
  const suggestions = useSuggestions(() => ({ ...props.input, issue: String(round()) }));
  return (
    <>
      <div class="flex items-center justify-between px-3 pt-2">
        <p class="text-xs text-muted">Suggested Changes</p>
        <Button
          size="sm"
          variant="ghost"
          label="Refresh Suggestions"
          onClick={() => setRound((r) => r + 1)}
        >
          <Icon of={RefreshCw} />
        </Button>
      </div>
      <Loading
        fallback={
          <p class="flex items-center gap-2 px-3 py-2 text-xs text-muted">
            <Spinner />
            Thinking of changes…
          </p>
        }
      >
        <For each={suggestions.data?.steps ?? []}>
          {(s) => <Choice onClick={() => props.pick(s.request)}>{s.label}</Choice>}
        </For>
      </Loading>
    </>
  );
}

/** Prompt Ideas for an empty prompt, drawn from Taste. */
function Ideas(props: { input: ChatAssistantInputInput; pick: (prompt: string) => void }) {
  const ideas = useSuggestions(() => props.input);
  return (
    <div>
      <p class="flex items-center gap-2 px-3 pb-1 text-xs text-muted">
        <Icon of={Lightbulb} class="size-3.5" />
        Prompt Ideas from your taste
      </p>
      <Loading
        fallback={
          <p class="flex items-center gap-2 px-3 py-2 text-xs text-muted">
            <Spinner />
            Finding ideas…
          </p>
        }
      >
        <For each={ideas.data?.ideas ?? []}>
          {(i) => (
            <Choice onClick={() => props.pick(i.prompt)}>
              <span class="block">{i.label}</span>
              <span class="block truncate text-xs text-muted">{i.prompt}</span>
            </Choice>
          )}
        </For>
      </Loading>
    </div>
  );
}
