import { History } from "lucide";
import { createEffect, createSignal, createStore, For, Show, snapshot, untrack } from "solid-js";

import {
  type JSONValue,
  type LibraryEntry,
  MAX_ENTRY_DESCRIPTION,
  MAX_ENTRY_ID,
  MAX_ENTRY_NAME,
} from "../../../api/types.gen";
import { FIELDS, type RecordData } from "../../../app/library/library-data";
import {
  type EditorRequest,
  openEditor,
  request,
  setRequest,
} from "../../../app/openers/record-editor";
import { dateTime } from "../../../lib/values/format";
import { useMe } from "../../../queries/account/settings";
import { type LibraryKind, useLibraryItems } from "../../../queries/library/library";
import { Button } from "../../../ui/buttons/button";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { DialogFooter } from "../../../ui/layers/modal";
import { EachOpening } from "../../../ui/layers/opening";
import { Sheet } from "../../../ui/layers/sheet";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { toast } from "../../../ui/notices/toast";
import { Group, RecordRow } from "../../../ui/rows/group";
import { Locked } from "../../../ui/rows/row";
import { reviewedLine, waiting } from "../list/review";
import { useCloudKind } from "./cloud-fields";
import { Fields, needsFolder } from "./fields";
import { useRecordVersions, useSaveItem } from "./queries";

const listed = (keys: string[]) =>
  new Intl.ListFormat("en-AU").format(keys.map((k) => FIELDS[k] ?? k));
const NOUN: Record<string, string> = {
  guides: "Guide",
  loras: "LoRA",
  models: "Model",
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

/** The record editor: Name, ID, Description, the kind's form and Advanced JSON. */
export const Editor = () => (
  <EachOpening of={request()} onClose={() => setRequest(undefined)}>
    {(asked, opening) => <Form {...opening} request={asked} />}
  </EachOpening>
);

function Form(props: { open: boolean; request: EditorRequest; onClose: () => void }) {
  const save = useSaveItem(true);
  const me = useMe();
  const cloudKind = useCloudKind();
  // A copy taken once: a refresh while the form is open leaves its changes be.
  const [entry, setEntry] = createStore<LibraryEntry>(
    untrack(() => structuredClone(snapshot(props.request.entry))),
  );
  const [restored, setRestored] = createSignal<number>();
  const [showVersions, setShowVersions] = createSignal(untrack(() => !!props.request.versions));
  const data = () => entry.data as RecordData;
  const setData = (patch: Partial<RecordData>) =>
    setEntry((e) => {
      e.data = { ...(e.data as object), ...patch } as JSONValue;
    });
  /**
   * Where a saved record's filled fields stand: found or suggested by Fill Details while they keep
   * the value it gave, set by a person once changed since.
   */
  const provenance = () => {
    const marks = data().filled;
    if (!marks || props.request.filled) return [];
    const now = (key: string) =>
      key === "name"
        ? entry.name
        : key === "description"
          ? entry.description
          : data()[key as keyof RecordData];
    const keys = Object.keys(marks);
    const kept = (k: string) => JSON.stringify(now(k)) === JSON.stringify(marks[k]!.value);
    const found = keys.filter((k) => kept(k) && marks[k]!.by === "found"),
      suggested = keys.filter((k) => kept(k) && marks[k]!.by === "suggested"),
      person = keys.filter((k) => !kept(k));
    return [
      found.length && `Found ${listed(found)}.`,
      suggested.length && `Suggested ${listed(suggested)}.`,
      person.length && `Set by a person: ${listed(person)}.`,
    ].filter(Boolean);
  };
  const isNew = () => !!props.request.isNew;
  const id = () => entry.id || slug(entry.name);
  const existing = useLibraryItems(() => entry.kind as LibraryKind);
  const taken = () => !!props.request.isNew && !!existing.data?.some((e) => e.id === id());
  const [moving, setMoving] = createSignal(false);
  const move = () => {
    setMoving(true);
    return props.request.step!.next();
  };
  const ready = () =>
    !moving() &&
    !!entry.name.trim() &&
    !taken() &&
    !save.isPending &&
    !(entry.kind === "styles" && needsFolder(data(), !!entry.uncensored));
  // What an administrator writes by hand is reviewed, so saving a reviewed record keeps it so;
  // one waiting (never reviewed, or changed since) stays waiting until Save & Mark Reviewed.
  const reviewing = () => !isNew() && waiting(props.request.entry);
  const submit = (review = isNew() ? !props.request.imported : !waiting(props.request.entry)) => {
    if (ready())
      void save.mutate({ ...snapshot(entry), id: id(), review }).then(
        () => (props.request.step ? move() : props.onClose()),
        (e: Error) => props.open || toast.error(`${entry.name} wasn't saved. ${e.message}`),
      );
  };
  const verb = () => (isNew() ? "New" : "Edit");
  const title = () =>
    props.request.step?.title ?? `${verb()} ${NOUN[entry.kind] ?? "Record"}`.trim();
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={title()}
      placement="right"
      tall
      footer={
        <DialogFooter
          leading={
            !isNew() &&
            props.request.entry.version > 1 && (
              <Button variant="ghost" onClick={() => setShowVersions((v) => !v)}>
                <Icon of={History} />
                Versions
              </Button>
            )
          }
        >
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Show
            when={props.request.step}
            fallback={
              <Button
                type="submit"
                form="record-editor"
                variant={reviewing() ? "secondary" : "primary"}
                disabled={!ready()}
              >
                {isNew() ? "Create" : "Save"}
              </Button>
            }
          >
            <Button
              variant="secondary"
              pending={moving()}
              disabled={save.isPending}
              onClick={() => void move()}
            >
              Skip
            </Button>
          </Show>
          <Show when={reviewing()}>
            <Button disabled={!ready()} onClick={() => submit(true)}>
              Save & Mark Reviewed
            </Button>
          </Show>
        </DialogFooter>
      }
    >
      <form
        id="record-editor"
        class="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit(props.request.step ? true : undefined);
        }}
      >
        <Show when={save.error}>
          {(error) => <ErrorMessage boxed>{error().message}</ErrorMessage>}
        </Show>
        <Show when={props.request.entry.version > 0}>
          <p class="text-sm text-muted">{reviewedLine(props.request.entry)}</p>
        </Show>
        <Show when={props.request.filled}>
          {(f) => (
            <p class="rounded-md bg-default px-3 py-2 text-sm">
              {[
                f().found?.length && `Found ${listed(f().found!)}.`,
                f().suggested?.length && `Suggested ${listed(f().suggested!)}.`,
                f().found?.length || f().suggested?.length
                  ? "Save to keep them."
                  : "Nothing more to fill in.",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          )}
        </Show>
        <Show when={provenance().length}>
          <p class="rounded-md bg-default px-3 py-2 text-sm">{provenance().join(" ")}</p>
        </Show>
        <Show when={restored()}>
          {(v) => (
            <p class="rounded-md bg-default px-3 py-2 text-sm">
              Restored version {v()}. Save to keep it or Cancel to discard it.
            </p>
          )}
        </Show>
        <Show when={showVersions() && !isNew()}>
          <Versions
            kind={entry.kind}
            id={props.request.entry.id}
            current={props.request.entry.version}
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
          maxLength={MAX_ENTRY_NAME}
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
            maxLength={MAX_ENTRY_ID}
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
            <p class="text-xs text-muted">Matches the name until edited. Can't be changed later.</p>
          </Show>
        </div>
        <TextField
          label="Description"
          maxLength={MAX_ENTRY_DESCRIPTION}
          value={entry.description}
          onChange={(description) =>
            setEntry((e) => {
              e.description = description;
            })
          }
        />
        {/* A cloud model has no switch: its provider moderates it. */}
        <Show
          when={
            me.data?.access.features?.uncensoredModels &&
            !(entry.kind === "models" && cloudKind(entry.id))
          }
        >
          <Locked
            why={
              entry.namedUncensored
                ? "The model's ID says it is uncensored, so this stays on."
                : undefined
            }
          >
            <SwitchRow
              label="Uncensored"
              hint="Shown only to accounts allowed uncensored models."
              checked={entry.uncensored}
              disabled={entry.namedUncensored}
              onChange={(on) =>
                setEntry((e) => {
                  e.uncensored = on;
                })
              }
            />
          </Locked>
        </Show>
        <Fields
          id={entry.id}
          kind={entry.kind}
          data={data()}
          uncensored={entry.uncensored}
          set={setData}
        />
        <Group collapsible defaultOpen={false} title="Advanced JSON">
          <div class="py-3">
            <Json
              value={entry.data}
              onChange={(v) =>
                setEntry((e) => {
                  e.data = v;
                })
              }
            />
          </div>
        </Group>
      </form>
    </Sheet>
  );
}

