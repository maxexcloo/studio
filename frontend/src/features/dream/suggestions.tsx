import { Check, Pencil, Sparkles, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProposal } from "../../api/types.gen";
import { ago } from "../../lib/format";
import {
  useClearInbox,
  useDecide,
  useProjects,
  useProposals,
  useSuggest,
  useUndoDecision,
} from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter } from "../../ui/modal";
import { Popup } from "../../ui/popup";
import { TextArea, TextField } from "../../ui/text-field";
import { wordDiff } from "./diff";

const [undoable, setUndoable] = createSignal<{ id: number; text: string }>();
let undoTimer = 0;

/** Dream Suggestions: brief changes Dream proposes from your ratings, each with its evidence. */
export function Suggestions() {
  const proposals = useProposals();
  const suggest = useSuggest();
  const undo = useUndoDecision();
  const clear = useClearInbox();
  const [clearing, setClearing] = createSignal(false);
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <div class="flex items-center gap-2 py-1">
        <p class="flex-1 text-sm text-muted">Nothing changes until you accept it.</p>
        <Show when={proposals.data.length}>
          <Button variant="ghost" size="sm" onClick={() => setClearing(true)}>
            Clear
          </Button>
        </Show>
        <Button
          size="sm"
          variant="secondary"
          disabled={suggest.isPending}
          onClick={() => suggest.mutate()}
        >
          <Icon of={Sparkles} />
          {suggest.isPending ? "Suggesting…" : "Suggest Now"}
        </Button>
      </div>
      <Confirm
        open={clearing()}
        onOpenChange={setClearing}
        title="Clear Suggestions"
        action="Clear"
        danger
        onConfirm={() => clear.mutate()}
      >
        Dream declines all {proposals.data.length} waiting suggestions.
      </Confirm>
      <Show when={undoable()}>
        {(u) => (
          <div
            role="status"
            class="flex motion-safe:animate-[rise_.25s_ease-out] items-center gap-2 rounded-md bg-default px-3 py-1.5 text-sm"
          >
            <span class="flex-1">{u().text}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                undo.mutate(u().id);
                setUndoable(undefined);
              }}
            >
              Undo
            </Button>
          </div>
        )}
      </Show>
      <For
        each={proposals.data}
        fallback={<Empty title="No Suggestions">Dream suggests changes as you rate cards.</Empty>}
      >
        {(p) => <Proposal proposal={p} />}
      </For>
    </div>
  );
}

function Proposal(props: { proposal: DreamProposal }) {
  const projects = useProjects();
  const decide = useDecide();
  const [editing, setEditing] = createSignal(false);
  const [text, setText] = createSignal(() => props.proposal.draft.brief.description);
  const [reason, setReason] = createSignal("");
  const project = () => projects.data.find((x) => x.id === props.proposal.projectId);
  const done = (action: "accept" | "dismiss", extra: { reason?: string } = {}) => {
    const p = props.proposal;
    decide.mutate({
      id: p.id,
      action,
      ...extra,
      draft:
        action === "accept" && editing()
          ? { ...p.draft, brief: { ...p.draft.brief, description: text() } }
          : undefined,
    });
    setUndoable({
      id: p.id,
      text: `${action === "accept" ? "Accepted" : "Declined"} “${p.title}”.`,
    });
    clearTimeout(undoTimer);
    undoTimer = window.setTimeout(() => setUndoable(undefined), 10_000);
  };
  return (
    <article class="max-w-3xl space-y-3 rounded-lg border border-border bg-surface p-4">
      <div>
        <h3 class="text-base font-medium">{props.proposal.title}</h3>
        <p class="text-xs text-muted">
          {project()?.name} · {ago(props.proposal.createdAt)}
        </p>
      </div>
      <p class="text-sm text-muted">{props.proposal.why}</p>
      <div class="flex gap-1">
        <For each={props.proposal.evidence ?? []}>
          {(id) => (
            <img
              src={thumbUrl({ id })}
              alt=""
              loading="lazy"
              class="size-14 rounded-sm bg-default object-cover"
            />
          )}
        </For>
      </div>
      <Show
        when={editing()}
        fallback={
          <p class="rounded-md bg-default p-3 text-sm leading-relaxed">
            <For each={wordDiff(project()?.brief.description ?? "", text())}>
              {(part) => (
                <span
                  class={{
                    "mr-1 text-muted line-through": part.op === "del",
                    "rounded-xs bg-foreground/15": part.op === "add",
                  }}
                >
                  {part.text}
                </span>
              )}
            </For>
          </p>
        }
      >
        <TextArea
          label="Proposed Brief"
          value={text()}
          onChange={setText}
          rows={3}
          class="text-sm pointer-coarse:text-base"
        />
      </Show>
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setEditing((e) => !e)}>
          <Icon of={Pencil} />
          {editing() ? "Show Changes" : "Edit"}
        </Button>
        <Popup
          title="Decline"
          placement="top-end"
          trigger={(t) => (
            <Button {...t} variant="secondary" size="sm">
              <Icon of={X} />
              Decline
            </Button>
          )}
        >
          {(close) => (
            <div class="space-y-3">
              <TextField
                label="Reason"
                value={reason()}
                onChange={setReason}
                placeholder="Optional, so Dream learns"
              />
              <DialogFooter>
                <Button
                  size="sm"
                  onClick={() => {
                    close();
                    done("dismiss", { reason: reason() || undefined });
                  }}
                >
                  Decline
                </Button>
              </DialogFooter>
            </div>
          )}
        </Popup>
        <Button size="sm" onClick={() => done("accept")}>
          <Icon of={Check} />
          Accept
        </Button>
      </div>
    </article>
  );
}
