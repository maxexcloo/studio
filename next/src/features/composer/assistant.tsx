import { Lightbulb, Music, RefreshCw, Sparkles, WandSparkles } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";
import type { ChatAssistantInputInput, JSONValue } from "studio-web/types";

import { useChatModels } from "../../queries/chat";
import { askAssistant, askIdeas, useChoices, useStyles } from "../../queries/composer";
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { TextArea } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { draft, updateDraft, type Draft } from "./draft";
import { busy, propose, setBusy } from "./proposal";
import { useCurrent } from "./submit";

/** An idea's short label: its words up to the first colon, else its first few words. */
const labelOf = (idea: string) => {
  const [head, rest] = idea.split(/:\s+/, 2);
  if (rest && head!.length <= 60) return head!;
  const words = idea.split(/\s+/);
  return words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : idea;
};
const splitIdeas = (text: string) => {
  const lines = text
    .split(/\n+/)
    .map((l) =>
      l
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/^\*\*(.+?)\*\*:?\s*/, "$1: ")
        .trim(),
    )
    .filter((l) => l.length > 12);
  return (lines.length ? lines.slice(0, 10) : [text.trim()]).filter(Boolean);
};

/** What an asked-for change sets on the draft, from Radiance's setting names. */
function applyPatch(patch: Record<string, JSONValue>) {
  const set: Partial<Draft> = {};
  if (typeof patch.negative_prompt === "string") set.negative = patch.negative_prompt;
  if (typeof patch.num_inference_steps === "number") set.steps = patch.num_inference_steps;
  if (typeof patch.guidance_scale === "number") set.guidance = patch.guidance_scale;
  if (typeof patch.seed === "number") set.seed = String(patch.seed);
  if (typeof patch.size === "string") set.size = patch.size;
  if (typeof patch.sampler === "string") set.sampler = patch.sampler;
  if (typeof patch.n === "number") set.count = patch.n;
  updateDraft(set);
  if (typeof patch.prompt === "string") propose(patch.prompt);
}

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
function Suggested(props: { model: string; pick: (text: string) => void }) {
  const { current } = useCurrent();
  const [round, setRound] = createSignal(0);
  const suggestions = useChoices(
    () => ["suggest", current()?.id, draft().prompt.trim(), round()],
    async () =>
      (
        (
          await askAssistant({
            action: "suggest",
            model: props.model,
            generationModel: current()?.id,
            prompt: draft().prompt,
            issue: String(round()),
          })
        ).steps ?? []
      ).map((s) => ({ label: s.label, text: s.request })),
  );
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
        <For each={suggestions.data}>
          {(s) => <Choice onClick={() => props.pick(s.text)}>{s.label}</Choice>}
        </For>
      </Loading>
    </>
  );
}

/** Prompt Ideas for an empty prompt, drawn from Taste. */
function Ideas(props: { model: string; pick: (idea: string) => void }) {
  const ideas = useChoices(
    () => ["ideas"],
    async () =>
      splitIdeas((await askIdeas(props.model)).text ?? "").map((i) => ({
        label: labelOf(i),
        text: i,
      })),
  );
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
        <For each={ideas.data}>
          {(i) => (
            <Choice onClick={() => props.pick(i.text)}>
              <span class="block">{i.label}</span>
              <span class="block truncate text-xs text-muted">{i.text}</span>
            </Choice>
          )}
        </For>
      </Loading>
    </div>
  );
}
