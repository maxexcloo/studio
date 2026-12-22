import { createSignal, createUniqueId, Show, untrack } from "solid-js";

import type { LibraryFleetModel } from "../../api/types.gen";
import { words } from "../../lib/format";
import { useSaveFleetModel } from "../../queries/fleet";
import { Button } from "../../ui/button";
import { ErrorMessage } from "../../ui/error-message";
import { Labelled } from "../../ui/group";
import { DialogFooter, Modal } from "../../ui/modal";
import { Stepper } from "../../ui/stepper";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";

/** What the dialog edits: an entry already in Radiance's fleet file, or a model file to add. */
export type FleetEdit = { version: string } & (
  | { entry: LibraryFleetModel }
  | { file: { name: string; path: string } }
);

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

/** Edit Radiance… and Add to Radiance…: the keys of a fleet entry Studio may change. */
export function FleetDialog(props: { open: boolean; edit: FleetEdit; onClose: () => void }) {
  const save = useSaveFleetModel();
  const edit = untrack(() => props.edit);
  const entry = "entry" in edit ? edit.entry : undefined;
  const [name, setName] = createSignal(entry?.name ?? ("file" in edit ? stem(edit.file.name) : ""));
  const [tp, setTp] = createSignal(entry?.tp ?? 1);
  const [aliases, setAliases] = createSignal((entry?.aliases ?? []).join("\n"));
  const [priority, setPriority] = createSignal(entry?.priority ?? 0);
  const [slots, setSlots] = createSignal(entry?.maxLoras ?? 0);
  const [loraDir, setLoraDir] = createSignal(entry?.loraDir ?? "");
  const [pin, setPin] = createSignal(entry?.pin ?? false);
  const [error, setError] = createSignal("");
  const form = createUniqueId();
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    // A pool's members and the state Radiance reports aren't the file's to change.
    const { pool: _pool, state: _state, ...kept } = entry ?? { name: "" };
    void save
      .mutate({
        ...kept,
        version: edit.version,
        name: name().trim(),
        ...("file" in edit && { model: edit.file.path, tp: tp() }),
        aliases: words(aliases(), "\n").length ? words(aliases(), "\n") : undefined,
        loraDir: loraDir().trim() || undefined,
        maxLoras: slots() || undefined,
        pin: pin() || undefined,
        priority: priority() || undefined,
      })
      .then(props.onClose, (err: Error) => setError(err.message));
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onClose()}
      title={entry ? "Edit Radiance" : "Add to Radiance"}
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!name().trim() || save.isPending}>
            {entry ? "Save" : "Add"}
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} class="space-y-4" onSubmit={submit}>
        <TextField label="Model ID" value={name()} onChange={setName} readOnly={!!entry} />
        <p class="-mt-3 text-xs text-muted">The name requests use for this model.</p>
        {!entry && (
          <>
            <Stepper label="Cards" value={tp()} min={1} max={64} onChange={setTp} />
            <p class="-mt-3 text-xs text-muted">The GPUs the model spans. Fixed once added.</p>
          </>
        )}
        <Labelled label="Aliases">
          <TextArea
            label="Aliases"
            placeholder="One per line"
            value={aliases()}
            onChange={setAliases}
            rows={2}
          />
          <p class="text-xs text-muted">Other names requests may use for it.</p>
        </Labelled>
        <Stepper
          label="Priority"
          value={priority()}
          min={-1000}
          max={1000}
          onChange={setPriority}
        />
        <Stepper label="LoRA Slots" value={slots()} min={0} max={64} onChange={setSlots} />
        <p class="-mt-3 text-xs text-muted">The most LoRAs it holds at once.</p>
        <TextField label="LoRA Folder" value={loraDir()} onChange={setLoraDir} />
        <p class="-mt-3 text-xs text-muted">Where Radiance finds its LoRAs.</p>
        <SwitchRow
          label="Pin"
          hint="Keeps it loaded; Radiance never unloads it for others."
          checked={pin()}
          onChange={setPin}
        />
        <Show when={error()}>
          <ErrorMessage>{error()}</ErrorMessage>
        </Show>
      </form>
    </Modal>
  );
}
