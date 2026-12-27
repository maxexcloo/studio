import { Check, Pencil, X } from "lucide";
import { For, Show } from "solid-js";

import type { TasteRef, TasteSuggestion } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { useDecideSuggestion, useTaste, useUndoSuggestion } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { useRefName } from "./names";

/** The tidy-ups Taste suggests for its own lists, waiting for a press. */
export const useTasteSuggestions = () => {
  const taste = useTaste();
  return () => taste.data?.suggestions ?? [];
};

/** Taste's tidy-ups, each as a suggestion card with why, what it changes and its preview. */
export function TasteSuggestions() {
  const suggestions = useTasteSuggestions();
  return (
    <For each={suggestions()} keyed={(s) => s.id}>
      {(s) => <Suggestion suggestion={s()} />}
    </For>
  );
}

/** A list's lines: what it takes out, then what it adds. */
type Line = { label: string; before: string[]; after: string[] };

function Suggestion(props: { suggestion: TasteSuggestion }) {
  const name = useRefName();
  const undo = useUndoSuggestion();
  const decide = useDecideSuggestion((s) =>
    undoable(`${s.status === "accepted" ? "Accepted" : "Declined"} “${s.title}”`, () =>
      undo.mutate(s.id),
    ),
  );
  const labels = (refs: TasteRef[] | null | undefined, rules: boolean) =>
    (refs ?? []).filter((r) => !!(r.always || r.never) === rules).map((r) => name(r.kind, r.id));
  const lines = (): Line[] => {
    const c = props.suggestion.change;
    return [
      {
        label: "Always",
        before: labels(c.likes.remove, true),
        after: labels(c.likes.add, true),
      },
      {
        label: "Never",
        before: labels(c.dislikes.remove, true),
        after: labels(c.dislikes.add, true),
      },
      {
        label: "Likes",
        before: labels(c.likes.remove, false),
        after: labels(c.likes.add, false),
      },
      {
        label: "Dislikes",
        before: labels(c.dislikes.remove, false),
        after: labels(c.dislikes.add, false),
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
    <article class="max-w-3xl space-y-3 rounded-lg bg-(--card-surface) p-4">
      <div>
        <h3 class="text-base font-medium">{props.suggestion.title}</h3>
        <p class="text-xs text-muted">Taste · {ago(props.suggestion.createdAt)}</p>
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
