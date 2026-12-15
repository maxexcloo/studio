import { History, Sparkles } from "lucide";
import { createSignal, createStore, For, Show, snapshot, untrack } from "solid-js";

import type { JSONValue, LibraryEntry, LibraryProposal } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useDecideProposal, useSaveItem, useVersions } from "../../queries/library";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";
import { TextArea, TextField } from "../../ui/text-field";
import { Fields } from "./fields";
import type { RecordData } from "./parts";

type Request = {
  entry: LibraryEntry;
  isNew?: boolean;
  proposal?: LibraryProposal;
  versions?: boolean;
};
const [request, setRequest] = createSignal<Request>();
export const openEditor = (r: Request) => setRequest(r);

const NOUN: Record<string, string> = {
  guides: "Guide",
  loras: "LoRA",
  models: "Model",
  packs: "Pack",
  people: "Person",
  phrases: "Phrase",
  presets: "Preset",
  styles: "Template",
};
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
/** A new record of a kind, for New and Duplicate…. */
export const blank = (kind: string, from?: LibraryEntry): LibraryEntry => ({
  kind,
  id: from ? `${from.id}-copy` : "",
  name: from ? `${from.name} Copy` : "",
  description: from?.description ?? "",
  data: structuredClone(snapshot(from?.data) ?? {}),
  version: 0,
  uncensored: from?.uncensored ?? false,
});

/** The record editor: Name, ID, Description, the kind's form and Advanced JSON; AI drafts add Approve and Decline. */
export function Editor() {
  return (
    <Show when={request()} keyed>
      {(r) => <Form request={r} onClose={() => setRequest(undefined)} />}
    </Show>
  );
}

function Form(props: { request: Request; onClose: () => void }) {
  const save = useSaveItem();
  const decide = useDecideProposal();
  const [entry, setEntry] = createStore<LibraryEntry>((d) => {
    Object.assign(d, structuredClone(snapshot(props.request.entry)));
  }, blank(""));
  const [restored, setRestored] = createSignal<number>();
  const [showVersions, setShowVersions] = createSignal(untrack(() => !!props.request.versions));
  const data = () => entry.data as RecordData;
  const setData = (patch: Partial<RecordData>) =>
    setEntry((e) => {
      e.data = { ...(e.data as object), ...patch } as JSONValue;
    });
  const isNew = () => !!props.request.isNew || !!props.request.proposal;
  const submit = () =>
    void save
      .mutate({ ...snapshot(entry), id: entry.id || slug(entry.name) })
      .then(props.onClose, () => {});
  const title = () =>
    `${props.request.proposal ? "AI Draft" : isNew() ? "New" : "Edit"} ${NOUN[entry.kind] ?? "Record"}`;
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={title()}
      placement="right"
      tall
      footer={
        <div class="flex items-center gap-2">
          <Show when={!isNew() && props.request.entry.version > 0}>
            <Button variant="ghost" onClick={() => setShowVersions((v) => !v)}>
              <Icon of={History} />
              Versions
            </Button>
          </Show>
          <span class="flex-1" />
          <Show
            when={props.request.proposal}
            fallback={
              <>
                <Button variant="tertiary" onClick={() => props.onClose()}>
                  Cancel
                </Button>
                <Button onClick={submit} disabled={!entry.name.trim()}>
                  {isNew() ? "Create" : "Save"}
                </Button>
              </>
            }
          >
            {(p) => (
              <>
                <Button
                  variant="tertiary"
                  onClick={() => {
                    void decide
                      .mutate({ id: p().id, decision: "decline", version: p().version })
                      .then(props.onClose, () => {});
                  }}
                >
                  Decline
                </Button>
                <Button
                  onClick={() => {
                    void decide
                      .mutate({ id: p().id, decision: "accept", version: p().version })
                      .then(props.onClose, () => {});
                  }}
                >
                  Approve
                </Button>
              </>
            )}
          </Show>
        </div>
      }
    >
      <div class="space-y-4">
        <Show when={props.request.proposal}>
          <p class="flex items-start gap-2 rounded-md bg-default px-3 py-2 text-sm">
            <Icon of={Sparkles} class="mt-0.5 shrink-0" />
            Studio drafted this from your recent work. Approve adds it to Library as it is; Decline
            drops it.
          </p>
        </Show>
        <Show when={restored()}>
          {(v) => (
            <p class="rounded-md bg-default px-3 py-2 text-sm">
              Restored version {v()}. Save to keep it; Cancel leaves the record as it was.
            </p>
          )}
        </Show>
        <Show when={showVersions() && !isNew()}>
          <Versions
            kind={entry.kind}
            id={props.request.entry.id}
            onRestore={(v) => {
              setEntry((e) => {
                Object.assign(e, { name: v.name, description: v.description, data: v.data });
              });
              setRestored(v.version);
              setShowVersions(false);
            }}
          />
        </Show>
        <TextField
          label="Name"
          value={entry.name}
          onChange={(name) =>
            setEntry((e) => {
              e.name = name;
            })
          }
        />
        <TextField
          label="ID"
          value={entry.id || slug(entry.name)}
          readOnly={!props.request.isNew}
          onChange={(id) =>
            setEntry((e) => {
              e.id = slug(id);
            })
          }
        />
        <TextField
          label="Description"
          value={entry.description}
          onChange={(description) =>
            setEntry((e) => {
              e.description = description;
            })
          }
        />
        <Fields
          id={entry.id}
          kind={entry.kind}
          data={data()}
          set={setData}
          onName={(name) =>
            setEntry((e) => {
              e.name = name;
            })
          }
        />
        <section class="space-y-1">
          <h3 class="text-xs text-muted">Advanced JSON</h3>
          <Json
            value={entry.data}
            onChange={(v) =>
              setEntry((e) => {
                e.data = v;
              })
            }
          />
        </section>
      </div>
    </Sheet>
  );
}

function Json(props: { value: JSONValue; onChange: (v: JSONValue) => void }) {
  const [text, setText] = createSignal(untrack(() => JSON.stringify(props.value, null, 2)));
  const [bad, setBad] = createSignal(false);
  const type = (v: string) => {
    setText(v);
    try {
      props.onChange(JSON.parse(v));
      setBad(false);
    } catch {
      setBad(true);
    }
  };
  return (
    <div class="space-y-1 pb-2">
      <TextArea
        label="Advanced JSON"
        value={text()}
        onChange={type}
        rows={6}
        class="font-mono text-xs!"
      />
      <Show when={bad()}>
        <p class="text-xs text-danger">Not valid JSON yet; the form keeps the last valid value.</p>
      </Show>
    </div>
  );
}

function Versions(props: { kind: string; id: string; onRestore: (v: LibraryEntry) => void }) {
  const versions = useVersions(
    () => props.kind,
    () => props.id,
  );
  return (
    <div class="divide-y divide-separator rounded-lg bg-surface px-4">
      <For each={versions.data} fallback={<Empty>No earlier versions.</Empty>}>
        {(v) => (
          <div class="flex min-h-row items-center gap-3 py-2">
            <div class="min-w-0 flex-1">
              <p class="text-sm">Version {v.version}</p>
              <p class="text-xs text-muted">
                {dateTime(v.savedAt)} · {v.savedBy}
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => props.onRestore(v)}>
              Restore
            </Button>
          </div>
        )}
      </For>
    </div>
  );
}
