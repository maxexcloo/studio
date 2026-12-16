import { History, Sparkles } from "lucide";
import { createSignal, createStore, Show, snapshot, untrack } from "solid-js";

import type { JSONValue, LibraryEntry, LibraryProposal } from "../../api/types.gen";
import {
  useDecideProposal,
  useLibraryItems,
  useSaveItem,
  type LibraryKind,
} from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";
import { Fields } from "./fields";
import { useCanEdit, type RecordData } from "./parts";
import { Versions } from "./versions";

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

/** The record editor: Name, ID, Description, the kind's form and Advanced JSON; AI drafts add Approve and Decline. Records the account may not change open read-only. */
export function Editor() {
  return (
    <Show when={request()} keyed>
      {(r) => <Form request={r} onClose={() => setRequest(undefined)} />}
    </Show>
  );
}

function Form(props: { request: Request; onClose: () => void }) {
  const save = useSaveItem(true);
  const decide = useDecideProposal();
  const me = useMe();
  const canEdit = useCanEdit();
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
  const editable = () => (props.request.proposal ? isAdmin(me) : canEdit(entry.kind));
  const id = () => entry.id || slug(entry.name);
  const existing = useLibraryItems(() => entry.kind as LibraryKind);
  const taken = () => !!props.request.isNew && !!existing.data?.some((e) => e.id === id());
  const ready = () => !!entry.name.trim() && !taken() && !save.isPending;
  const submit = () => {
    if (ready()) void save.mutate({ ...snapshot(entry), id: id() }).then(props.onClose, () => {});
  };
  const verb = () =>
    props.request.proposal ? "AI Draft" : isNew() ? "New" : editable() ? "Edit" : "";
  const title = () => `${verb()} ${NOUN[entry.kind] ?? "Record"}`.trim();
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={title()}
      placement="right"
      tall
      footer={
        <div class="flex items-center gap-2">
          <Show when={editable() && !isNew() && props.request.entry.version > 1}>
            <Button variant="ghost" onClick={() => setShowVersions((v) => !v)}>
              <Icon of={History} />
              Versions
            </Button>
          </Show>
          <span class="flex-1" />
          <Show
            when={editable() && props.request.proposal}
            fallback={
              <Show
                when={editable()}
                fallback={<Button onClick={() => props.onClose()}>Close</Button>}
              >
                <Button variant="tertiary" onClick={() => props.onClose()}>
                  Cancel
                </Button>
                <Button type="submit" form="record-editor" disabled={!ready()}>
                  {isNew() ? "Create" : "Save"}
                </Button>
              </Show>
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
      <form
        id="record-editor"
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (editable()) submit();
        }}
      >
        <Show when={save.error}>
          {(error) => (
            <p role="alert" class="rounded-md bg-default px-3 py-2 text-sm text-danger">
              {error().message}
            </p>
          )}
        </Show>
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
        <fieldset disabled={!editable()} class="contents">
          <TextField
            label="Name"
            value={entry.name}
            onChange={(name) =>
              setEntry((e) => {
                e.name = name;
              })
            }
          />
          <div class="space-y-1">
            <TextField
              label="ID"
              value={id()}
              readOnly={!props.request.isNew}
              error={taken() ? "This ID already exists." : undefined}
              onChange={(id) =>
                setEntry((e) => {
                  e.id = slug(id);
                })
              }
            />
            <Show when={props.request.isNew && !taken()}>
              <p class="text-xs text-muted">Follows the name until edited; fixed once created.</p>
            </Show>
          </div>
          <TextField
            label="Description"
            value={entry.description}
            onChange={(description) =>
              setEntry((e) => {
                e.description = description;
              })
            }
          />
          <Show when={isAdmin(me) && me.data?.access.features?.uncensoredModels}>
            <SwitchRow
              label="Uncensored"
              hint="Shown only to accounts allowed uncensored models."
              checked={entry.uncensored}
              onChange={(on) =>
                setEntry((e) => {
                  e.uncensored = on;
                })
              }
            />
          </Show>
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
        </fieldset>
      </form>
    </Sheet>
  );
}

/** The record editor's Advanced JSON, which keeps the last valid value while the text isn't. */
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
