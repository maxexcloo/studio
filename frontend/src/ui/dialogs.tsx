// Dialogs opened from menus and actions: mounted once by the shell, so they outlive the menu that
// opened them, and kept mounted with what they last showed, so they play their exit. Each asks for
// one thing and hands it to the action that asked.
import { createSignal, createUniqueId, For, Show } from "solid-js";

import { touchOnly } from "../lib/viewport";
import { Button } from "./button";
import { Confirm } from "./confirm";
import { ErrorMessage } from "./error-message";
import { PickerGroup } from "./grouped-picker";
import type { MenuItem } from "./menu";
import { DialogFooter, Modal } from "./modal";
import { Choice } from "./picker-chip";
import { TextArea, TextField } from "./text-field";

type Ask = {
  title: string;
  label: string;
  action: string;
  placeholder?: string;
  initial?: string;
  /** The server's limit on the text, where it has one. */
  maxLength?: number;
  long?: boolean;
  /** Enter sends a long text and Shift+Enter makes a new line, where there is a keyboard. */
  enter?: boolean;
  hint?: string;
  /** The text may be left empty, as clearing it is the answer. */
  optional?: boolean;
  /** Why the text can't be used, such as a name already taken; shown under the field. */
  refuse?: (text: string) => string | undefined;
  run: (text: string) => void;
};
type ConfirmAction = {
  title: string;
  action: string;
  body: string;
  danger?: boolean;
  run: () => void;
};

type Choose = {
  title: string;
  action: string;
  /** The choices in order, a section starting a heading as in a menu. */
  options: { label: string; hint?: string; section?: string; run: () => void }[];
};

const [ask, setAsk] = createSignal<Ask>();
const [asking, setAsking] = createSignal(false);
const [confirm, setConfirm] = createSignal<ConfirmAction>();
const [confirming, setConfirming] = createSignal(false);
const [choose, setChoose] = createSignal<Choose>();
const [choosing, setChoosing] = createSignal(false);

/** Asks for a line or a paragraph of text, then runs the action with it. */
export const askText = (a: Ask) => {
  setAsk(() => a);
  setAsking(true);
};
/** A consequential action's confirmation. */
/** An `askText` refusal for a name another of `names` has; `but` is the name being renamed. */
export const taken =
  (names: { name: string }[] | null | undefined, but?: string) => (name: string) =>
    name !== but && names?.some((x) => x.name === name) ? `${name} is already used.` : undefined;

export const confirmAction = (c: ConfirmAction) => {
  setConfirm(() => c);
  setConfirming(true);
};

/** Asks which of several choices to run, then runs each one ticked. */
export const chooseMany = (c: Choose) => {
  setChoose(() => c);
  setChoosing(true);
};

/**
 * Choose…, after a menu's model rows: a dialog ticks any of them, in the menu's order and
 * sections, then runs each one ticked.
 */
export const chooseModels = (action: string, rows: MenuItem[]): MenuItem => ({
  label: "Choose…",
  onSelect: () =>
    chooseMany({
      title: "Choose Models",
      action,
      options: rows
        .filter((r) => r.onSelect && !r.disabled)
        .map((r) => ({
          label: r.label,
          hint: r.hint,
          section: r.section,
          run: r.onSelect!,
        })),
    }),
});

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
      <Show when={choose()}>{(c) => <ChooseDialog choose={c()} open={choosing()} />}</Show>
    </>
  );
}

function ChooseDialog(props: { choose: Choose; open: boolean }) {
  // Each ask starts with nothing ticked.
  const [ticked, setTicked] = createSignal(() => {
    void props.choose;
    return new Set<number>();
  });
  const close = () => setChoosing(false);
  const all = () => ticked().size === props.choose.options.length;
  const toggle = (i: number) =>
    setTicked((was) => {
      const next = new Set(was);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  // The options under their headings, each keeping its place in the list.
  const groups = () => {
    const out: { label?: string; rows: number[] }[] = [];
    props.choose.options.forEach((o, i) => {
      if (o.section || !out.length) out.push({ label: o.section, rows: [] });
      out.at(-1)!.rows.push(i);
    });
    return out;
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && close()}
      title={props.choose.title}
      size="sm"
      actions={
        <Button
          size="sm"
          variant="ghost"
          class="text-muted"
          onClick={() => setTicked(new Set(all() ? [] : props.choose.options.keys()))}
        >
          {all() ? "Select None" : "Select All"}
        </Button>
      }
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!ticked().size}
            onClick={() => {
              props.choose.options.forEach((o, i) => ticked().has(i) && o.run());
              close();
            }}
          >
            {props.choose.action}
          </Button>
        </DialogFooter>
      }
    >
      <For each={groups()} keyed={false}>
        {(group) => (
          <PickerGroup label={group().label}>
            <For each={group().rows} keyed={false}>
              {(i) => (
                <Choice
                  on={ticked().has(i())}
                  hint={props.choose.options[i()]?.hint}
                  onClick={() => toggle(i())}
                >
                  {props.choose.options[i()]?.label}
                </Choice>
              )}
            </For>
          </PickerGroup>
        )}
      </For>
    </Modal>
  );
}

function AskDialog(props: { ask: Ask; open: boolean }) {
  const form = createUniqueId();
  // Each ask starts from its own text.
  const [text, setText] = createSignal(() => props.ask.initial ?? "");
  const refused = () => props.ask.refuse?.(text().trim());
  const ready = () => (!!text().trim() || !!props.ask.optional) && !refused();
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
              maxLength={props.ask.maxLength}
            />
          }
        >
          <TextArea
            label={props.ask.label}
            value={text()}
            onChange={setText}
            placeholder={props.ask.placeholder}
            maxLength={props.ask.maxLength}
            rows={3}
            onKeyDown={(e) => {
              if (!props.ask.enter || touchOnly) return;
              if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
              e.preventDefault();
              (e.target as HTMLTextAreaElement).form!.requestSubmit();
            }}
          />
        </Show>
        <Show when={refused()}>
          <ErrorMessage>{refused()}</ErrorMessage>
        </Show>
        <Show when={props.ask.hint}>
          <p class="text-xs text-muted">{props.ask.hint}</p>
        </Show>
      </form>
    </Modal>
  );
}
