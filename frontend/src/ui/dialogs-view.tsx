// The views of `dialogs.tsx`: mounted once by the shell, so they outlive the menu that opened them,
// and kept mounted with what they last showed, so they play their exit.
import { createSignal, createUniqueId, For, Show } from "solid-js";

import { touchOnly } from "../lib/viewport";
import { Button } from "./button";
import { Confirm } from "./confirm";
import {
  ask,
  asking,
  choose,
  choosing,
  confirm,
  confirming,
  setAsking,
  setChoosing,
  setConfirming,
  type Ask,
  type Choose,
} from "./dialogs";
import { ErrorMessage } from "./error-message";
import { PickerGroup } from "./grouped-picker";
import { DialogFooter, Modal } from "./modal";
import { Choice } from "./picker-chip";
import { TextArea, TextField } from "./text-field";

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
  const groupAll = (rows: number[]) => rows.every((i) => ticked().has(i));
  const setGroup = (rows: number[], on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      for (const i of rows) {
        if (on) next.add(i);
        else next.delete(i);
      }
      return next;
    });
  // The options under their headings, each keeping its place in the list.
  const groups = () => {
    const out: { label?: string; rows: number[] }[] = [];
    props.choose.options.forEach((o, i) => {
      if (o.section || o.divider || !out.length) out.push({ label: o.section, rows: [] });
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
          tone="muted"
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
        {(group, n) => (
          <>
            <Show when={n > 0 && !group().label}>
              <hr class="my-1 border-separator" />
            </Show>
            <PickerGroup
              label={groups().length > 1 ? group().label : undefined}
              action={
                <Show when={group().label && groups().length > 1 && group().rows.length > 1}>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="-my-1"
                    tone="muted"
                    aria-label={`${groupAll(group().rows) ? "Select None" : "Select All"} in ${group().label}`}
                    onClick={() => setGroup(group().rows, !groupAll(group().rows))}
                  >
                    {groupAll(group().rows) ? "Select None" : "Select All"}
                  </Button>
                </Show>
              }
            >
              <For each={group().rows} keyed={false}>
                {(i) => (
                  <Choice
                    toggle
                    on={ticked().has(i())}
                    hint={props.choose.options[i()]?.hint}
                    onClick={() => toggle(i())}
                  >
                    {props.choose.options[i()]?.label}
                  </Choice>
                )}
              </For>
            </PickerGroup>
          </>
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
            hideLabel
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
