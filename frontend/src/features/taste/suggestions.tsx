import { Check, Pencil, X } from "lucide";
import { For, Show } from "solid-js";

import type { TasteAsk, TasteRef, TasteSuggestion } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { undoable } from "../../lib/undo";
import {
  useConfirmAvoid,
  useDecideSuggestion,
  useDismissAsk,
  useSuggestedAvoids,
  useUndoSuggestion,
} from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Section } from "../../ui/section";
import { toast } from "../../ui/toast";
import { useRefName } from "./names";

/** Taste's suggestions: what to avoid everywhere, then tidy-ups of its own lists, each with why, what it changes and its preview. */
export function TasteSuggestions(props: { suggestions: TasteSuggestion[] }) {
  const avoids = useSuggestedAvoids();
  return (
    <Section title="Taste">
      <For each={avoids.data} keyed={(a) => a.id}>
        {(a) => <Avoid ask={a()} />}
      </For>
      <For each={props.suggestions} keyed={(s) => s.id}>
        {(s) => <Suggestion suggestion={s()} />}
      </For>
    </Section>
  );
}

/** Something often disliked, which Accept adds to Never and Decline stops suggesting. */
function Avoid(props: { ask: TasteAsk }) {
  const confirm = useConfirmAvoid();
  const dismiss = useDismissAsk();
  const accept = () =>
    confirm(props.ask.phrase)?.then(
      () => toast.success(`Added “${props.ask.phrase}” to Never`),
      // The shared toast reports a failed save.
      () => {},
    );
  return (
    <article class="space-y-3 rounded-lg bg-(--card-surface) p-4">
      <h3 class="text-base font-medium wrap-break-word">Avoid “{props.ask.phrase}” Everywhere</h3>
      <p class="text-sm text-muted">You often dislike it.</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate(props.ask.id)}
        >
          <Icon of={X} />
          Decline
        </Button>
        <Button size="sm" onClick={() => void accept()}>
          Accept
          <Icon of={Check} />
        </Button>
      </div>
    </article>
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
