// Dialogs opened from menus and actions: mounted once by the shell, so they outlive the menu that
// opened them, and kept mounted with what they last showed, so they play their exit. Each asks for
// one thing and hands it to the action that asked.
import { createSignal, createUniqueId, Show } from "solid-js";

import { Button } from "./button";
import { Confirm } from "./confirm";
import { DialogFooter, Modal } from "./modal";
import { TextArea, TextField } from "./text-field";

type Ask = {
  title: string;
  label: string;
  action: string;
  placeholder?: string;
  initial?: string;
  long?: boolean;
  hint?: string;
  /** The text may be left empty, as clearing it is the answer. */
  optional?: boolean;
  run: (text: string) => void;
};
type ConfirmAction = {
  title: string;
  action: string;
  body: string;
  danger?: boolean;
  run: () => void;
};

const [ask, setAsk] = createSignal<Ask>();
const [asking, setAsking] = createSignal(false);
const [confirm, setConfirm] = createSignal<ConfirmAction>();
const [confirming, setConfirming] = createSignal(false);

/** Asks for a line or a paragraph of text, then runs the action with it. */
export const askText = (a: Ask) => {
  setAsk(() => a);
  setAsking(true);
};
/** A consequential action's confirmation. */
export const confirmAction = (c: ConfirmAction) => {
  setConfirm(() => c);
  setConfirming(true);
};

export function Dialogs() {
  return (
    <>
      <Show when={ask()}>{(a) => <AskDialog ask={a()} open={asking()} />}</Show>
      <Show when={confirm()}>
        {(c) => (
          <Confirm
            open={confirming()}
            onOpenChange={setConfirming}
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

function AskDialog(props: { ask: Ask; open: boolean }) {
  const form = createUniqueId();
  // Each ask starts from its own text.
  const [text, setText] = createSignal(() => props.ask.initial ?? "");
  const ready = () => !!text().trim() || !!props.ask.optional;
  const close = () => setAsking(false);
  const submit = (e: Event) => {
    e.preventDefault();
    if (!ready()) return;
    props.ask.run(text().trim());
    close();
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && close()}
      title={props.ask.title}
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!ready()}>
            {props.ask.action}
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={submit} class="space-y-4">
        <Show
          when={props.ask.long}
          fallback={
            <TextField
              label={props.ask.label}
              hideLabel
              value={text()}
              onChange={setText}
              placeholder={props.ask.placeholder}
            />
          }
        >
          <TextArea
            label={props.ask.label}
            value={text()}
            onChange={setText}
            placeholder={props.ask.placeholder}
            rows={3}
          />
        </Show>
        <Show when={props.ask.hint}>
          <p class="text-xs text-muted">{props.ask.hint}</p>
        </Show>
      </form>
    </Modal>
  );
}
