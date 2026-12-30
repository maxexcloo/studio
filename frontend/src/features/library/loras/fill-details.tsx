import { createSignal, createStore, For, Show } from "solid-js";

import type { LibraryEntry, LibraryFilled } from "../../../api/types.gen";
import { ROLES } from "../../../app/library/library-data";
import { dataOf, FIELDS, type RecordData } from "../../../app/library/library-data";
import { count } from "../../../lib/values/format";
import { useFamilyName } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Checkbox } from "../../../ui/fields/checkbox";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Progress } from "../../../ui/marks/progress";
import { Group } from "../../../ui/rows/group";
import { useSaveItem } from "../record/queries";
import { fillLora } from "./queries";

type Row = {
  id: string;
  name: string;
  state: "waiting" | "reading" | "ready" | "empty" | "failed";
  error?: string;
  filled?: LibraryFilled;
  keep: boolean;
};

// What is being filled lives outside the page, so leaving it or closing the dialog loses nothing.
const [rows, setRows] = createStore<{ list: Row[] }>({ list: [] });
const [open, setOpen] = createSignal(false);
const queue: string[] = [];
let run = 0,
  running = false;

const patch = (id: string, change: Partial<Row>) =>
  setRows((s) => {
    const row = s.list.find((r) => r.id === id);
    if (row) Object.assign(row, change);
  });
const drop = (gone: (r: Row) => boolean) =>
  setRows((s) => {
    s.list = s.list.filter((r) => !gone(r));
  });

/** Reads each LoRA's details in turn for review; nothing is saved until Save. */
export async function fillDetails(loras: LibraryEntry[]) {
  const added = loras.filter((l) => !rows.list.some((r) => r.id === l.id));
  setRows((s) => {
    s.list.push(
      ...added.map((l): Row => ({ id: l.id, name: l.name, state: "waiting", keep: true })),
    );
  });
  queue.push(...added.map((l) => l.id));
  setOpen(true);
  if (running) return;
  running = true;
  const mine = ++run;
  for (let id = queue.shift(); id; id = queue.shift()) {
    patch(id, { state: "reading" });
    const change = await fillLora(id).then(
      (filled): Partial<Row> => ({
        filled,
        state: filled.found?.length || filled.suggested?.length ? "ready" : "empty",
      }),
      (err: Error): Partial<Row> => ({ state: "failed", error: err.message }),
    );
    // Discarded while it read.
    if (mine !== run) return;
    patch(id, change);
  }
  running = false;
}

function discard() {
  run++;
  running = false;
  queue.length = 0;
  setOpen(false);
  drop(() => true);
}

const done = () => rows.list.filter((r) => r.state !== "waiting" && r.state !== "reading").length;
const kept = () => rows.list.filter((r) => r.state === "ready" && r.keep);
const progress = () =>
  done() < rows.list.length
    ? `${done()} of ${count(rows.list.length, "LoRA")} read`
    : `${count(rows.list.length, "LoRA")} read`;

/** Above the LoRAs while details wait with the dialog closed: how far it is, and the way back. */
export const FillProgress = () => (
  <Show when={rows.list.length && !open()}>
    <div class="flex items-center gap-3 text-sm">
      <span class="shrink-0 text-muted">{progress()}</span>
      <div class="min-w-0 flex-1">
        <Progress label="Details Read" value={(100 * done()) / rows.list.length} />
      </div>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Check Details
      </Button>
    </div>
  </Show>
);

/** Fill Details: what was found and suggested for each LoRA, to keep or leave out before saving. */
export function FillDetails() {
  const save = useSaveItem(true);
  const familyName = useFamilyName();
  const [saving, setSaving] = createSignal(false);
  const value = (e: LibraryEntry, key: string) => {
    if (key === "name") return e.name;
    if (key === "description") return e.description;
    const v = dataOf(e)[key as keyof RecordData];
    if (key === "family") return familyName(String(v));
    if (key === "role") return ROLES.find((r) => r.value === v)?.label ?? String(v);
    if (key === "strengthRange") return (v as number[]).join(" to ");
    return Array.isArray(v) ? v.join(", ") : String(v ?? "");
  };
  const submit = async (review?: boolean) => {
    setSaving(true);
    const ids = new Set(kept().map((r) => r.id));
    const failed = new Map<string, string>();
    for (const r of kept())
      await save
        .mutate({ ...r.filled!.entry, review })
        .catch((err: Error) => failed.set(r.id, err.message));
    for (const [id, error] of failed) patch(id, { error });
    drop((r) => ids.has(r.id) && !failed.has(r.id));
    setSaving(false);
    if (!failed.size && !running) discard();
  };
  return (
    <Modal
      open={open()}
      onOpenChange={setOpen}
      title="Fill Details"
      size="xl"
      footer={
        <DialogFooter>
          <Button variant="tertiary" disabled={saving()} onClick={discard}>
            Discard
          </Button>
          <Button
            variant="secondary"
            disabled={saving() || !kept().length}
            onClick={() => void submit()}
          >
            Save
          </Button>
          <Button disabled={saving() || !kept().length} onClick={() => void submit(true)}>
            Save & Mark Reviewed
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <div class="space-y-2">
          <p role="status" class="text-muted">
            {progress()}
          </p>
          <Progress label="Details Read" value={(100 * done()) / Math.max(1, rows.list.length)} />
        </div>
        <Group>
          <For each={rows.list} keyed={(r) => r.id}>
            {(r) => (
              <div class="py-2">
                <Show
                  when={r().state === "ready"}
                  fallback={
                    <div class="flex min-h-9 items-center gap-3">
                      <span class="min-w-0 flex-1 truncate">{r().name}</span>
                      <span class="shrink-0 text-muted">{STATES[r().state]}</span>
                    </div>
                  }
                >
                  <Checkbox
                    label={r().name}
                    checked={r().keep}
                    onChange={(keep) => patch(r().id, { keep })}
                  />
                  <dl class="space-y-1 pb-1 text-xs">
                    <For
                      each={[...(r().filled!.found ?? []), ...(r().filled!.suggested ?? [])].sort()}
                    >
                      {(key) => (
                        <div class="flex gap-3">
                          <dt class="w-24 shrink-0 text-muted">{FIELDS[key] ?? key}</dt>
                          <dd class="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {value(r().filled!.entry, key)}
                          </dd>
                          <Show when={r().filled!.suggested?.includes(key)}>
                            <dd class="shrink-0 text-muted">Suggested</dd>
                          </Show>
                        </div>
                      )}
                    </For>
                  </dl>
                </Show>
                <Show when={r().error}>{(error) => <ErrorMessage>{error()}</ErrorMessage>}</Show>
              </div>
            )}
          </For>
        </Group>
      </div>
    </Modal>
  );
}

const STATES: Record<Row["state"], string> = {
  waiting: "Waiting",
  reading: "Reading…",
  ready: "",
  empty: "Nothing to Fill",
  failed: "Failed",
};
