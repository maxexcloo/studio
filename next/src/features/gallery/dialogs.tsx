// Item dialogs opened from menus: they live here, mounted once, so they outlive the menu that
// opened them. Each asks for one thing and hands it to the action that asked.
import { createSignal, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { useRename } from "../../queries/media";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";

type Ask = {
  title: string;
  label: string;
  action: string;
  placeholder?: string;
  initial?: string;
  long?: boolean;
  hint?: string;
  run: (text: string) => void;
};
type Open =
  | { type: "ask"; ask: Ask }
  | { type: "rename"; item: StoreMedia }
  | {
      type: "confirm";
      title: string;
      action: string;
      body: string;
      danger?: boolean;
      run: () => void;
    };

const [open, setOpen] = createSignal<Open>();
/** Asks for a line or a paragraph of text, then runs the action with it. */
export const askText = (ask: Ask) => setOpen({ type: "ask", ask });
export const openRename = (item: StoreMedia) => setOpen({ type: "rename", item });
/** A consequential action's confirmation. */
export const confirmAction = (c: Omit<Extract<Open, { type: "confirm" }>, "type">) =>
  setOpen({ type: "confirm", ...c });
/** Delete to Trash, confirmed with the count; from Trash, Delete Permanently. */
export const confirmDelete = (count: number, run: () => void, permanently = false) =>
  confirmAction(
    permanently
      ? {
          title: count === 1 ? "Delete Permanently" : `Delete ${count} Items Permanently`,
          action: "Delete Permanently",
          body: "This can't be undone.",
          danger: true,
          run,
        }
      : {
          title: count === 1 ? "Move to Trash" : `Move ${count} Items to Trash`,
          action: "Move to Trash",
          body: "Items stay in Trash until you delete them permanently.",
          danger: true,
          run,
        },
  );

/** The open dialog of one type, if that is the one open. */
const of =
  <T extends Open["type"]>(type: T) =>
  () => {
    const o = open();
    return o?.type === type ? (o as Extract<Open, { type: T }>) : undefined;
  };
const ask = of("ask"),
  rename = of("rename"),
  confirm = of("confirm");

export function ItemDialogs() {
  return (
    <>
      <Show when={ask()}>{(o) => <AskDialog ask={o().ask} onClose={() => setOpen()} />}</Show>
      <Show when={rename()}>
        {(o) => <RenameDialog item={o().item} onClose={() => setOpen()} />}
      </Show>
      <Show when={confirm()}>
        {(c) => (
          <Confirm
            open
            onOpenChange={(o) => !o && setOpen()}
            danger={c().danger}
            title={c().title}
            action={c().action}
            onConfirm={() => c().run()}
          >
            <p>{c().body}</p>
          </Confirm>
        )}
      </Show>
    </>
  );
}

function AskDialog(props: { ask: Ask; onClose: () => void }) {
  const [text, setText] = createSignal(() => props.ask.initial ?? "");
  const submit = (e: Event) => {
    e.preventDefault();
    if (!text().trim()) return;
    props.ask.run(text().trim());
    props.onClose();
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && props.onClose()}
      title={props.ask.title}
      class="w-[min(30rem,calc(100vw-2rem))]"
    >
      <form onSubmit={submit} class="space-y-4 px-6 pb-5">
        <Show
          when={props.ask.long}
          fallback={
            <TextField
              label={props.ask.label}
              value={text()}
              onChange={setText}
              placeholder={props.ask.placeholder}
              class="[&_input]:text-base md:[&_input]:text-sm"
            />
          }
        >
          <TextArea
            label={props.ask.label}
            value={text()}
            onChange={setText}
            placeholder={props.ask.placeholder}
            rows={3}
            class="text-base md:text-sm"
          />
        </Show>
        <Show when={props.ask.hint}>
          <p class="text-xs text-muted">{props.ask.hint}</p>
        </Show>
        <div class="flex justify-end gap-2">
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={!text().trim()}>
            {props.ask.action}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RenameDialog(props: { item: StoreMedia; onClose: () => void }) {
  const rename = useRename();
  const [title, setTitle] = createSignal(() => props.item.title);
  const [notes, setNotes] = createSignal(() => props.item.notes);
  const save = (e: Event) => {
    e.preventDefault();
    rename.mutate({ id: props.item.id, title: title(), notes: notes() });
    props.onClose();
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && props.onClose()}
      title="Title & Notes"
      class="w-[min(30rem,calc(100vw-2rem))]"
    >
      <form onSubmit={save} class="space-y-4 px-6 pb-5">
        <TextField
          label="Title"
          value={title()}
          onChange={setTitle}
          class="[&_input]:text-base md:[&_input]:text-sm"
        />
        <TextArea
          label="Notes"
          value={notes()}
          onChange={setNotes}
          placeholder="Notes"
          rows={3}
          class="text-base md:text-sm"
        />
        <div class="flex justify-end gap-2">
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </Modal>
  );
}
