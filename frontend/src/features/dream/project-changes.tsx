import { Undo2 } from "lucide";
import { For, Show } from "solid-js";

import type { DreamProject, DreamProjectChange } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { useProjectChanges, useUndoProjectChange } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { Preview } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { wordDiff } from "./diff";

const BY: Record<string, string> = { chat: "Chat", dream: "Dream", you: "You" };
const FIELDS: Record<string, string> = {
  animationTheme: "Animate Template",
  archived: "Deleted",
  brief: "Creative Brief",
  constraints: "Generation Limits",
  enabled: "Status",
  favoured: "Higher Priority",
  localTaste: "Contribute to Taste",
  name: "Name",
};

/** A text's new words against its old, removed words struck. */
export const Words = (props: { before: string; after: string }) => (
  <For each={wordDiff(props.before, props.after)} keyed={false}>
    {(part) => (
      <span
        class={{
          "mr-1 text-muted line-through": part().op === "del",
          "rounded-xs bg-foreground/15": part().op === "add",
        }}
      >
        {part().text}
      </span>
    )}
  </For>
);
const Diff = (props: { label: string; before: string; after: string }) => (
  <p class="text-sm">
    <span class="text-muted">{props.label}: </span>
    <Words before={props.before} after={props.after} />
  </p>
);

/**
 * A change with the brief's words as it changed them: from its before to `after`, the brief it left.
 * The project's making and a change since undone show without them.
 */
function Change(props: {
  change: DreamProjectChange;
  project: DreamProject;
  after: DreamProject["brief"];
}) {
  const undo = useUndoProjectChange();
  const brief = () =>
    props.change.created || props.change.undone
      ? []
      : (["description", "styles", "avoid"] as const).filter(
          (f) => (props.change.before.brief[f] ?? "") !== (props.after[f] ?? ""),
        );
  const what = () =>
    props.change.created
      ? "Created"
      : (props.change.fields ?? []).map((f) => FIELDS[f] ?? f).join(", ") || "Changed";
  return (
    <div role="listitem" class="space-y-1 py-3">
      <div class="flex items-center gap-2">
        <p class="min-w-0 flex-1 text-sm">
          {what()}
          <span class="text-xs text-muted">
            {" "}
            · {props.change.undone ? "Undone · " : ""}
            {BY[props.change.by] ?? props.change.by} · {ago(props.change.at)}
          </span>
        </p>
        <Show when={props.change.undoable}>
          <Button
            variant="ghost"
            size="sm"
            disabled={undo.isPending}
            onClick={() => undo.mutate(props.project.id)}
          >
            <Icon of={Undo2} />
            Undo
          </Button>
        </Show>
      </div>
      <Show when={props.change.why}>
        <p class="text-xs text-muted">{props.change.why}</p>
      </Show>
      <For each={brief()}>
        {(f) => (
          <Diff
            label={f === "description" ? "Brief" : f === "styles" ? "Styles" : "Avoid"}
            before={props.change.before.brief[f] ?? ""}
            after={props.after[f] ?? ""}
          />
        )}
      </For>
    </div>
  );
}

/** What changed in a project, newest first; Undo reverses the latest change still standing. */
export function ProjectChanges(props: { project: DreamProject }) {
  const changes = useProjectChanges(() => props.project.id);
  // Each change with the brief it left: the next newer change's before, else the project's now.
  const steps = () =>
    (changes.data ?? []).map((change, i, all) => ({
      change,
      after: (all[i - 1]?.before ?? props.project).brief,
    }));
  return (
    <Show when={steps().length}>
      <section class="space-y-1">
        <h3 class="text-xs text-muted">Changes</h3>
        <div role="list" class="divide-y divide-separator">
          <Preview items={steps()}>
            {(s) => <Change change={s.change} project={props.project} after={s.after} />}
          </Preview>
        </div>
      </section>
    </Show>
  );
}
