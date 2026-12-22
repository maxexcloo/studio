import { Check, Pencil, Sparkles, X } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProposal } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { follow } from "../../lib/link";
import { undoable } from "../../lib/undo";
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
import { Toolbar } from "../../ui/toolbar";
import { useOpenViewer } from "../viewer/link";
import { wordDiff } from "./diff";
import { useLimitNames } from "./project-limits";
import { fieldChanges, textOf, withText } from "./proposal-diff";

/** Dream Suggestions: brief changes Dream proposes from your ratings, each with its evidence. */
export function Suggestions() {
  const proposals = useProposals();
  const suggest = useSuggest();
  const undo = useUndoDecision();
  const clear = useClearInbox();
  const [clearing, setClearing] = createSignal(false);
  const [q, setQ] = createSignal("");
  const projects = useProjects();
  const shown = createMemo(() =>
    proposals.data.filter((p) =>
      `${p.title} ${p.why} ${projects.data.find((x) => x.id === p.projectId)?.name ?? ""}`
        .toLowerCase()
        .includes(q().trim().toLowerCase()),
    ),
  );
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Suggestions"
        primary={
          <Button variant="secondary" disabled={suggest.isPending} onClick={() => suggest.mutate()}>
            <Icon of={Sparkles} />
            {suggest.isPending ? "Suggesting…" : "Suggest Now"}
          </Button>
        }
        tools={
          <Show when={proposals.data.length}>
            <Button variant="ghost" onClick={() => setClearing(true)}>
              Clear
            </Button>
          </Show>
        }
      />
      <Show when={proposals.data.length}>
        <p class="text-sm text-muted">Nothing changes until you accept it.</p>
      </Show>
      <Confirm
        open={clearing()}
        onOpenChange={setClearing}
        title="Clear Suggestions"
        action="Clear"
        danger
        onConfirm={() => clear.mutate()}
      >
        Decline all {proposals.data.length} waiting suggestions?
      </Confirm>
      <For
        each={shown()}
        keyed={(p) => p.id}
        fallback={
          proposals.data.length ? (
            <Empty>No suggestions match.</Empty>
          ) : (
            <Empty title="No Suggestions">Dream suggests changes as you rate cards.</Empty>
          )
        }
      >
        {(p) => <Proposal proposal={p()} undo={(id) => undo.mutate(id)} />}
      </For>
    </div>
  );
}

function Proposal(props: { proposal: DreamProposal; undo: (id: number) => void }) {
  const projects = useProjects();
  // The notice waits for the decision to land; a refusal reports itself.
  const decide = useDecide((p) =>
    undoable(`${p.status === "accepted" ? "Accepted" : "Declined"} “${p.title}”`, () =>
      props.undo(p.id),
    ),
  );
  const [editing, setEditing] = createSignal(false);
  const names = useLimitNames();
  const openViewer = useOpenViewer();
  const changes = () => fieldChanges(project(), props.proposal.draft, names);
  // Edit rewrites the first text the suggestion changes.
  const field = () => changes().find((c) => c.text)?.text;
  const [text, setText] = createSignal(() => {
    const f = field();
    return f ? textOf(props.proposal.draft, f) : "";
  });
  const [reason, setReason] = createSignal("");
  const project = () => projects.data.find((x) => x.id === props.proposal.projectId);
  const done = (action: "accept" | "dismiss", extra: { reason?: string } = {}) => {
    const p = props.proposal;
    decide.mutate({
      id: p.id,
      action,
      ...extra,
      draft:
        action === "accept" && editing() && field()
          ? withText(p.draft, field()!, text())
          : undefined,
    });
  };
  return (
    <article class="max-w-3xl space-y-3 rounded-lg bg-(--card-surface) p-4">
      <div>
        <h3 class="text-base font-medium">{props.proposal.title}</h3>
        <p class="text-xs text-muted">
          {project()?.name} · {ago(props.proposal.createdAt)}
        </p>
      </div>
      <p class="text-sm text-muted">{props.proposal.why}</p>
      <Show when={props.proposal.evidence?.length}>
        <div class="flex gap-1">
          <For each={props.proposal.evidence ?? []}>
            {(id) => (
              <a
                href={openViewer.href({ id, kind: "image" }, props.proposal.evidence ?? [])}
                onClick={(e) =>
                  follow(e, () => openViewer({ id, kind: "image" }, props.proposal.evidence ?? []))
                }
                draggable="false"
                aria-label="Open Result"
                class="size-14 overflow-hidden rounded-sm bg-default focus-visible:status-focused"
              >
                <img src={thumbUrl({ id })} alt="" loading="lazy" class="size-full object-cover" />
              </a>
            )}
          </For>
        </div>
      </Show>
      <Show
        when={editing() && field()}
        fallback={
          <div class="space-y-2 rounded-md bg-default p-3 text-sm leading-relaxed">
            <For each={changes()}>
              {(c) => (
                <div>
                  <p class="text-xs text-muted">{c.label}</p>
                  <p>
                    <For each={wordDiff(c.before, c.after)} keyed={false}>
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
                </div>
              )}
            </For>
          </div>
        }
      >
        <TextArea
          label={`Proposed ${changes().find((c) => c.text === field())?.label}`}
          value={text()}
          onChange={setText}
          rows={3}
        />
      </Show>
      <div class="flex flex-wrap justify-end gap-2">
        <Show when={field()}>
          <Button variant="ghost" size="sm" onClick={() => setEditing((e) => !e)}>
            <Icon of={Pencil} />
            {editing() ? "Show Changes" : "Edit"}
          </Button>
        </Show>
        <Popup
          title="Decline"
          placement="top-end"
          trigger={(t) => (
            <Button {...t} variant="secondary" size="sm">
              <Icon of={X} />
              Decline
            </Button>
          )}
          footer={(close) => (
            <DialogFooter>
              <Button variant="tertiary" size="sm" onClick={close}>
                Cancel
              </Button>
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
          )}
        >
          {() => (
            <TextField
              label="Reason"
              value={reason()}
              onChange={setReason}
              placeholder="Optional, helps Dream learn"
            />
          )}
        </Popup>
        <Button size="sm" onClick={() => done("accept")}>
          Accept
          <Icon of={Check} />
        </Button>
      </div>
    </article>
  );
}