/** The record editor's Advanced JSON, which keeps the last valid value while the text isn't. */
function Json(props: { value: JSONValue; onChange: (v: JSONValue) => void }) {
  const [text, setText] = createSignal(untrack(() => JSON.stringify(props.value, null, 2)));
  const [bad, setBad] = createSignal(false);
  let last = untrack(() => JSON.stringify(props.value));
  createEffect(
    () => JSON.stringify(props.value),
    (serialized) => {
      if (serialized === last) return;
      last = serialized;
      setText(JSON.stringify(props.value, null, 2));
      setBad(false);
    },
  );
  const type = (v: string) => {
    setText(v);
    try {
      const parsed = JSON.parse(v) as JSONValue;
      last = JSON.stringify(parsed);
      props.onChange(parsed);
      setBad(false);
    } catch {
      setBad(true);
    }
  };
  return (
    <div class="space-y-1 pb-2">
      <TextArea
        hideLabel
        label="Advanced JSON"
        value={text()}
        onChange={type}
        rows={6}
        class="font-mono text-xs!"
      />
      <Show when={bad()}>
        <ErrorMessage>Invalid JSON. The form keeps the last valid value.</ErrorMessage>
      </Show>
    </div>
  );
}

/**
 * Opens the guide filed under a model's key (its family, or its own ID without one) in the record
 * editor, or a new guide under that key, named `name`.
 */
export const openGuide = (guides: LibraryEntry[] | undefined, key: string, name: string) => {
  const guide = guides?.find((g) => g.id === key);
  openEditor(
    guide
      ? { entry: guide }
      : { entry: { ...blank("guides"), id: key, name, data: { instruction: "" } }, isNew: true },
  );
};

/** A record's versions, the earlier ones restorable into the editor. */
function Versions(props: {
  kind: string;
  id: string;
  current: number;
  onRestore: (v: LibraryEntry) => void;
}) {
  const versions = useRecordVersions(
    () => props.kind,
    () => props.id,
  );
  return (
    <Group empty={versions.data?.length ? undefined : "No Versions"}>
      <For each={versions.data}>
        {(v) => (
          <RecordRow
            name={`Version ${v.version}`}
            flags={[v.version === props.current && "Current"]}
            meta={[v.name, dateTime(v.savedAt), v.savedBy].filter(Boolean).join(" · ")}
            trailing={
              <Show when={v.version !== props.current}>
                <Button size="sm" variant="secondary" onClick={() => props.onRestore(v)}>
                  Restore
                </Button>
              </Show>
            }
          />
        )}
      </For>
    </Group>
  );
}
