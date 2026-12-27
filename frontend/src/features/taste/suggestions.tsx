import { Check, Pencil, X } from "lucide";
import { For, Show } from "solid-js";

import type { TasteRef, TasteSuggestion } from "../../api/types.gen";
import { ago, count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { useClearSuggestions, useDecideSuggestion, useUndoSuggestion } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Section } from "../../ui/section";
import { useRefName } from "./names";

/** Taste's tidy-ups of its own lists, each a card with why, what it changes and its preview. */
export function TasteSuggestions(props: { suggestions: TasteSuggestion[] }) {
  const clear = useClearSuggestions((cleared, restore) =>
    undoable(`Cleared ${count(cleared, "suggestion")}`, restore),
  );
  return (
    <Section
      title="Suggestions"
      action={
        <Show when={props.suggestions.length > 1}>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Clear Suggestions"
            title="Declines them all."
            disabled={clear.isPending}
            onClick={() => clear.mutate(props.suggestions)}
          >
            Clear
          </Button>
        </Show>
      }
    >
      <For each={props.suggestions} keyed={(s) => s.id}>
        {(s) => <Suggestion suggestion={s()} />}
      </For>
    </Section>
  );
}

/** A side's lines: what it takes out, then what it adds. */
type Line = { label: string; before: string[]; after: string[] };

function Suggestion(props: { suggestion: TasteSuggestion }) {
  const name = useRefName();
  const undo = useUndoSuggestion();
  const decide = useDecideSuggestion((s) =>
    undoable(`${s.status === "accepted" ? "Accepted" : "Declined"} “${s.title}”`, () =>
      undo.mutate(s.id),
    ),
  );
  const label = (r: TasteRef) =>
    `${name(r.kind, r.id)}${r.always ? " (Always)" : r.never ? " (Never)" : ""}`;
  const lines = (): Line[] => {
    const c = props.suggestion.change;
    return [
      {
        label: "Likes",
        before: (c.likes.remove ?? []).map(label),
        after: (c.likes.add ?? []).map(label),
      },
      {
        label: "Dislikes",
        before: (c.dislikes.remove ?? []).map(label),
        after: (c.dislikes.add ?? []).map(label),
      },
      {
        label: "Learnt",
        before: (c.forget ?? []).map((f) => f.phrase),
        after: [],
      },
    ].filter((l) => l.before.length || l.after.length);
  };
  // The word or tag it adds, which Edit changes first.
  const added = () =>
    [
      ...(props.suggestion.change.likes.add ?? []),
      ...(props.suggestion.change.dislikes.add ?? []),
    ].find((r) => r.kind === "words" || r.kind === "tags");
  const accept = (phrase?: string) =>
    decide.mutate({ id: props.suggestion.id, action: "accept", phrase });
  return (
    <article class="space-y-3 rounded-lg bg-(--card-surface) p-4">
      <div>
        <h3 class="text-base font-medium">{props.suggestion.title}</h3>
        <p class="text-xs text-muted">{ago(props.suggestion.createdAt)}</p>
      </div>
      <p class="text-sm text-muted">
        {props.suggestion.why}{" "}
        {props.suggestion.preview
          ? `Would have changed ${props.suggestion.preview} of your last 100 results.`
          : "Only tidies the list."}
      </p>
      <div class="space-y-2 rounded-md bg-default p-3 text-sm leading-relaxed">
        <For each={lines()} keyed={(l) => l.label}>
          {(l) => (
            <div>
              <p class="text-xs text-muted">{l().label}</p>
              <p>
                <For each={l().before}>
                  {(text) => <span class="mr-2 text-muted line-through">{text}</span>}
                </For>
                <For each={l().after}>
                  {(text) => <span class="mr-2 rounded-xs bg-foreground/15">{text}</span>}
                </For>
              </p>
            </div>
          )}
        </For>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        <Show when={added()}>
          {(ref) => (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                askText({
                  title: "Edit Suggestion",
                  label: "Entry",
                  action: "Accept",
                  initial: ref().id,
                  maxLength: 80,
                  run: (phrase) => accept(phrase),
                })
              }
            >
              <Icon of={Pencil} />
              Edit
            </Button>
          )}
        </Show>
        <Button
          variant="secondary"
          size="sm"
          disabled={decide.isPending}
          onClick={() => decide.mutate({ id: props.suggestion.id, action: "refuse" })}
        >
          <Icon of={X} />
          Decline
        </Button>
        <Button size="sm" disabled={decide.isPending} onClick={() => accept()}>
          Accept
          <Icon of={Check} />
        </Button>
      </div>
    </article>
  );
}
