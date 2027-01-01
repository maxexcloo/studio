// The views of `dialogs.tsx`: mounted once by the shell, so they outlive the menu that opened them,
// and kept mounted with what they last showed, so they play their exit.
import { createSignal, createUniqueId, flush, For, Show } from "solid-js";

import { touchOnly } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { TextArea, TextField } from "../fields/text-field";
import { DialogFooter, Modal } from "../layers/modal";
import { ErrorMessage } from "../marks/error-message";
import { PickerGroup } from "../pickers/grouped-picker";
import { SelectAll } from "../pickers/many-picker";
import { Choice } from "../pickers/picker-chip";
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
  // Each ask starts with what it came with ticked, if anything.
  const [ticked, setTicked] = createSignal<number[]>(() =>
    props.choose.options.flatMap((o, i) => (o.picked ? [i] : [])),
  );
  // A long list opens at the first one ticked, once it is placed.
  const atTicked = (el: HTMLElement) =>
    requestAnimationFrame(() =>
      el.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest" }),
    );
  const close = () => setChoosing(false);
  const toggle = (i: number) =>
    setTicked((was) => (was.includes(i) ? was.filter((x) => x !== i) : [...was, i]));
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
        <SelectAll
          value={ticked()}
          ids={props.choose.options.map((_, i) => i)}
          onChange={setTicked}
        />
      }
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!ticked().length}
            onClick={() => {
              if (!props.open) return;
              const { options, together } = props.choose;
              const picked = [...ticked()].sort((a, b) => a - b);
              // Shut first, as Confirm is.
              close();
              flush();
              if (together) together(picked);
              else for (const i of picked) options[i]!.run();
            }}
          >
            {props.choose.action}
          </Button>
        </DialogFooter>
      }
    >
      <div ref={atTicked}>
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
                    <SelectAll
                      value={ticked()}
                      ids={group().rows}
                      of={group().label}
                      onChange={setTicked}
                    />
                  </Show>
                }
              >
                <For each={group().rows} keyed={false}>
                  {(i) => (
                    <Choice
                      toggle
                      on={ticked().includes(i())}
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
      </div>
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
    // Enter still reaches a dialog playing its exit.
    if (!props.open || !ready()) return;
    const { run } = props.ask,
      written = text().trim();
    // Shut first, as Confirm is.
    close();
    flush();
    run(written);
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
