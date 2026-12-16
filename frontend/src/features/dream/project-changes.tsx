import { Undo2 } from "lucide";
import { For, Show } from "solid-js";

import type { DreamProject, DreamProjectChange } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { useProjectChanges, useUndoProjectChange } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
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
  person: "Pinned Person",
};

/** A text field's new words against its old, removed words struck. */
const Diff = (props: { label: string; before: string; after: string }) => (
  <p class="text-sm">
    <span class="text-muted">{props.label}: </span>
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
  </p>
);

/** The brief's words as they changed, for the change's before and the project now. */
function Change(props: { change: DreamProjectChange; project: DreamProject; latest: boolean }) {
  const undo = useUndoProjectChange();
  const brief = () =>
    (["description", "styles", "avoid"] as const).filter(
      (f) => (props.change.before.brief[f] ?? "") !== (props.project.brief[f] ?? ""),
    );
  return (
    <li class="space-y-1 py-3">
      <div class="flex items-center gap-2">
        <p class="min-w-0 flex-1 text-sm">
          {(props.change.fields ?? []).map((f) => FIELDS[f] ?? f).join(", ") || "Changed"}
          <span class="text-xs text-muted">
            {" "}
            · {BY[props.change.by] ?? props.change.by} · {ago(props.change.at)}
          </span>
        </p>
        <Show when={props.latest && props.change.undoable}>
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
      <Show when={props.latest}>
        <For each={brief()}>
          {(f) => (
            <Diff
              label={f === "description" ? "Brief" : f === "styles" ? "Styles" : "Avoid"}
              before={props.change.before.brief[f] ?? ""}
              after={props.project.brief[f] ?? ""}
            />
          )}
        </For>
      </Show>
    </li>
  );
}

/** What changed in a project, newest first; Undo reverses the latest change. */
export function ProjectChanges(props: { project: DreamProject }) {
  const changes = useProjectChanges(() => props.project.id);
  return (
    <Show when={changes.data?.length}>
      <section class="space-y-1">
        <h3 class="text-xs text-muted">Changes</h3>
        <ul class="divide-y divide-separator">
          <For each={changes.data} keyed={(c) => c.version}>
            {(c, i) => <Change change={c()} project={props.project} latest={i() === 0} />}
          </For>
        </ul>
      </section>
    </Show>
  );
}
