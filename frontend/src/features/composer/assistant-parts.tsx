import { Lightbulb, RefreshCw } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import type { JSONValue, LibraryTemplate } from "../../api/types.gen";
import { askAssistant, askIdeas, useChoices, useTemplates } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { allows, byLabel } from "../gallery/menu-parts";
import { Choice } from "./chip";
import { draft, updateDraft, type Draft } from "./draft";
import { propose } from "./proposal";
import { useCurrent } from "./submit";

/** An idea's short label: its words up to the first colon, else its first few words. */
export const labelOf = (idea: string) => {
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
export function applyPatch(patch: Record<string, JSONValue>) {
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

const Section = (props: { label: string }) => (
  <p class="px-3 pt-2 pb-1 text-xs text-muted">{props.label}</p>
);

/** The Library's change templates that apply to the draft: ungrouped ones, then each group, A–Z. */
export function Templates(props: { mode?: "edit" | "recreate"; pick: (id: string) => void }) {
  const styles = useTemplates("change");
  const fit = () =>
    props.mode ? byLabel((styles.data ?? []).filter((s) => allows(s, props.mode!))) : [];
  const groups = () => {
    const out = new Map<string, LibraryTemplate[]>();
    for (const s of fit()) if (s.group) out.set(s.group, [...(out.get(s.group) ?? []), s]);
    return [...out].sort(([a], [b]) => a.localeCompare(b));
  };
  const row = (s: LibraryTemplate) => <Choice onClick={() => props.pick(s.id)}>{s.name}</Choice>;
  return (
    <Show when={fit().length}>
      <Section label="Templates" />
      <For each={fit().filter((s) => !s.group)}>{row}</For>
      <For each={groups()}>
        {([label, list]) => (
          <details>
            <summary class="flex min-h-9 cursor-pointer items-center rounded-md px-3 py-2 text-sm hover:bg-default pointer-coarse:min-h-11">
              {label}
            </summary>
            <div class="pl-3">
              <For each={list}>{row}</For>
            </div>
          </details>
        )}
      </For>
    </Show>
  );
}

/** Suggested changes A–Z, loaded as the tools open, then Refresh. */
export function Suggested(props: { model: string; pick: (text: string) => void }) {
  const { current } = useCurrent();
  const [round, setRound] = createSignal(0);
  // Refresh moves away from the changes it showed.
  const [offered, setOffered] = createSignal<string[]>([]);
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
            offered: offered(),
          })
        ).steps ?? []
      ).map((s) => ({ label: s.label, text: s.request })),
  );
  return (
    <>
      <Section label="Suggestions" />
      <Loading
        fallback={
          <p class="flex items-center gap-2 px-3 py-2 text-xs text-muted">
            <Spinner />
            Thinking of changes…
          </p>
        }
      >
        <For
          each={byLabel(suggestions.data ?? [])}
          fallback={<p class="px-3 py-2 text-xs text-muted">No suggestions right now.</p>}
        >
          {(s) => <Choice onClick={() => props.pick(s.text)}>{s.label}</Choice>}
        </For>
      </Loading>
      <Choice
        onClick={() => {
          setOffered(suggestions.data?.map((s) => s.label) ?? []);
          setRound((r) => r + 1);
        }}
      >
        <span class="flex items-center gap-2">
          <Icon of={RefreshCw} />
          Refresh
        </span>
      </Choice>
    </>
  );
}

/** Prompt Ideas for an empty prompt, drawn from Taste. */
export function Ideas(props: { model: string; pick: (idea: string) => void }) {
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
        <For
          each={ideas.data}
          fallback={
            <p class="flex items-center justify-between gap-2 px-3 py-1 text-xs text-muted">
              No ideas right now.
              <Button size="sm" variant="ghost" onClick={() => void ideas.refetch()}>
                Retry
              </Button>
            </p>
          }
        >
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
